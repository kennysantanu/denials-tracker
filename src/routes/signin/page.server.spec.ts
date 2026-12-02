import { beforeEach, describe, expect, it, vi } from 'vitest';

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
});
