import { afterEach, describe, expect, it, vi } from 'vitest';

const SYNTHETIC_SENSITIVE_VALUES = [
	'jane.doe@clinic.test',
	'203.0.113.99',
	'11111111-2222-4333-8444-555555555555',
	'Bearer secret-jwt-token-value',
	'SyntheticBrowser/9.9 PatientJaneDoe',
	'patient-record-98765',
	'raw database constraint message with SSN 123-45-6789'
];

afterEach(() => {
	vi.restoreAllMocks();
});

describe('auditHealth (isolated module state)', () => {
	it('initializes all three counters at zero', async () => {
		vi.resetModules();
		const mod = await import('./auditHealth');

		expect(mod.getHealthCounters()).toEqual({
			auditWriteFailures: 0,
			appEventWriteFailures: 0,
			loginThrottleReadFailures: 0
		});
	});

	it('saturates all three counters at Number.MAX_SAFE_INTEGER', async () => {
		vi.resetModules();
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const mod = await import('./auditHealth');

		mod.setHealthCounterForTest('auditWriteFailures', Number.MAX_SAFE_INTEGER - 1);
		mod.setHealthCounterForTest('appEventWriteFailures', Number.MAX_SAFE_INTEGER - 1);
		mod.setHealthCounterForTest('loginThrottleReadFailures', Number.MAX_SAFE_INTEGER - 1);

		mod.recordAuditFailure(new Error('first'));
		mod.recordAuditFailure(new Error('second'));
		mod.recordAppEventFailure(new Error('first'));
		mod.recordAppEventFailure(new Error('second'));
		mod.recordLoginThrottleReadFailure(new Error('first'));
		mod.recordLoginThrottleReadFailure(new Error('second'));

		expect(mod.getHealthCounters()).toEqual({
			auditWriteFailures: Number.MAX_SAFE_INTEGER,
			appEventWriteFailures: Number.MAX_SAFE_INTEGER,
			loginThrottleReadFailures: Number.MAX_SAFE_INTEGER
		});
		expect(warnSpy).toHaveBeenCalledTimes(3);
	});

	it('emits only one structured warning per failure category per process', async () => {
		vi.resetModules();
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const mod = await import('./auditHealth');

		mod.recordAuditFailure({ code: '22023', message: 'schema reject', details: '', hint: '' });
		mod.recordAuditFailure({ code: '08006', message: 'connection failed', details: '', hint: '' });
		mod.recordAuditFailure(undefined, { reason: 'missing_audit_context' });

		expect(mod.getHealthCounters()).toEqual({
			auditWriteFailures: 3,
			appEventWriteFailures: 0,
			loginThrottleReadFailures: 0
		});
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy).toHaveBeenNthCalledWith(1, '[audit-health]', {
			category: 'audit_write_failure',
			reason: 'database_error',
			sqlstate: '22023'
		});

		mod.recordAppEventFailure({
			code: '08006',
			message: 'connection dropped',
			details: '',
			hint: ''
		});
		mod.recordAppEventFailure(new Error('second app error'));

		expect(warnSpy).toHaveBeenCalledTimes(2);
		expect(warnSpy).toHaveBeenNthCalledWith(2, '[audit-health]', {
			category: 'app_event_write_failure',
			reason: 'database_error',
			sqlstate: '08006'
		});

		mod.recordLoginThrottleReadFailure(null, { reason: 'unusable_response' });
		mod.recordLoginThrottleReadFailure(new TypeError('fetch failed'));

		expect(warnSpy).toHaveBeenCalledTimes(3);
		expect(warnSpy).toHaveBeenNthCalledWith(3, '[audit-health]', {
			category: 'login_throttle_read_failure',
			reason: 'unusable_response'
		});
		expect(mod.getHealthCounters()).toEqual({
			auditWriteFailures: 3,
			appEventWriteFailures: 2,
			loginThrottleReadFailures: 2
		});
	});

	it('enforces the warning field allowlist and redacts sensitive data from errors and payloads', async () => {
		vi.resetModules();
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const mod = await import('./auditHealth');

		const sensitiveError = {
			code: '22023',
			message: `Failed for ${SYNTHETIC_SENSITIVE_VALUES.join(' ')}`,
			details: JSON.stringify({
				email: SYNTHETIC_SENSITIVE_VALUES[0],
				ip: SYNTHETIC_SENSITIVE_VALUES[1],
				requestId: SYNTHETIC_SENSITIVE_VALUES[2],
				token: SYNTHETIC_SENSITIVE_VALUES[3],
				userAgent: SYNTHETIC_SENSITIVE_VALUES[4],
				resourceId: SYNTHETIC_SENSITIVE_VALUES[5]
			}),
			hint: 'audit_write_failed',
			payload: { email: SYNTHETIC_SENSITIVE_VALUES[0] }
		};

		mod.recordAuditFailure(sensitiveError, { fromDbResponse: true });

		expect(warnSpy).toHaveBeenCalledTimes(1);
		const warningPayload = warnSpy.mock.calls[0][1] as Record<string, unknown>;
		expect(Object.keys(warningPayload).sort()).toEqual(['category', 'reason', 'sqlstate']);
		expect(warningPayload).toEqual({
			category: 'audit_write_failure',
			reason: 'database_error',
			sqlstate: '22023'
		});

		const serialized = JSON.stringify(warnSpy.mock.calls);
		for (const sensitive of SYNTHETIC_SENSITIVE_VALUES) {
			expect(serialized).not.toContain(sensitive);
		}
	});

	it('rejects non-SQLSTATE codes and omits sqlstate for non-database reasons', async () => {
		vi.resetModules();
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const mod = await import('./auditHealth');

		mod.recordAuditFailure(
			{
				code: 'PGRST301',
				message: 'JWT secret leaked',
				details: '',
				hint: ''
			},
			{ fromDbResponse: true }
		);
		expect(warnSpy).toHaveBeenNthCalledWith(1, '[audit-health]', {
			category: 'audit_write_failure',
			reason: 'database_error'
		});
		expect(Object.keys(warnSpy.mock.calls[0][1] as Record<string, unknown>)).not.toContain(
			'sqlstate'
		);

		mod.resetAuditHealthForTest();
		warnSpy.mockClear();

		// Invalid SQLSTATE with injection text or 00000 must not be logged
		mod.recordAuditFailure(
			{ code: '22023; DROP TABLE audit_log', message: 'bad', details: '', hint: '' },
			{ fromDbResponse: true }
		);
		expect(warnSpy).toHaveBeenNthCalledWith(1, '[audit-health]', {
			category: 'audit_write_failure',
			reason: 'database_error'
		});

		mod.resetAuditHealthForTest();
		warnSpy.mockClear();

		// Fixed non-DB reasons never attach sqlstate even if error carries a code
		mod.recordAuditFailure({ code: '22023' }, { reason: 'missing_audit_context' });
		expect(warnSpy).toHaveBeenNthCalledWith(1, '[audit-health]', {
			category: 'audit_write_failure',
			reason: 'missing_audit_context'
		});

		mod.resetAuditHealthForTest();
		warnSpy.mockClear();

		// Plain Error with a code property is not treated as a trusted DB response
		const nonDbErr = Object.assign(new Error('secret@clinic.test'), { code: '22023' });
		mod.recordAuditFailure(nonDbErr);
		expect(warnSpy).toHaveBeenNthCalledWith(1, '[audit-health]', {
			category: 'audit_write_failure',
			reason: 'unexpected_error'
		});
		expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('secret@clinic.test');
	});

	it('classifies writer configuration and transport failures with fixed reasons', async () => {
		vi.resetModules();
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const mod = await import('./auditHealth');

		mod.recordAuditFailure(
			new Error(
				'Missing required environment variable SUPABASE_SERVICE_ROLE_KEY for trusted event writes'
			)
		);
		expect(warnSpy).toHaveBeenNthCalledWith(1, '[audit-health]', {
			category: 'audit_write_failure',
			reason: 'writer_configuration'
		});

		mod.recordAppEventFailure({
			code: '',
			message: 'TypeError: fetch failed',
			details: 'connect ECONNREFUSED 10.0.0.10:8000',
			hint: ''
		});
		expect(warnSpy).toHaveBeenNthCalledWith(2, '[audit-health]', {
			category: 'app_event_write_failure',
			reason: 'transport_error'
		});

		const networkErr = Object.assign(new TypeError('fetch failed'), {
			cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }
		});
		mod.recordLoginThrottleReadFailure(networkErr);
		expect(warnSpy).toHaveBeenNthCalledWith(3, '[audit-health]', {
			category: 'login_throttle_read_failure',
			reason: 'transport_error'
		});
		expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('10.0.0.10');
		expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
	});
});
