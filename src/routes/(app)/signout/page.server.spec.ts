import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockLogAudit } = vi.hoisted(() => ({
	mockLogAudit: vi.fn()
}));

vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));

import { actions } from './+page.server';

const STORAGE_KEY = 'sb-denials-auth-token';

function makeCookies(names: string[]) {
	return {
		getAll: vi.fn(() => names.map((name) => ({ name, value: 'v' }))),
		delete: vi.fn()
	};
}

function makeEvent({
	user = { id: 'user-1' } as { id: string } | null,
	signOut = vi.fn().mockResolvedValue({ error: null }),
	cookieNames = [
		STORAGE_KEY,
		`${STORAGE_KEY}.0`,
		`${STORAGE_KEY}.1`,
		`${STORAGE_KEY}-code-verifier`,
		`${STORAGE_KEY}-extra`,
		`${STORAGE_KEY}-code-verifier-extra`,
		'other-cookie'
	]
} = {}) {
	const cookies = makeCookies(cookieNames);
	const getUser = vi.fn().mockResolvedValue(user);
	const event = {
		cookies,
		locals: {
			getUser,
			supabase: {
				auth: {
					storageKey: STORAGE_KEY,
					signOut
				}
			} as any,
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '203.0.113.10'
		}
	};

	return { event, cookies, getUser, signOut };
}

beforeEach(() => {
	mockLogAudit.mockReset();
});

describe('/signout action', () => {
	it('logs logout, signs out globally with no arguments, leaves cookies intact, and redirects to /signin on success', async () => {
		const { event, cookies, signOut } = makeEvent();

		await expect(actions.default(event as any)).rejects.toMatchObject({
			status: 303,
			location: '/signin'
		});

		expect(signOut).toHaveBeenCalledTimes(1);
		expect(signOut).toHaveBeenCalledWith();
		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{
				actorRef: 'user-1',
				requestId: '11111111-2222-4333-8444-555555555555',
				ipAddress: '203.0.113.10'
			},
			'logout',
			'session'
		);
		expect(cookies.delete).not.toHaveBeenCalled();
	});

	it('clears local auth cookies, skips audit logging, and redirects to /signin?logout=failed when signOut returns an error', async () => {
		const signOut = vi.fn().mockResolvedValue({ error: new Error('Auth server unavailable') });
		const { event, cookies } = makeEvent({ signOut });

		await expect(actions.default(event as any)).rejects.toMatchObject({
			status: 303,
			location: '/signin?logout=failed'
		});

		expect(signOut).toHaveBeenCalledTimes(1);
		expect(signOut).toHaveBeenCalledWith();
		expect(mockLogAudit).not.toHaveBeenCalled();
		expect(cookies.delete).toHaveBeenCalledTimes(4);
		expect(cookies.delete.mock.calls).toEqual([
			[STORAGE_KEY, { path: '/', secure: false }],
			[`${STORAGE_KEY}.0`, { path: '/', secure: false }],
			[`${STORAGE_KEY}.1`, { path: '/', secure: false }],
			[`${STORAGE_KEY}-code-verifier`, { path: '/', secure: false }]
		]);
	});

	it('clears local auth cookies, skips audit logging, and redirects to /signin?logout=failed when signOut rejects', async () => {
		const signOut = vi.fn().mockRejectedValue(new Error('Network failure'));
		const { event, cookies } = makeEvent({ signOut });

		await expect(actions.default(event as any)).rejects.toMatchObject({
			status: 303,
			location: '/signin?logout=failed'
		});

		expect(signOut).toHaveBeenCalledTimes(1);
		expect(signOut).toHaveBeenCalledWith();
		expect(mockLogAudit).not.toHaveBeenCalled();
		expect(cookies.delete).toHaveBeenCalledTimes(4);
		expect(cookies.delete.mock.calls).toEqual([
			[STORAGE_KEY, { path: '/', secure: false }],
			[`${STORAGE_KEY}.0`, { path: '/', secure: false }],
			[`${STORAGE_KEY}.1`, { path: '/', secure: false }],
			[`${STORAGE_KEY}-code-verifier`, { path: '/', secure: false }]
		]);
	});

	it('still runs sign-out and redirects without throwing when user is missing', async () => {
		const { event, cookies, signOut } = makeEvent({ user: null });

		await expect(actions.default(event as any)).rejects.toMatchObject({
			status: 303,
			location: '/signin'
		});

		expect(signOut).toHaveBeenCalledTimes(1);
		expect(signOut).toHaveBeenCalledWith();
		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{
				actorRef: null,
				requestId: '11111111-2222-4333-8444-555555555555',
				ipAddress: '203.0.113.10'
			},
			'logout',
			'session'
		);
		expect(cookies.delete).not.toHaveBeenCalled();
	});

	it('clears browser-namespace Supabase auth cookies and chunks on failure while keeping unrelated sb-* cookies', async () => {
		const signOut = vi.fn().mockResolvedValue({ error: new Error('Auth server unavailable') });
		const { event, cookies } = makeEvent({
			signOut,
			cookieNames: [
				STORAGE_KEY,
				'sb-localhost-auth-token',
				'sb-localhost-auth-token.0',
				'sb-localhost-auth-token-code-verifier',
				'sb-localhost-auth-token-extra',
				'sb-localhost-auth-token-code-verifier-extra',
				'sb-config',
				'sb-other',
				'other-cookie'
			]
		});

		await expect(actions.default(event as any)).rejects.toMatchObject({
			status: 303,
			location: '/signin?logout=failed'
		});

		expect(mockLogAudit).not.toHaveBeenCalled();
		expect(cookies.delete).toHaveBeenCalledTimes(4);
		expect(cookies.delete.mock.calls).toEqual([
			[STORAGE_KEY, { path: '/', secure: false }],
			['sb-localhost-auth-token', { path: '/', secure: false }],
			['sb-localhost-auth-token.0', { path: '/', secure: false }],
			['sb-localhost-auth-token-code-verifier', { path: '/', secure: false }]
		]);
	});

	it('leaves browser-namespace Supabase auth cookies intact when signOut succeeds', async () => {
		const { event, cookies } = makeEvent({
			cookieNames: [
				STORAGE_KEY,
				'sb-localhost-auth-token',
				'sb-localhost-auth-token.0',
				'sb-config',
				'sb-other'
			]
		});

		await expect(actions.default(event as any)).rejects.toMatchObject({
			status: 303,
			location: '/signin'
		});

		expect(cookies.delete).not.toHaveBeenCalled();
	});
});
