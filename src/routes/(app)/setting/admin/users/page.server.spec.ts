import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	mockCreateClient,
	mockAuthCreateUser,
	mockAuthUpdateUserById,
	mockEnv,
	mockGetServerSupabaseUrl,
	mockRequirePermission,
	mockLogAudit,
	mockLogAppEvent
} = vi.hoisted(() => {
	const mockAuthCreateUser = vi.fn();
	const mockAuthUpdateUserById = vi.fn();
	const mockCreateClient = vi.fn((..._args: unknown[]) => ({
		auth: {
			admin: {
				createUser: mockAuthCreateUser,
				updateUserById: mockAuthUpdateUserById
			}
		}
	}));

	return {
		mockCreateClient,
		mockAuthCreateUser,
		mockAuthUpdateUserById,
		mockEnv: { SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key' } as Record<
			string,
			string | undefined
		>,
		mockGetServerSupabaseUrl: vi.fn((..._args: unknown[]) => 'http://127.0.0.1:54321'),
		mockRequirePermission: vi.fn().mockResolvedValue(undefined),
		mockLogAudit: vi.fn(),
		mockLogAppEvent: vi.fn()
	};
});

vi.mock('@supabase/supabase-js', () => ({
	createClient: (...args: unknown[]) => mockCreateClient(...args)
}));
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));
vi.mock('$lib/server/supabaseUrl', () => ({
	getServerSupabaseUrl: (...args: unknown[]) => mockGetServerSupabaseUrl(...args)
}));
vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args)
}));
vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));
vi.mock('$lib/server/appEvents', () => ({
	logAppEvent: (...args: unknown[]) => mockLogAppEvent(...args)
}));

import { actions } from './+page.server';

function makeFormRequest(fields: Record<string, string>): Request {
	const body = new URLSearchParams(fields);
	return new Request('http://localhost/setting/admin/users', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body
	});
}

function makeEvent(fields: Record<string, string>) {
	return {
		request: makeFormRequest(fields),
		locals: {
			getUser: vi.fn().mockResolvedValue({ id: 'admin-user-1', email: 'admin@example.com' }),
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '127.0.0.1'
		},
		url: new URL('http://localhost/setting/admin/users')
	} as any;
}

beforeEach(() => {
	mockCreateClient.mockReset();
	mockAuthCreateUser.mockReset();
	mockAuthUpdateUserById.mockReset();
	mockGetServerSupabaseUrl.mockReset();
	mockRequirePermission.mockReset();
	mockLogAudit.mockReset();
	mockLogAppEvent.mockReset();

	mockEnv.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
	mockGetServerSupabaseUrl.mockReturnValue('http://127.0.0.1:54321');
	mockRequirePermission.mockResolvedValue(undefined);
	mockAuthCreateUser.mockResolvedValue({
		data: { user: { id: 'created-user-1' } },
		error: null
	});
	mockAuthUpdateUserById.mockResolvedValue({
		data: { user: { id: 'target-user-1' } },
		error: null
	});
	mockCreateClient.mockReturnValue({
		auth: {
			admin: {
				createUser: mockAuthCreateUser,
				updateUserById: mockAuthUpdateUserById
			}
		}
	});
});

describe('/setting/admin/users password policy', () => {
	it('rejects resetPassword with a short password before calling Supabase', async () => {
		const result = (await actions.resetPassword(
			makeEvent({ id: 'target-user-1', password: 'Ab1!cdef' })
		)) as any;

		expect(result.status).toBe(400);
		expect(result.data.form.errors.password).toContain('Password must be at least 12 characters');
		expect(mockCreateClient).not.toHaveBeenCalled();
		expect(mockAuthUpdateUserById).not.toHaveBeenCalled();
	});

	it('rejects createUser with a short password before calling Supabase', async () => {
		const result = (await actions.createUser(
			makeEvent({ email: 'newuser@example.com', password: 'Ab1!cdef' })
		)) as any;

		expect(result.status).toBe(400);
		expect(result.data.createForm.errors.password).toContain(
			'Password must be at least 12 characters'
		);
		expect(mockCreateClient).not.toHaveBeenCalled();
		expect(mockAuthCreateUser).not.toHaveBeenCalled();
	});

	it('allows resetPassword when the password satisfies the policy', async () => {
		await actions.resetPassword(makeEvent({ id: 'target-user-1', password: 'Ab1!cdefghij' }));

		expect(mockAuthUpdateUserById).toHaveBeenCalledWith('target-user-1', {
			password: 'Ab1!cdefghij'
		});
	});

	it('allows createUser when the password satisfies the policy', async () => {
		await actions.createUser(makeEvent({ email: 'newuser@example.com', password: 'Ab1!cdefghij' }));

		expect(mockAuthCreateUser).toHaveBeenCalledWith({
			email: 'newuser@example.com',
			password: 'Ab1!cdefghij',
			email_confirm: true
		});
	});
});
