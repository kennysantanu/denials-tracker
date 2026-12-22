import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./appEvents', () => ({ logAppEvent: vi.fn() }));

import {
	getRequiredAuthorizationPermissions,
	hasTrackerReadAccess,
	requireAuthorizationAccess,
	requireInlinePatientCreateAccess
} from './authorizationAccess';

const USER_ID = '00000000-0000-4000-8000-000000000001';

function createEventFake(grantedKeys: string[], signedIn = true) {
	const supabase = {
		from: vi.fn((table: string) => {
			if (table === 'user_role_assignments') {
				const rows =
					grantedKeys.length > 0 ? [{ user_id: USER_ID, role_id: 1, revoked_at: null }] : [];
				const builder: any = {
					select: vi.fn(() => builder),
					eq: vi.fn(() => builder),
					is: vi.fn(() => builder),
					then: (resolve: (v: unknown) => unknown) =>
						Promise.resolve({ data: rows, error: null }).then(resolve)
				};
				return builder;
			}
			if (table === 'role_permissions') {
				let filterKeys: string[] | null = null;
				const builder: any = {
					select: vi.fn(() => builder),
					in: vi.fn((col: string, vals: string[]) => {
						if (col === 'permission_key') filterKeys = vals;
						return builder;
					}),
					then: (resolve: (v: unknown) => unknown) => {
						const data = grantedKeys
							.filter((k) => !filterKeys || filterKeys.includes(k))
							.map((permission_key) => ({ role_id: 1, permission_key }));
						return Promise.resolve({ data, error: null }).then(resolve);
					}
				};
				return builder;
			}
			throw new Error(`Unexpected table ${table}`);
		})
	};

	return {
		locals: {
			supabase,
			getUser: vi.fn(async () => (signedIn ? { id: USER_ID, email: 'staff@example.com' } : null)),
			session: null,
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '203.0.113.10'
		}
	} as any;
}

describe('authorizationAccess', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('maps every operation to the expected permission matrix', () => {
		expect(getRequiredAuthorizationPermissions('read')).toEqual([
			'authorization.read',
			'patient.read',
			'insurance.read'
		]);
		expect(getRequiredAuthorizationPermissions('create')).toEqual([
			'authorization.read',
			'patient.read',
			'insurance.read',
			'authorization.create'
		]);
		expect(getRequiredAuthorizationPermissions('receive')).toEqual([
			'authorization.read',
			'patient.read',
			'insurance.read',
			'authorization.update',
			'authorization.create'
		]);
		expect(getRequiredAuthorizationPermissions('resetToRequested')).toEqual([
			'authorization.read',
			'patient.read',
			'insurance.read',
			'authorization.update'
		]);
	});

	it('redirects unauthenticated callers to /signin', async () => {
		const event = createEventFake([], false);
		await expect(requireAuthorizationAccess(event, 'read')).rejects.toMatchObject({
			status: 303,
			location: '/signin'
		});
	});

	it('denies tracker read when any of authorization.read, patient.read, or insurance.read is missing', async () => {
		const missingPatient = createEventFake(['authorization.read', 'insurance.read']);
		await expect(requireAuthorizationAccess(missingPatient, 'read')).rejects.toMatchObject({
			status: 403
		});

		const missingInsurance = createEventFake(['authorization.read', 'patient.read']);
		await expect(requireAuthorizationAccess(missingInsurance, 'read')).rejects.toMatchObject({
			status: 403
		});

		const missingAuth = createEventFake(['patient.read', 'insurance.read']);
		await expect(requireAuthorizationAccess(missingAuth, 'read')).rejects.toMatchObject({
			status: 403
		});
	});

	it('allows read with all three tracker read permissions and enforces extra grants for mutations', async () => {
		const reader = createEventFake(['authorization.read', 'patient.read', 'insurance.read']);
		const user = await requireAuthorizationAccess(reader, 'read');
		expect(user.id).toBe(USER_ID);

		await expect(requireAuthorizationAccess(reader, 'create')).rejects.toMatchObject({
			status: 403
		});

		await expect(requireAuthorizationAccess(reader, 'resetToRequested', 99)).rejects.toMatchObject({
			status: 403
		});

		const coordinator = createEventFake([
			'authorization.read',
			'patient.read',
			'insurance.read',
			'authorization.create',
			'authorization.update'
		]);
		await expect(requireAuthorizationAccess(coordinator, 'receive', 99)).resolves.toMatchObject({
			id: USER_ID
		});
		await expect(
			requireAuthorizationAccess(coordinator, 'resetToRequested', 99)
		).resolves.toMatchObject({
			id: USER_ID
		});
	});

	it('honors break_glass.admin for all operations and hasTrackerReadAccess', async () => {
		const breakGlass = createEventFake(['break_glass.admin']);
		await expect(
			requireAuthorizationAccess(breakGlass, 'resetToRequested', 5)
		).resolves.toMatchObject({
			id: USER_ID
		});

		expect(hasTrackerReadAccess({ 'break_glass.admin': true })).toBe(true);
		expect(
			hasTrackerReadAccess({
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true
			})
		).toBe(true);
		expect(
			hasTrackerReadAccess({
				'authorization.read': true,
				'patient.read': true
			})
		).toBe(false);
		expect(hasTrackerReadAccess(null)).toBe(false);
	});

	it('enforces patient.create separately for inline patient creation', async () => {
		const withoutCreate = createEventFake(['authorization.read', 'patient.read', 'insurance.read']);
		await expect(requireInlinePatientCreateAccess(withoutCreate)).rejects.toMatchObject({
			status: 403
		});

		const withCreate = createEventFake(['patient.create']);
		await expect(requireInlinePatientCreateAccess(withCreate)).resolves.toBeUndefined();
	});
});
