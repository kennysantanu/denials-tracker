import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, mockGetAuditSupabaseClient, mockLogAudit } = vi.hoisted(() => ({
	mockEnv: {} as Record<string, string | undefined>,
	mockGetAuditSupabaseClient: vi.fn(),
	mockLogAudit: vi.fn()
}));

vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));
vi.mock('$lib/server/audit', () => ({
	getAuditSupabaseClient: (...args: unknown[]) => mockGetAuditSupabaseClient(...args),
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));

import { getHealthCounters } from '$lib/server/auditHealth';
import { actions } from './+page.server';

function makeFormRequest(email: string, password: string): Request {
	const body = new URLSearchParams({ email, password });
	return new Request('http://localhost/signin', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body
	});
}

function makeRateLimitClient(count: number | null, error: Error | null = null) {
	const eqCalls: Array<[string, unknown]> = [];
	const query = {
		select: vi.fn().mockReturnThis(),
		eq: vi.fn((col: string, val: unknown) => {
			eqCalls.push([col, val]);
			return query;
		}),
		gte: vi.fn().mockResolvedValue({ count, error })
	};
	const from = vi.fn(() => query);
	return { client: { from }, from, query, eqCalls };
}

beforeEach(() => {
	delete mockEnv.MAX_LOGIN_ATTEMPTS;
	mockGetAuditSupabaseClient.mockReset();
	mockLogAudit.mockReset();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('/signin rate limit lookup', () => {
	it('queries audit_log with locals.clientIp and returns 429 when count reaches max attempts', async () => {
		const { client, from, eqCalls } = makeRateLimitClient(5);
		mockGetAuditSupabaseClient.mockReturnValue(client);
		const signInWithPassword = vi.fn();

		const result = await actions.default({
			request: makeFormRequest('user@example.com', 'wrongpass'),
			locals: {
				supabase: { auth: { signInWithPassword } } as any,
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: '203.0.113.10'
			},
			url: new URL('http://localhost/signin')
		} as any);

		expect(from).toHaveBeenCalledWith('audit_log');
		expect(eqCalls).toContainEqual(['action', 'login_failed']);
		expect(eqCalls).toContainEqual(['ip_address', '203.0.113.10']);
		expect(signInWithPassword).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			status: 429,
			data: {
				error: 'Too many failed login attempts. Please try again later.'
			}
		});
	});

	it('skips the rate-limit lookup when locals.clientIp is null', async () => {
		const signInWithPassword = vi.fn().mockResolvedValue({
			data: { user: null },
			error: { message: 'Invalid login credentials' }
		});

		const result = await actions.default({
			request: makeFormRequest('user@example.com', 'wrongpass'),
			locals: {
				supabase: { auth: { signInWithPassword } } as any,
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: null
			},
			url: new URL('http://localhost/signin')
		} as any);

		expect(mockGetAuditSupabaseClient).not.toHaveBeenCalled();
		expect(signInWithPassword).toHaveBeenCalledWith({
			email: 'user@example.com',
			password: 'wrongpass'
		});
		expect(mockLogAudit).toHaveBeenCalledWith(
			{
				actorRef: null,
				requestId: '11111111-2222-4333-8444-555555555555',
				ipAddress: null
			},
			'login_failed',
			'session',
			null,
			{ email: 'user@example.com' }
		);
		expect(result).toMatchObject({
			status: 400,
			data: {
				error: 'Invalid email or password.'
			}
		});
	});

	it('counts returned error, thrown error, and unusable null count on throttle lookup and fails open to credential verification', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

		// 1. Returned DB/PostgREST error
		const returnedErrClient = makeRateLimitClient(null, {
			code: '08006',
			message: 'connection failure to 10.0.0.5',
			details: '',
			hint: ''
		} as any);
		mockGetAuditSupabaseClient.mockReturnValueOnce(returnedErrClient.client);
		const signIn1 = vi.fn().mockResolvedValue({
			data: { user: null },
			error: { message: 'Invalid login credentials' }
		});
		let before = getHealthCounters();
		const res1 = await actions.default({
			request: makeFormRequest('user@example.com', 'wrongpass'),
			locals: {
				supabase: { auth: { signInWithPassword: signIn1 } } as any,
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: '203.0.113.10'
			},
			url: new URL('http://localhost/signin')
		} as any);
		expect(getHealthCounters().loginThrottleReadFailures - before.loginThrottleReadFailures).toBe(
			1
		);
		expect(signIn1).toHaveBeenCalledTimes(1);
		expect(res1).toMatchObject({ status: 400 });

		// 2. Thrown error during throttle lookup (e.g. client setup throw)
		mockGetAuditSupabaseClient.mockImplementationOnce(() => {
			throw new Error('client setup threw for 203.0.113.10');
		});
		const signIn2 = vi.fn().mockResolvedValue({
			data: { user: null },
			error: { message: 'Invalid login credentials' }
		});
		before = getHealthCounters();
		const res2 = await actions.default({
			request: makeFormRequest('user@example.com', 'wrongpass'),
			locals: {
				supabase: { auth: { signInWithPassword: signIn2 } } as any,
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: '203.0.113.10'
			},
			url: new URL('http://localhost/signin')
		} as any);
		expect(getHealthCounters().loginThrottleReadFailures - before.loginThrottleReadFailures).toBe(
			1
		);
		expect(signIn2).toHaveBeenCalledTimes(1);
		expect(res2).toMatchObject({ status: 400 });

		// 3. Unusable null count with null error
		const nullCountClient = makeRateLimitClient(null, null);
		mockGetAuditSupabaseClient.mockReturnValueOnce(nullCountClient.client);
		const signIn3 = vi.fn().mockResolvedValue({
			data: { user: null },
			error: { message: 'Invalid login credentials' }
		});
		before = getHealthCounters();
		const res3 = await actions.default({
			request: makeFormRequest('user@example.com', 'wrongpass'),
			locals: {
				supabase: { auth: { signInWithPassword: signIn3 } } as any,
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: '203.0.113.10'
			},
			url: new URL('http://localhost/signin')
		} as any);
		expect(getHealthCounters().loginThrottleReadFailures - before.loginThrottleReadFailures).toBe(
			1
		);
		expect(signIn3).toHaveBeenCalledTimes(1);
		expect(res3).toMatchObject({ status: 400 });

		expect(consoleError).not.toHaveBeenCalled();
	});

	it('does not increment loginThrottleReadFailures on normal 429 or no-IP sign-in', async () => {
		const before = getHealthCounters();
		const { client } = makeRateLimitClient(5);
		mockGetAuditSupabaseClient.mockReturnValueOnce(client);
		const signInWithPassword = vi.fn();

		const blocked = await actions.default({
			request: makeFormRequest('user@example.com', 'wrongpass'),
			locals: {
				supabase: { auth: { signInWithPassword } } as any,
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: '203.0.113.10'
			},
			url: new URL('http://localhost/signin')
		} as any);
		expect(blocked).toMatchObject({ status: 429 });
		expect(signInWithPassword).not.toHaveBeenCalled();

		const signInNoIp = vi.fn().mockResolvedValue({
			data: { user: null },
			error: { message: 'Invalid login credentials' }
		});
		await actions.default({
			request: makeFormRequest('user@example.com', 'wrongpass'),
			locals: {
				supabase: { auth: { signInWithPassword: signInNoIp } } as any,
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: null
			},
			url: new URL('http://localhost/signin')
		} as any);

		expect(getHealthCounters().loginThrottleReadFailures - before.loginThrottleReadFailures).toBe(
			0
		);
	});
});

describe('/signin audit events', () => {
	it('records actor attribution without email in details on successful login', async () => {
		const { client } = makeRateLimitClient(0);
		mockGetAuditSupabaseClient.mockReturnValueOnce(client);
		const userId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
		const signInWithPassword = vi.fn().mockResolvedValue({
			data: { user: { id: userId } },
			error: null
		});

		await expect(
			actions.default({
				request: makeFormRequest('User@Example.COM', 'correctpass'),
				locals: {
					supabase: { auth: { signInWithPassword } } as any,
					requestId: '11111111-2222-4333-8444-555555555555',
					clientIp: '203.0.113.10'
				},
				url: new URL('http://localhost/signin')
			} as any)
		).rejects.toMatchObject({ status: 303, location: '/record' });

		expect(signInWithPassword).toHaveBeenCalledWith({
			email: 'user@example.com',
			password: 'correctpass'
		});
		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{
				actorRef: userId,
				requestId: '11111111-2222-4333-8444-555555555555',
				ipAddress: '203.0.113.10'
			},
			'login',
			'session'
		);
		expect(mockLogAudit.mock.calls[0]?.[4]).toBeUndefined();
		expect(JSON.stringify(mockLogAudit.mock.calls[0])).not.toContain('user@example.com');
	});

	it('retains normalized email and client IP on failed login audit events', async () => {
		const { client } = makeRateLimitClient(1);
		mockGetAuditSupabaseClient.mockReturnValueOnce(client);
		const signInWithPassword = vi.fn().mockResolvedValue({
			data: { user: null },
			error: { message: 'Invalid login credentials' }
		});

		const result = await actions.default({
			request: makeFormRequest('Target.User@Example.COM', 'wrongpass'),
			locals: {
				supabase: { auth: { signInWithPassword } } as any,
				requestId: '11111111-2222-4333-8444-555555555555',
				clientIp: '203.0.113.10'
			},
			url: new URL('http://localhost/signin')
		} as any);

		expect(result).toMatchObject({
			status: 400,
			data: {
				error: 'Invalid email or password.'
			}
		});
		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{
				actorRef: null,
				requestId: '11111111-2222-4333-8444-555555555555',
				ipAddress: '203.0.113.10'
			},
			'login_failed',
			'session',
			null,
			{ email: 'target.user@example.com' }
		);
	});
});
