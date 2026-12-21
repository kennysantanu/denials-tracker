import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW
} from '$lib/authorization/defaultView';

const {
	mockRequireAuthorizationAccess,
	mockGetFacilities,
	mockGetInsurances,
	mockGetSystemPreferences,
	mockGetUserPreferences,
	mockLoadAuthorizationsDefaultViewPreference,
	mockSetUserPreference,
	mockNamedPrefMaybeSingle,
	mockUserPrefUpsert,
	mockUserPrefUpsertSingle,
	mockUserPrefDelete,
	mockUserPrefDeleteEq,
	mockUserPrefDeleteResult,
	mockLogAudit
} = vi.hoisted(() => ({
	mockRequireAuthorizationAccess: vi.fn(),
	mockGetFacilities: vi.fn(),
	mockGetInsurances: vi.fn(),
	mockGetSystemPreferences: vi.fn(),
	mockGetUserPreferences: vi.fn(),
	mockLoadAuthorizationsDefaultViewPreference: vi.fn(),
	mockSetUserPreference: vi.fn(),
	mockNamedPrefMaybeSingle: vi.fn(),
	mockUserPrefUpsert: vi.fn(),
	mockUserPrefUpsertSingle: vi.fn(),
	mockUserPrefDelete: vi.fn(),
	mockUserPrefDeleteEq: vi.fn(),
	mockUserPrefDeleteResult: vi.fn(),
	mockLogAudit: vi.fn()
}));

vi.mock('$lib/server/authorizationAccess', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/authorizationAccess')>(
		'$lib/server/authorizationAccess'
	);
	return {
		...actual,
		requireAuthorizationAccess: (...args: unknown[]) => mockRequireAuthorizationAccess(...args)
	};
});
vi.mock('$lib/server/db/facilities', () => ({
	getFacilities: (...args: unknown[]) => mockGetFacilities(...args)
}));
vi.mock('$lib/server/db/insurances', () => ({
	getInsurances: (...args: unknown[]) => mockGetInsurances(...args)
}));
vi.mock('$lib/server/db/preferences', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/db/preferences')>(
		'$lib/server/db/preferences'
	);
	return {
		...actual,
		getSystemPreferences: (...args: unknown[]) => mockGetSystemPreferences(...args),
		getUserPreferences: (...args: unknown[]) => mockGetUserPreferences(...args),
		loadAuthorizationsDefaultViewPreference: (...args: unknown[]) =>
			mockLoadAuthorizationsDefaultViewPreference(...args),
		setUserPreference: (...args: unknown[]) => mockSetUserPreference(...args)
	};
});
vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));

import { actions, load } from './+page.server';

function makeSupabase(prefLookup?: { data: { id: number; name: string } | null; error: unknown }) {
	const single = vi.fn().mockResolvedValue(prefLookup ?? { data: null, error: null });
	const eq = vi.fn().mockReturnValue({ single, maybeSingle: () => mockNamedPrefMaybeSingle() });
	const select = vi.fn().mockReturnValue({ eq });
	return {
		from: vi.fn((table: string) => {
			if (table === 'preferences') {
				return { select };
			}
			if (table === 'preference_users') {
				return {
					upsert: (row: unknown, options: unknown) => {
						mockUserPrefUpsert(row, options);
						return {
							select: vi.fn().mockReturnValue({
								single: () => mockUserPrefUpsertSingle()
							})
						};
					},
					delete: () => {
						mockUserPrefDelete();
						return {
							eq: (col1: string, val1: unknown) => {
								mockUserPrefDeleteEq(col1, val1);
								return {
									eq: (col2: string, val2: unknown) => {
										mockUserPrefDeleteEq(col2, val2);
										return mockUserPrefDeleteResult();
									}
								};
							}
						};
					}
				};
			}
			throw new Error(`Unexpected table: ${table}`);
		})
	};
}

function makeLoadEvent(effectivePermissions: Record<string, boolean>) {
	return {
		locals: {
			supabase: makeSupabase(),
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' })
		},
		parent: vi.fn().mockResolvedValue({ effectivePermissions })
	} as any;
}

function makePostEvent(
	fields: Record<string, string>,
	prefLookup?: { data: { id: number; name: string } | null; error: unknown }
) {
	const body = new URLSearchParams(fields);
	const supabase = makeSupabase(prefLookup);
	return {
		request: new Request('http://localhost/setting/manage/preferences', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body
		}),
		locals: {
			supabase,
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' }),
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '127.0.0.1'
		},
		url: new URL('http://localhost/setting/manage/preferences')
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	mockRequireAuthorizationAccess.mockResolvedValue({ id: 'user-1' });
	mockGetSystemPreferences.mockResolvedValue({
		data: [
			{ id: 1, name: 'ai_enabled', data_type: 'boolean', value: 'false' },
			{ id: 2, name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME, data_type: 'json', value: null },
			{ id: 3, name: 'theme_density', data_type: 'string', value: 'comfortable' }
		],
		error: null
	});
	mockGetUserPreferences.mockResolvedValue({
		data: [
			{
				preference_id: 2,
				user_id: 'user-1',
				user_value: '{"version":1}',
				preferences: { name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME, data_type: 'json' }
			},
			{
				preference_id: 3,
				user_id: 'user-1',
				user_value: 'compact',
				preferences: { name: 'theme_density', data_type: 'string' }
			}
		],
		error: null
	});
	mockNamedPrefMaybeSingle.mockResolvedValue({
		data: {
			id: 2,
			name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			data_type: 'json',
			value: null
		},
		error: null
	});
	mockLoadAuthorizationsDefaultViewPreference.mockResolvedValue({
		available: true,
		preferenceId: 2,
		effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
		effectiveSource: 'builtin',
		hasPersonalOverride: false,
		personalView: null,
		personalInvalid: false,
		systemView: null,
		systemInvalid: false
	});
	mockGetFacilities.mockResolvedValue({
		data: [{ id: 1, name: 'North Dialysis' }],
		error: null
	});
	mockGetInsurances.mockResolvedValue({
		data: [{ id: 10, name: 'Blue Cross' }],
		error: null
	});
	mockSetUserPreference.mockResolvedValue({ data: { preference_id: 2 }, error: null });
	mockUserPrefUpsertSingle.mockResolvedValue({ data: { preference_id: 2 }, error: null });
	mockUserPrefDeleteResult.mockResolvedValue({ error: null });
});

describe('/setting/manage/preferences load', () => {
	it('hides structured preference and skips tracker lookups when caller lacks tracker read access', async () => {
		const data = (await load(
			makeLoadEvent({ 'authorization.read': true, 'patient.read': true })
		)) as any;

		expect(data.authorizationDefaultView).toBeNull();
		expect(data.systemPreferences.map((p: { name: string }) => p.name)).toEqual(['theme_density']);
		expect(data.userPreferences.map((p: { preference_id: number }) => p.preference_id)).toEqual([
			3
		]);
		expect(mockLoadAuthorizationsDefaultViewPreference).not.toHaveBeenCalled();
		expect(mockGetFacilities).not.toHaveBeenCalled();
		expect(mockGetInsurances).not.toHaveBeenCalled();
	});

	it('loads structured default view, facilities, and insurances for permitted users while excluding it from generic lists', async () => {
		const data = (await load(
			makeLoadEvent({
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true
			})
		)) as any;

		expect(data.systemPreferences.map((p: { name: string }) => p.name)).toEqual(['theme_density']);
		expect(data.userPreferences.map((p: { preference_id: number }) => p.preference_id)).toEqual([
			3
		]);
		expect(data.authorizationDefaultView).toMatchObject({
			available: true,
			effectiveSource: 'builtin',
			hasPersonalOverride: false,
			facilities: [{ id: 1, name: 'North Dialysis' }],
			insurances: [{ id: 10, name: 'Blue Cross' }]
		});
		expect(mockLoadAuthorizationsDefaultViewPreference).toHaveBeenCalledTimes(1);
		expect(mockGetFacilities).toHaveBeenCalledTimes(1);
		expect(mockGetInsurances).toHaveBeenCalledTimes(1);
	});
});

describe('/setting/manage/preferences actions', () => {
	it('rejects structured preferences in the generic setPreference action', async () => {
		const result = (await actions.setPreference(
			makePostEvent(
				{ preference_id: '2', value: '{}' },
				{ data: { id: 2, name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME }, error: null }
			)
		)) as any;

		expect(result.status).toBe(400);
		expect(mockSetUserPreference).not.toHaveBeenCalled();
		expect(mockLogAudit).not.toHaveBeenCalled();
	});

	it('saveAuthorizationsDefaultView enforces tracker read access, validates input, saves canonical JSON, and audits without payload', async () => {
		mockRequireAuthorizationAccess.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(
			actions.saveAuthorizationsDefaultView(makePostEvent({ closed: 'all', pageSize: '25' }))
		).rejects.toMatchObject({ status: 403 });
		expect(mockUserPrefUpsert).not.toHaveBeenCalled();

		const invalidCustom = (await actions.saveAuthorizationsDefaultView(
			makePostEvent({
				closed: 'all',
				renewalWindowKind: 'custom',
				renewFrom: '2026-12-31',
				renewTo: '2026-12-01',
				pageSize: '25'
			})
		)) as any;
		expect(invalidCustom.status).toBe(400);
		expect(mockUserPrefUpsert).not.toHaveBeenCalled();

		const validResult = await actions.saveAuthorizationsDefaultView(
			makePostEvent({
				facilityId: '1',
				insuranceId: '10',
				closed: 'closed',
				status: 'active',
				progress: 'requested',
				renewalWindowKind: 'overdue',
				sortKey: 'qty',
				sortDir: 'desc',
				pageSize: '50'
			})
		);
		expect(validResult).toEqual({ success: true });
		expect(mockUserPrefUpsert).toHaveBeenCalledTimes(1);
		const [row, options] = mockUserPrefUpsert.mock.calls[0];
		expect(row.preference_id).toBe(2);
		expect(row.user_id).toBe('user-1');
		expect(options).toEqual({ onConflict: 'preference_id,user_id' });
		expect(JSON.parse(row.user_value)).toEqual({
			version: 1,
			facilityId: 1,
			insuranceId: 10,
			closed: 'open',
			status: 'active',
			progress: 'requested',
			renewalWindow: { kind: 'overdue' },
			sort: { key: 'qty', dir: 'desc' },
			pageSize: 50
		});
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'user-1' }),
			'update',
			'preference',
			'2',
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'save_default_view'
			}
		);
	});

	it('removeAuthorizationsDefaultView enforces access, checks store availability, deletes caller-scoped row, and audits without payload', async () => {
		mockRequireAuthorizationAccess.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(actions.removeAuthorizationsDefaultView(makePostEvent({}))).rejects.toMatchObject({
			status: 403
		});
		expect(mockUserPrefDelete).not.toHaveBeenCalled();

		mockNamedPrefMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
		const unavailable = (await actions.removeAuthorizationsDefaultView(makePostEvent({}))) as any;
		expect(unavailable.status).toBe(503);
		expect(mockUserPrefDelete).not.toHaveBeenCalled();

		const event = makePostEvent({});
		const result = await actions.removeAuthorizationsDefaultView(event);
		expect(result).toEqual({ success: true });
		expect(event.locals.supabase.from).toHaveBeenCalledWith('preference_users');
		expect(mockUserPrefDelete).toHaveBeenCalledTimes(1);
		expect(mockUserPrefDeleteEq).toHaveBeenNthCalledWith(1, 'preference_id', 2);
		expect(mockUserPrefDeleteEq).toHaveBeenNthCalledWith(2, 'user_id', 'user-1');
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'user-1' }),
			'delete',
			'preference',
			'2',
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'remove_default_view'
			}
		);
	});
});
