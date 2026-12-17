import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./audit', () => ({ logAudit: vi.fn() }));

import { logAudit } from './audit';
import {
	logAuthorizationReadAudit,
	logFacilityReadAudit,
	MAX_USER_AGENT_LENGTH,
	normalizeUserAgent,
	resolveAuthorizationAuditContext
} from './authorizationAudit';

const ACTOR_ID = '00000000-0000-4000-8000-000000000009';
const REQ_ID = '11111111-2222-4333-8444-555555555555';

function makeEvent(options: { clientIp?: string | null; userAgent?: string | null } = {}) {
	const headers = new Headers();
	if (options.userAgent !== undefined && options.userAgent !== null) {
		headers.set('user-agent', options.userAgent);
	}
	return {
		locals: {
			getUser: vi.fn(async () => ({ id: ACTOR_ID })),
			requestId: REQ_ID,
			clientIp: options.clientIp ?? null
		},
		request: new Request('http://localhost/authorizations', { headers })
	} as any;
}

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
	beforeEach(() => {
		vi.clearAllMocks();
	});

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
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('uses standard logAudit when validated IP is available', async () => {
		const event = makeEvent({ clientIp: '198.51.100.7', userAgent: 'ClinicBrowser/1.0' });
		const fakeWriter = { rpc: vi.fn() } as any;

		await logAuthorizationReadAudit(
			event,
			ACTOR_ID,
			{ endpoint: '/authorizations', resultCount: 4 },
			null,
			fakeWriter
		);

		expect(logAudit).toHaveBeenCalledWith(
			{
				actorRef: ACTOR_ID,
				requestId: REQ_ID,
				ipAddress: '198.51.100.7'
			},
			'view',
			'dialysis_authorization',
			null,
			{ endpoint: '/authorizations', resultCount: 4 }
		);
		expect(fakeWriter.rpc).not.toHaveBeenCalled();
	});

	it('falls back to trusted write_event with validated User-Agent when IP is missing', async () => {
		const event = makeEvent({ clientIp: null, userAgent: 'ClinicBrowser/1.0' });
		const fakeWriter = { rpc: vi.fn(async () => ({ error: null })) } as any;

		await logAuthorizationReadAudit(
			event,
			ACTOR_ID,
			{ endpoint: '/authorizations/[authorizationId]', resultCount: 1 },
			'42',
			fakeWriter
		);

		expect(logAudit).not.toHaveBeenCalled();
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
	});

	it('skips write and logs sanitized diagnostic when both IP and User-Agent are unavailable', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const event = makeEvent({ clientIp: 'invalid-ip', userAgent: '   ' });
		const fakeWriter = { rpc: vi.fn() } as any;

		await logAuthorizationReadAudit(
			event,
			ACTOR_ID,
			{ endpoint: '/authorizations', resultCount: 0 },
			null,
			fakeWriter
		);

		expect(logAudit).not.toHaveBeenCalled();
		expect(fakeWriter.rpc).not.toHaveBeenCalled();
		expect(errorSpy).toHaveBeenCalledWith(
			'[authorization-audit] Skipping read audit due to missing request context',
			{ endpoint: '/authorizations' }
		);
		errorSpy.mockRestore();
	});
});

describe('logFacilityReadAudit', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('uses standard logAudit when validated IP is available', async () => {
		const event = makeEvent({ clientIp: '198.51.100.7', userAgent: 'ClinicBrowser/1.0' });
		const fakeWriter = { rpc: vi.fn() } as any;

		await logFacilityReadAudit(event, ACTOR_ID, 3, fakeWriter);

		expect(logAudit).toHaveBeenCalledWith(
			{
				actorRef: ACTOR_ID,
				requestId: REQ_ID,
				ipAddress: '198.51.100.7'
			},
			'view',
			'facility',
			null,
			{ resultCount: 3 }
		);
		expect(fakeWriter.rpc).not.toHaveBeenCalled();
	});

	it('falls back to trusted write_event with validated User-Agent when IP is missing', async () => {
		const event = makeEvent({ clientIp: null, userAgent: '\t ClinicBrowser/1.0 \t' });
		const fakeWriter = { rpc: vi.fn(async () => ({ error: null })) } as any;

		await logFacilityReadAudit(event, ACTOR_ID, 5, fakeWriter);

		expect(logAudit).not.toHaveBeenCalled();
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
	});

	it('skips write when IP is missing and User-Agent is whitespace-only or absent', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const fakeWriter = { rpc: vi.fn() } as any;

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

		expect(logAudit).not.toHaveBeenCalled();
		expect(fakeWriter.rpc).not.toHaveBeenCalled();
		expect(errorSpy).toHaveBeenCalledTimes(2);
		expect(errorSpy).toHaveBeenCalledWith(
			'[facility-audit] Skipping read audit due to missing request context'
		);
		errorSpy.mockRestore();
	});
});
