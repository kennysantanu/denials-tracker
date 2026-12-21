import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetEventWriterClient, mockWriteAuditEvent } = vi.hoisted(() => ({
	mockGetEventWriterClient: vi.fn(),
	mockWriteAuditEvent: vi.fn()
}));

vi.mock('./eventWriter', () => ({
	getEventWriterClient: (...args: unknown[]) => mockGetEventWriterClient(...args),
	writeAuditEvent: (...args: unknown[]) => mockWriteAuditEvent(...args)
}));

import { getHealthCounters } from './auditHealth';
import {
	logAuthorizationReadAudit,
	logFacilityReadAudit,
	logPatientLookupAudit,
	MAX_USER_AGENT_LENGTH,
	normalizeUserAgent,
	resolveAuthorizationAuditContext
} from './authorizationAudit';

const ACTOR_ID = '00000000-0000-4000-8000-000000000009';
const REQ_ID = '11111111-2222-4333-8444-555555555555';

function makeEvent(
	options: {
		clientIp?: string | null;
		userAgent?: string | null;
		getUser?: () => Promise<{ id: string } | null>;
	} = {}
) {
	const headers = new Headers();
	if (options.userAgent !== undefined && options.userAgent !== null) {
		headers.set('user-agent', options.userAgent);
	}
	return {
		locals: {
			getUser: options.getUser ?? vi.fn(async () => ({ id: ACTOR_ID })),
			requestId: REQ_ID,
			clientIp: options.clientIp ?? null
		},
		request: new Request('http://localhost/authorizations', { headers })
	} as any;
}

beforeEach(() => {
	mockGetEventWriterClient.mockReset();
	mockWriteAuditEvent.mockReset();
	mockWriteAuditEvent.mockResolvedValue(undefined);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('normalizeUserAgent', () => {
	it('trims values, converts whitespace-only strings to null, and caps length at 512 chars', () => {
		expect(normalizeUserAgent('  Mozilla/5.0  ')).toBe('Mozilla/5.0');
		expect(normalizeUserAgent('\t\n  Mozilla/5.0 \r\f\v')).toBe('Mozilla/5.0');
		expect(normalizeUserAgent('   ')).toBeNull();
		expect(normalizeUserAgent('\t\n\r\f\v')).toBeNull();
		expect(normalizeUserAgent(null)).toBeNull();
		expect(normalizeUserAgent(undefined)).toBeNull();

		const oversized = 'A'.repeat(MAX_USER_AGENT_LENGTH + 100);
		expect(normalizeUserAgent(oversized)).toHaveLength(MAX_USER_AGENT_LENGTH);
	});
});

describe('resolveAuthorizationAuditContext', () => {
	it('normalizes IPv4/IPv6/mapped-IPv6 and extracts server User-Agent', async () => {
		const event = makeEvent({
			clientIp: '::ffff:203.0.113.42',
			userAgent: '  ClinicBrowser/1.0  '
		});
		const ctx = await resolveAuthorizationAuditContext(event);
		expect(ctx).toEqual({
			actorId: ACTOR_ID,
			requestId: REQ_ID,
			ipAddress: '203.0.113.42',
			userAgent: 'ClinicBrowser/1.0'
		});
	});

	it('nulls malformed client IPs while retaining User-Agent', async () => {
		const event = makeEvent({
			clientIp: '10.0.0.1/24',
			userAgent: 'ClinicBrowser/2.0'
		});
		const ctx = await resolveAuthorizationAuditContext(event, ACTOR_ID);
		expect(ctx).toEqual({
			actorId: ACTOR_ID,
			requestId: REQ_ID,
			ipAddress: null,
			userAgent: 'ClinicBrowser/2.0'
		});
	});
});

describe('logAuthorizationReadAudit', () => {
	it('uses standard logAudit when validated IP is available and counts failures once', async () => {
		const event = makeEvent({ clientIp: '198.51.100.7', userAgent: 'ClinicBrowser/1.0' });
		const fakeWriter = { rpc: vi.fn() } as any;
		const beforeSuccess = getHealthCounters();

		await logAuthorizationReadAudit(
			event,
			ACTOR_ID,
			{ endpoint: '/authorizations', resultCount: 4 },
			null,
			fakeWriter
		);

		await vi.waitFor(() => expect(mockWriteAuditEvent).toHaveBeenCalledTimes(1));
		expect(mockWriteAuditEvent).toHaveBeenCalledWith(
			{
				actorRef: ACTOR_ID,
				requestId: REQ_ID,
				ipAddress: '198.51.100.7'
			},
			{
				action: 'view',
				resourceType: 'dialysis_authorization',
				resourceId: null,
				details: { endpoint: '/authorizations', resultCount: 4 }
			}
		);
		expect(fakeWriter.rpc).not.toHaveBeenCalled();
		expect(getHealthCounters().auditWriteFailures - beforeSuccess.auditWriteFailures).toBe(0);

		// Delegated failure through logAudit must only increment once
		const beforeFail = getHealthCounters();
		mockWriteAuditEvent.mockRejectedValueOnce({ code: '22023', message: 'schema reject' });
		await logAuthorizationReadAudit(
			event,
			ACTOR_ID,
			{ endpoint: '/authorizations', resultCount: 4 },
			null,
			fakeWriter
		);
		await vi.waitFor(() =>
			expect(getHealthCounters().auditWriteFailures - beforeFail.auditWriteFailures).toBe(1)
		);
	});

	it('falls back to trusted write_event with validated User-Agent when IP is missing', async () => {
		const event = makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' });
		const fakeWriter = { rpc: vi.fn(async () => ({ error: null })) } as any;
		const before = getHealthCounters();

		await logAuthorizationReadAudit(
			event,
			ACTOR_ID,
			{ endpoint: '/authorizations/[authorizationId]', resultCount: 1 },
			'42',
			fakeWriter
		);

		expect(mockWriteAuditEvent).not.toHaveBeenCalled();
		expect(fakeWriter.rpc).toHaveBeenCalledWith('write_event', {
			p_stream: 'audit',
			p_actor_ref: ACTOR_ID,
			p_request_id: REQ_ID,
			p_ip: null,
			p_user_agent: 'ClinicBrowser/1.0',
			p_payload: {
				action: 'view',
				resource_type: 'dialysis_authorization',
				resource_id: '42',
				details: {
					endpoint: '/authorizations/[authorizationId]',
					resultCount: 1
				}
			}
		});
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
	});

	it('counts missing-context skips, returned RPC errors, thrown errors, writer setup failures, and context errors once each', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const fakeWriter = { rpc: vi.fn() } as any;

		// 1. Missing context skip
		let before = getHealthCounters();
		await logAuthorizationReadAudit(
			makeEvent({ clientIp: 'invalid-ip', userAgent: '   ' }),
			ACTOR_ID,
			{ endpoint: '/authorizations', resultCount: 0 },
			null,
			fakeWriter
		);
		expect(mockWriteAuditEvent).not.toHaveBeenCalled();
		expect(fakeWriter.rpc).not.toHaveBeenCalled();
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		// 2. Returned RPC error on fallback
		before = getHealthCounters();
		fakeWriter.rpc.mockResolvedValueOnce({
			error: { code: '22023', message: 'secret payload error', details: '', hint: '' }
		});
		await logAuthorizationReadAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			{ endpoint: '/authorizations', resultCount: 2 },
			null,
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		// 3. Thrown error on fallback
		before = getHealthCounters();
		fakeWriter.rpc.mockRejectedValueOnce(new TypeError('fetch failed'));
		await logAuthorizationReadAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			{ endpoint: '/authorizations', resultCount: 2 },
			null,
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		// 4. Writer setup failure on fallback
		before = getHealthCounters();
		mockGetEventWriterClient.mockImplementationOnce(() => {
			throw new Error('Missing required environment variable SUPABASE_SERVICE_ROLE_KEY');
		});
		await logAuthorizationReadAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			{ endpoint: '/authorizations', resultCount: 2 },
			null
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		// 5. Unexpected context-resolution failure stays best-effort and increments once
		before = getHealthCounters();
		await logAuthorizationReadAudit(
			makeEvent({
				getUser: vi.fn(async () => {
					throw new Error('auth getUser boom for secret@clinic.test');
				})
			}),
			null,
			{ endpoint: '/authorizations', resultCount: 1 },
			null,
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);
		expect(consoleError).not.toHaveBeenCalled();
	});
});

describe('logFacilityReadAudit', () => {
	it('uses standard logAudit when validated IP is available', async () => {
		const event = makeEvent({ clientIp: '198.51.100.7', userAgent: 'ClinicBrowser/1.0' });
		const fakeWriter = { rpc: vi.fn() } as any;
		const before = getHealthCounters();

		await logFacilityReadAudit(event, ACTOR_ID, 3, fakeWriter);

		await vi.waitFor(() => expect(mockWriteAuditEvent).toHaveBeenCalledTimes(1));
		expect(mockWriteAuditEvent).toHaveBeenCalledWith(
			{
				actorRef: ACTOR_ID,
				requestId: REQ_ID,
				ipAddress: '198.51.100.7'
			},
			{
				action: 'view',
				resourceType: 'facility',
				resourceId: null,
				details: { resultCount: 3 }
			}
		);
		expect(fakeWriter.rpc).not.toHaveBeenCalled();
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
	});

	it('falls back to trusted write_event with validated User-Agent when IP is missing', async () => {
		const event = makeEvent({ clientIp: null, userAgent: '\t ClinicBrowser/1.0 \t' });
		const fakeWriter = { rpc: vi.fn(async () => ({ error: null })) } as any;
		const before = getHealthCounters();

		await logFacilityReadAudit(event, ACTOR_ID, 5, fakeWriter);

		expect(mockWriteAuditEvent).not.toHaveBeenCalled();
		expect(fakeWriter.rpc).toHaveBeenCalledWith('write_event', {
			p_stream: 'audit',
			p_actor_ref: ACTOR_ID,
			p_request_id: REQ_ID,
			p_ip: null,
			p_user_agent: 'ClinicBrowser/1.0',
			p_payload: {
				action: 'view',
				resource_type: 'facility',
				resource_id: null,
				details: { resultCount: 5 }
			}
		});
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
	});

	it('counts missing-context skips, fallback errors, writer setup failures, and context errors', async () => {
		const fakeWriter = { rpc: vi.fn() } as any;

		let before = getHealthCounters();
		await logFacilityReadAudit(
			makeEvent({ clientIp: 'invalid-ip', userAgent: '\t \t' }),
			ACTOR_ID,
			2,
			fakeWriter
		);
		await logFacilityReadAudit(
			makeEvent({ clientIp: null, userAgent: null }),
			ACTOR_ID,
			2,
			fakeWriter
		);
		expect(mockWriteAuditEvent).not.toHaveBeenCalled();
		expect(fakeWriter.rpc).not.toHaveBeenCalled();
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(2);

		before = getHealthCounters();
		fakeWriter.rpc.mockResolvedValueOnce({
			error: { code: '08006', message: 'db down', details: '', hint: '' }
		});
		await logFacilityReadAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			2,
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		fakeWriter.rpc.mockRejectedValueOnce(new Error('rpc threw'));
		await logFacilityReadAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			2,
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		mockGetEventWriterClient.mockImplementationOnce(() => {
			throw new Error('Missing required environment variable SUPABASE_SERVICE_ROLE_KEY');
		});
		await logFacilityReadAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			2
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		await logFacilityReadAudit(
			makeEvent({
				getUser: vi.fn(async () => {
					throw new Error('unexpected context failure');
				})
			}),
			null,
			2,
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);
	});
});

describe('logPatientLookupAudit', () => {
	it('uses logAudit with IP and falls back to write_event with User-Agent', async () => {
		const fakeWriter = { rpc: vi.fn(async () => ({ error: null })) } as any;
		const before = getHealthCounters();

		await logPatientLookupAudit(
			makeEvent({ clientIp: '198.51.100.7', userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			{ endpoint: '/authorizations/new?/findPatient', resultCount: 2 },
			fakeWriter
		);
		await vi.waitFor(() => expect(mockWriteAuditEvent).toHaveBeenCalledTimes(1));
		expect(mockWriteAuditEvent).toHaveBeenCalledWith(
			{
				actorRef: ACTOR_ID,
				requestId: REQ_ID,
				ipAddress: '198.51.100.7'
			},
			{
				action: 'view',
				resourceType: 'patients',
				resourceId: null,
				details: { endpoint: '/authorizations/new?/findPatient', resultCount: 2 }
			}
		);

		await logPatientLookupAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			{ endpoint: '/authorizations/new?/findPatient', resultCount: 3 },
			fakeWriter
		);
		expect(fakeWriter.rpc).toHaveBeenCalledWith('write_event', {
			p_stream: 'audit',
			p_actor_ref: ACTOR_ID,
			p_request_id: REQ_ID,
			p_ip: null,
			p_user_agent: 'ClinicBrowser/1.0',
			p_payload: {
				action: 'view',
				resource_type: 'patients',
				resource_id: null,
				details: { endpoint: '/authorizations/new?/findPatient', resultCount: 3 }
			}
		});
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
	});

	it('counts missing-context skips, fallback errors, writer setup failures, and context errors', async () => {
		const fakeWriter = { rpc: vi.fn() } as any;

		let before = getHealthCounters();
		await logPatientLookupAudit(
			makeEvent({ clientIp: null, userAgent: '   ' }),
			ACTOR_ID,
			{ endpoint: '/authorizations/new?/findPatient', resultCount: 0 },
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		fakeWriter.rpc.mockResolvedValueOnce({
			error: { code: '22023', message: 'schema fail', details: '', hint: 'audit_write_failed' }
		});
		await logPatientLookupAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			{ endpoint: '/authorizations/new?/findPatient', resultCount: 1 },
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		fakeWriter.rpc.mockRejectedValueOnce(new TypeError('fetch failed'));
		await logPatientLookupAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			{ endpoint: '/authorizations/new?/findPatient', resultCount: 1 },
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		mockGetEventWriterClient.mockImplementationOnce(() => {
			throw new Error('Missing required environment variable SUPABASE_SERVICE_ROLE_KEY');
		});
		await logPatientLookupAudit(
			makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' }),
			ACTOR_ID,
			{ endpoint: '/authorizations/new?/findPatient', resultCount: 1 }
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		await logPatientLookupAudit(
			makeEvent({
				getUser: vi.fn(async () => {
					throw new Error('context failure');
				})
			}),
			null,
			{ endpoint: '/authorizations/new?/findPatient', resultCount: 1 },
			fakeWriter
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);
	});

	it('emits missing_audit_context reason on first missing-context skip in isolated module state', async () => {
		vi.resetModules();
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { logPatientLookupAudit: isolatedLog } = await import('./authorizationAudit');
		const { getHealthCounters: isolatedCounters } = await import('./auditHealth');

		await isolatedLog(
			makeEvent({ clientIp: null, userAgent: null }),
			ACTOR_ID,
			{ endpoint: '/authorizations/new?/findPatient', resultCount: 0 },
			{ rpc: vi.fn() } as any
		);

		expect(isolatedCounters().auditWriteFailures).toBe(1);
		expect(warnSpy).toHaveBeenCalledTimes(1);
		expect(warnSpy).toHaveBeenCalledWith('[audit-health]', {
			category: 'audit_write_failure',
			reason: 'missing_audit_context'
		});
	});
});
