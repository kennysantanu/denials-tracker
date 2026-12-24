import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_EMAIL = 'self-user@example.com';
const REQUEST_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VALID_CURRENT = 'CurrentPass!2026#Secret';
const VALID_NEW = 'NewPassword!2026#Secret';

const { mockLogAudit, mockLogAppEvent } = vi.hoisted(() => ({
	mockLogAudit: vi.fn(),
	mockLogAppEvent: vi.fn()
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
	return new Request('http://localhost/setting/manage/account', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body
	});
}

function makeSupabaseMock(overrides?: {
	signInWithPassword?: ReturnType<typeof vi.fn>;
	updateUser?: ReturnType<typeof vi.fn>;
	timestampSelect?: ReturnType<typeof vi.fn>;
}) {
	const signInWithPassword =
		overrides?.signInWithPassword ?? vi.fn().mockResolvedValue({ data: {}, error: null });
	const updateUser = overrides?.updateUser ?? vi.fn().mockResolvedValue({ data: {}, error: null });
	const select =
		overrides?.timestampSelect ??
		vi.fn().mockResolvedValue({ data: [{ id: USER_ID }], error: null });
	const eq = vi.fn().mockReturnValue({ select });
	const update = vi.fn().mockReturnValue({ eq });
	const from = vi.fn().mockReturnValue({ update });

	return {
		supabase: {
			auth: { signInWithPassword, updateUser },
			from
		},
		signInWithPassword,
		updateUser,
		from,
		update,
		eq,
		select
	};
}

function makeEvent(
	fields: Record<string, string>,
	options?: {
		user?: { id: string; email?: string | null } | null;
		supabase?: ReturnType<typeof makeSupabaseMock>['supabase'];
	}
) {
	const mock = options?.supabase ? null : makeSupabaseMock();
	const user = options && 'user' in options ? options.user : { id: USER_ID, email: USER_EMAIL };
	return {
		request: makeFormRequest(fields),
		locals: {
			getUser: vi.fn().mockResolvedValue(user),
			supabase: options?.supabase ?? mock!.supabase,
			requestId: REQUEST_ID,
			clientIp: '127.0.0.1'
		},
		url: new URL('http://localhost/setting/manage/account')
	} as any;
}

function assertCorrelatedEvents(expectedResult: string, expectedOutcome: 'success' | 'failed') {
	expect(mockLogAudit).toHaveBeenCalledTimes(1);
	expect(mockLogAudit).toHaveBeenCalledWith(
		{ actorRef: USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
		'password_change',
		'user',
		USER_ID,
		{ result: expectedResult, permission_source: 'none' }
	);

	expect(mockLogAppEvent).toHaveBeenCalledTimes(1);
	expect(mockLogAppEvent).toHaveBeenCalledWith(
		{ actorRef: USER_ID, requestId: REQUEST_ID, ipAddress: '127.0.0.1' },
		{
			eventName: 'user.password_change',
			featureArea: 'account',
			outcome: expectedOutcome,
			permissionKey: null,
			permissionSource: 'none',
			resourceType: 'user',
			resourceId: USER_ID,
			metadata: { result: expectedResult }
		}
	);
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
	mockLogAudit.mockReset();
	mockLogAppEvent.mockReset();
});

describe('/setting/manage/account changePassword outcome events', () => {
	it('redirects unauthenticated users without emitting events', async () => {
		await expect(
			actions.changePassword(
				makeEvent(
					{
						currentPassword: VALID_CURRENT,
						newPassword: VALID_NEW,
						confirmPassword: VALID_NEW
					},
					{ user: null }
				)
			)
		).rejects.toMatchObject({ status: 303, location: '/signin' });

		expect(mockLogAudit).not.toHaveBeenCalled();
		expect(mockLogAppEvent).not.toHaveBeenCalled();
	});

	it('emits validation_failed for invalid password submission without calling auth', async () => {
		const mock = makeSupabaseMock();
		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: 'DifferentConfirm!2026#'
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(400);
		expect(result.data.form.errors.confirmPassword).toContain('Passwords do not match');
		expect(mock.signInWithPassword).not.toHaveBeenCalled();
		expect(mock.updateUser).not.toHaveBeenCalled();
		expect(mock.from).not.toHaveBeenCalled();

		assertCorrelatedEvents('validation_failed', 'failed');
		assertNoSecretsInEvents([VALID_CURRENT, VALID_NEW, 'DifferentConfirm!2026#', USER_EMAIL]);
	});

	it('classifies returned AuthApiError with code invalid_credentials as current_password_rejected', async () => {
		const mock = makeSupabaseMock({
			signInWithPassword: vi.fn().mockResolvedValue({
				data: { user: null, session: null },
				error: new AuthApiError('Invalid login credentials', 400, 'invalid_credentials')
			})
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(400);
		expect(result.data.error).toBe('Current password is incorrect');
		expect(mock.updateUser).not.toHaveBeenCalled();

		assertCorrelatedEvents('current_password_rejected', 'failed');
		assertNoSecretsInEvents([VALID_CURRENT, VALID_NEW, USER_EMAIL, 'Invalid login credentials']);
	});

	it('classifies thrown AuthApiError with code invalid_credentials as current_password_rejected', async () => {
		const mock = makeSupabaseMock({
			signInWithPassword: vi
				.fn()
				.mockRejectedValue(
					new AuthApiError('Invalid login credentials', 400, 'invalid_credentials')
				)
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(400);
		expect(result.data.error).toBe('Current password is incorrect');
		expect(mock.updateUser).not.toHaveBeenCalled();

		assertCorrelatedEvents('current_password_rejected', 'failed');
		assertNoSecretsInEvents([VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});

	it('classifies generic HTTP 400 without invalid_credentials code as verification_provider_error', async () => {
		const providerMessage = 'generic 400 provider diagnostic secret-token-xyz';
		const mock = makeSupabaseMock({
			signInWithPassword: vi.fn().mockResolvedValue({
				data: { user: null, session: null },
				error: new AuthApiError(providerMessage, 400, undefined)
			})
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Unable to verify current password. Please try again.');
		expect(JSON.stringify(result)).not.toContain(providerMessage);
		expect(mock.updateUser).not.toHaveBeenCalled();

		assertCorrelatedEvents('verification_provider_error', 'failed');
		assertNoSecretsInEvents([providerMessage, VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});

	it('classifies other returned auth errors as verification_provider_error', async () => {
		const providerMessage = 'upstream rate limit exceeded token-abc';
		const mock = makeSupabaseMock({
			signInWithPassword: vi.fn().mockResolvedValue({
				data: { user: null, session: null },
				error: new AuthApiError(providerMessage, 429, 'over_request_rate_limit')
			})
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Unable to verify current password. Please try again.');
		expect(JSON.stringify(result)).not.toContain(providerMessage);
		expect(mock.updateUser).not.toHaveBeenCalled();

		assertCorrelatedEvents('verification_provider_error', 'failed');
		assertNoSecretsInEvents([providerMessage, VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});

	it('classifies thrown verification errors as verification_provider_error', async () => {
		const thrownMessage = 'upstream gateway 503 internal-secret-999';
		const mock = makeSupabaseMock({
			signInWithPassword: vi.fn().mockRejectedValue(new AuthRetryableFetchError(thrownMessage, 503))
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Unable to verify current password. Please try again.');
		expect(JSON.stringify(result)).not.toContain(thrownMessage);
		expect(mock.updateUser).not.toHaveBeenCalled();

		assertCorrelatedEvents('verification_provider_error', 'failed');
		assertNoSecretsInEvents([thrownMessage, VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});

	it('classifies plain non-AuthApiError HTTP 400 and missing user email as verification_provider_error', async () => {
		const plainMessage = 'plain-400-upstream-diagnostic';
		const mock = makeSupabaseMock({
			signInWithPassword: vi.fn().mockResolvedValue({
				data: { user: null, session: null },
				error: { status: 400, message: plainMessage }
			})
		});

		const plainResult = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(plainResult.status).toBe(500);
		expect(plainResult.data.error).toBe('Unable to verify current password. Please try again.');
		expect(JSON.stringify(plainResult)).not.toContain(plainMessage);
		assertCorrelatedEvents('verification_provider_error', 'failed');
		assertNoSecretsInEvents([plainMessage, VALID_CURRENT, VALID_NEW, USER_EMAIL]);

		mockLogAudit.mockReset();
		mockLogAppEvent.mockReset();

		const noEmailMock = makeSupabaseMock();
		const noEmailResult = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ user: { id: USER_ID, email: null }, supabase: noEmailMock.supabase }
			)
		)) as any;

		expect(noEmailResult.status).toBe(500);
		expect(noEmailResult.data.error).toBe('Unable to verify current password. Please try again.');
		expect(noEmailMock.signInWithPassword).not.toHaveBeenCalled();
		assertCorrelatedEvents('verification_provider_error', 'failed');
	});

	it('classifies returned updateUser errors as password_provider_error', async () => {
		const providerMessage = 'GoTrue password update failure secret-trace';
		const mock = makeSupabaseMock({
			updateUser: vi.fn().mockResolvedValue({
				data: { user: null },
				error: new AuthApiError(providerMessage, 500, 'unexpected_failure')
			})
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Failed to update password');
		expect(JSON.stringify(result)).not.toContain(providerMessage);
		expect(mock.from).not.toHaveBeenCalled();

		assertCorrelatedEvents('password_provider_error', 'failed');
		assertNoSecretsInEvents([providerMessage, VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});

	it('classifies thrown updateUser errors as password_provider_error', async () => {
		const thrownMessage = 'socket hang up secret-bearer-token';
		const mock = makeSupabaseMock({
			updateUser: vi.fn().mockRejectedValue(new Error(thrownMessage))
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Failed to update password');
		expect(JSON.stringify(result)).not.toContain(thrownMessage);
		expect(mock.from).not.toHaveBeenCalled();

		assertCorrelatedEvents('password_provider_error', 'failed');
		assertNoSecretsInEvents([thrownMessage, VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});

	it('emits partial_completion when password_changed_at update returns a database error', async () => {
		const mock = makeSupabaseMock({
			timestampSelect: vi.fn().mockResolvedValue({
				data: null,
				error: { message: 'permission denied for table users', code: '42501' }
			})
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe(
			'Your password was changed, but your account status could not be updated.'
		);

		assertCorrelatedEvents('partial_completion', 'failed');
		assertNoSecretsInEvents([
			'permission denied for table users',
			VALID_CURRENT,
			VALID_NEW,
			USER_EMAIL
		]);
	});

	it('emits partial_completion when password_changed_at update throws', async () => {
		const mock = makeSupabaseMock({
			timestampSelect: vi.fn().mockRejectedValue(new Error('db connection reset'))
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe(
			'Your password was changed, but your account status could not be updated.'
		);

		assertCorrelatedEvents('partial_completion', 'failed');
		assertNoSecretsInEvents(['db connection reset', VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});

	it('emits partial_completion when password_changed_at update affects zero rows', async () => {
		const mock = makeSupabaseMock({
			timestampSelect: vi.fn().mockResolvedValue({ data: [], error: null })
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe(
			'Your password was changed, but your account status could not be updated.'
		);

		assertCorrelatedEvents('partial_completion', 'failed');
		assertNoSecretsInEvents([VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});

	it('emits partial_completion when password_changed_at update affects more than one row', async () => {
		const mock = makeSupabaseMock({
			timestampSelect: vi.fn().mockResolvedValue({
				data: [{ id: USER_ID }, { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }],
				error: null
			})
		});

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe(
			'Your password was changed, but your account status could not be updated.'
		);

		assertCorrelatedEvents('partial_completion', 'failed');
	});

	it('emits correlated success events when password and timestamp update succeed on one row', async () => {
		const mock = makeSupabaseMock();

		const result = (await actions.changePassword(
			makeEvent(
				{
					currentPassword: VALID_CURRENT,
					newPassword: VALID_NEW,
					confirmPassword: VALID_NEW
				},
				{ supabase: mock.supabase }
			)
		)) as any;

		expect(result.form.message).toBe('Password updated successfully');
		expect(mock.from).toHaveBeenCalledWith('users');
		expect(mock.eq).toHaveBeenCalledWith('id', USER_ID);
		expect(mock.select).toHaveBeenCalledWith('id');

		assertCorrelatedEvents('success', 'success');
		assertNoSecretsInEvents([VALID_CURRENT, VALID_NEW, USER_EMAIL]);
	});
});
