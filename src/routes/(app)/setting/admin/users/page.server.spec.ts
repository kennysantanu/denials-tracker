import { beforeEach, describe, expect, it, vi } from 'vitest';

const ADMIN_USER_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_USER_ID = '22222222-2222-4222-8222-222222222222';
const REQUEST_ID = '33333333-3333-4333-8333-333333333333';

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
		mockRequirePermission: vi.fn(),
		mockLogAudit: vi.fn(),
		mockLogAppEvent: vi.fn()
	};
});

vi.mock('@supabase/supabase-js', () => ({
	createClient: (...args: unknown[]) => mockCreateClient(...args),
	isAuthApiError: (error: unknown) =>
		typeof error === 'object' &&
		error !== null &&
		'__isAuthError' in error &&
		(error as { name?: string }).name === 'AuthApiError'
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

function makeEvent(
	fields: Record<string, string>,
	options?: { user?: { id: string; email: string } | null; requestId?: string }
) {
	const user =
		options && 'user' in options ? options.user : { id: ADMIN_USER_ID, email: 'admin@example.com' };
	return {
		request: makeFormRequest(fields),
		locals: {
			getUser: vi.fn().mockResolvedValue(user),
			requestId: options?.requestId ?? REQUEST_ID,
			clientIp: '127.0.0.1'
		},
		url: new URL('http://localhost/setting/admin/users')
	} as any;
}

function assertNoSecretsInEvents(forbidden: string[]) {
	const serialized = JSON.stringify({
		auditCalls: mockLogAudit.mock.calls,
		appCalls: mockLogAppEvent.mock.calls
	});
	for (const secret of forbidden) {
		expect(serialized).not.toContain(secret);
	}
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
	mockRequirePermission.mockResolvedValue({
		allowed: true,
		permissionKey: 'user.update',
		permissionSource: 'new',
		roleIds: [1],
		viaBreakGlass: false
	});
	mockAuthCreateUser.mockResolvedValue({
		data: { user: { id: 'created-user-1' } },
		error: null
	});
	mockAuthUpdateUserById.mockResolvedValue({
		data: { user: { id: TARGET_USER_ID } },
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
			makeEvent({ id: TARGET_USER_ID, password: 'Ab1!cdef' })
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
		await actions.resetPassword(makeEvent({ id: TARGET_USER_ID, password: 'Ab1!cdefghij' }));

		expect(mockAuthUpdateUserById).toHaveBeenCalledWith(TARGET_USER_ID, {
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

describe('/setting/admin/users resetPassword outcome events', () => {
	it('does not emit password events when unauthenticated or denied by requirePermission', async () => {
		await expect(
			actions.resetPassword(
				makeEvent({ id: TARGET_USER_ID, password: 'Ab1!cdefghij' }, { user: null })
			)
		).rejects.toMatchObject({ status: 303, location: '/signin' });

		expect(mockLogAudit).not.toHaveBeenCalled();
		expect(mockLogAppEvent).not.toHaveBeenCalled();

		mockRequirePermission.mockRejectedValueOnce({ status: 403, body: { message: 'Forbidden' } });
		await expect(
			actions.resetPassword(makeEvent({ id: TARGET_USER_ID, password: 'Ab1!cdefghij' }))
		).rejects.toMatchObject({ status: 403 });

		expect(mockLogAudit).not.toHaveBeenCalled();
		expect(mockLogAppEvent).not.toHaveBeenCalled();
	});

	it('emits correlated validation_failed events preserving a valid UUID target when password is invalid', async () => {
		const secretPassword = 'Ab1!short-secret';
		const result = (await actions.resetPassword(
			makeEvent({ id: TARGET_USER_ID, password: 'Ab1!short' })
		)) as any;

		expect(result.status).toBe(400);
		expect(mockAuthUpdateUserById).not.toHaveBeenCalled();

		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			TARGET_USER_ID,
			{ result: 'validation_failed', permission_source: 'new' }
		);

		expect(mockLogAppEvent).toHaveBeenCalledTimes(1);
		expect(mockLogAppEvent).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			{
				eventName: 'user.password_reset',
				featureArea: 'admin.users',
				outcome: 'failed',
				actorRoleIds: [1],
				permissionKey: 'user.update',
				permissionSource: 'new',
				resourceType: 'user',
				resourceId: TARGET_USER_ID,
				metadata: { result: 'validation_failed' }
			}
		);

		assertNoSecretsInEvents([
			'Ab1!short',
			secretPassword,
			'admin@example.com',
			'test-service-role-key'
		]);
	});

	it('records null target on validation_failed when id is missing', async () => {
		const result = (await actions.resetPassword(makeEvent({ password: 'Ab1!cdefghij' }))) as any;

		expect(result.status).toBe(400);
		expect(mockAuthUpdateUserById).not.toHaveBeenCalled();

		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			null,
			{ result: 'validation_failed', permission_source: 'new' }
		);
		expect(mockLogAppEvent).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			expect.objectContaining({
				eventName: 'user.password_reset',
				outcome: 'failed',
				resourceType: 'user',
				resourceId: null,
				metadata: { result: 'validation_failed' }
			})
		);
	});

	it('records null target on validation_failed when id is malformed', async () => {
		const malformedId = 'not-a-uuid-secret-value';
		const result = (await actions.resetPassword(
			makeEvent({ id: malformedId, password: 'Ab1!cdefghij' })
		)) as any;

		expect(result.status).toBe(400);
		expect(mockAuthUpdateUserById).not.toHaveBeenCalled();

		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			null,
			{ result: 'validation_failed', permission_source: 'new' }
		);
		expect(mockLogAppEvent).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			expect.objectContaining({
				eventName: 'user.password_reset',
				outcome: 'failed',
				resourceType: 'user',
				resourceId: null,
				metadata: { result: 'validation_failed' }
			})
		);

		assertNoSecretsInEvents([malformedId, 'Ab1!cdefghij']);
	});

	it('emits password_provider_error on returned auth error without leaking provider message', async () => {
		const providerMessage = 'upstream auth error token=secret-jwt-123';
		mockAuthUpdateUserById.mockResolvedValueOnce({
			data: { user: null },
			error: { message: providerMessage, status: 500 }
		});

		const result = (await actions.resetPassword(
			makeEvent({ id: TARGET_USER_ID, password: 'Ab1!cdefghij' })
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Failed to reset password');
		expect(JSON.stringify(result)).not.toContain(providerMessage);

		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			TARGET_USER_ID,
			{ result: 'password_provider_error', permission_source: 'new' }
		);
		expect(mockLogAppEvent).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			{
				eventName: 'user.password_reset',
				featureArea: 'admin.users',
				outcome: 'failed',
				actorRoleIds: [1],
				permissionKey: 'user.update',
				permissionSource: 'new',
				resourceType: 'user',
				resourceId: TARGET_USER_ID,
				metadata: { result: 'password_provider_error' }
			}
		);

		assertNoSecretsInEvents([providerMessage, 'Ab1!cdefghij', 'admin@example.com']);
	});

	it('emits password_provider_error when updateUserById throws', async () => {
		const thrownMessage = 'ECONNREFUSED bearer=top-secret-token';
		mockAuthUpdateUserById.mockRejectedValueOnce(new Error(thrownMessage));

		const result = (await actions.resetPassword(
			makeEvent({ id: TARGET_USER_ID, password: 'Ab1!cdefghij' })
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Failed to reset password');
		expect(JSON.stringify(result)).not.toContain(thrownMessage);

		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			TARGET_USER_ID,
			{ result: 'password_provider_error', permission_source: 'new' }
		);
		expect(mockLogAppEvent).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			expect.objectContaining({
				eventName: 'user.password_reset',
				outcome: 'failed',
				resourceId: TARGET_USER_ID,
				metadata: { result: 'password_provider_error' }
			})
		);

		assertNoSecretsInEvents([thrownMessage, 'Ab1!cdefghij', 'admin@example.com']);
	});

	it('emits success events with direct permission source and excludes secrets', async () => {
		const password = 'ResetPassword!2026#Secret';
		const result = (await actions.resetPassword(
			makeEvent({ id: TARGET_USER_ID, password })
		)) as any;

		expect(result.form.message).toBe('Password reset successfully');
		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			TARGET_USER_ID,
			{ result: 'success', permission_source: 'new' }
		);

		expect(mockLogAppEvent).toHaveBeenCalledTimes(1);
		expect(mockLogAppEvent).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			{
				eventName: 'user.password_reset',
				featureArea: 'admin.users',
				outcome: 'success',
				actorRoleIds: [1],
				permissionKey: 'user.update',
				permissionSource: 'new',
				resourceType: 'user',
				resourceId: TARGET_USER_ID,
				metadata: { result: 'success' }
			}
		);

		assertNoSecretsInEvents([password, 'admin@example.com', 'test-service-role-key']);
	});

	it('records null target on validation_failed when id is empty string or malformed with invalid password', async () => {
		const emptyResult = (await actions.resetPassword(
			makeEvent({ id: '', password: 'Ab1!cdefghij' })
		)) as any;
		expect(emptyResult.status).toBe(400);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			null,
			{ result: 'validation_failed', permission_source: 'new' }
		);

		mockLogAudit.mockReset();
		mockLogAppEvent.mockReset();

		const malformedAndShort = (await actions.resetPassword(
			makeEvent({ id: 'bad-target-id', password: 'short' })
		)) as any;
		expect(malformedAndShort.status).toBe(400);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			null,
			{ result: 'validation_failed', permission_source: 'new' }
		);
		expect(mockLogAppEvent).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			expect.objectContaining({
				eventName: 'user.password_reset',
				outcome: 'failed',
				resourceId: null,
				metadata: { result: 'validation_failed' }
			})
		);
	});

	it('emits password_provider_error when createClient throws', async () => {
		const setupSecret = 'missing-service-key-secret';
		mockCreateClient.mockImplementationOnce(() => {
			throw new Error(setupSecret);
		});

		const result = (await actions.resetPassword(
			makeEvent({ id: TARGET_USER_ID, password: 'Ab1!cdefghij' })
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Failed to reset password');
		expect(JSON.stringify(result)).not.toContain(setupSecret);
		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			TARGET_USER_ID,
			{ result: 'password_provider_error', permission_source: 'new' }
		);
		assertNoSecretsInEvents([setupSecret, 'Ab1!cdefghij']);
	});

	it('records system permission source when authorized via break-glass', async () => {
		mockRequirePermission.mockResolvedValueOnce({
			allowed: true,
			permissionKey: 'user.update',
			permissionSource: 'system',
			roleIds: [42],
			viaBreakGlass: true
		});

		await actions.resetPassword(
			makeEvent({ id: TARGET_USER_ID, password: 'BreakGlass!2026#Password' })
		);

		expect(mockLogAudit).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			'password_reset',
			'user',
			TARGET_USER_ID,
			{ result: 'success', permission_source: 'system' }
		);
		expect(mockLogAppEvent).toHaveBeenCalledWith(
			{ actorRef: ADMIN_USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
			{
				eventName: 'user.password_reset',
				featureArea: 'admin.users',
				outcome: 'success',
				actorRoleIds: [42],
				permissionKey: 'user.update',
				permissionSource: 'system',
				resourceType: 'user',
				resourceId: TARGET_USER_ID,
				metadata: { result: 'success' }
			}
		);
	});
});
