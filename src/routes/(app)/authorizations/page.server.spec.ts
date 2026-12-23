import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	type AuthorizationsDefaultView
} from '$lib/authorization/defaultView';

const {
	mockRequireAuthorizationAccess,
	mockListAuthorizations,
	mockGetFacilities,
	mockGetInsurances,
	mockLogAuthorizationReadAudit,
	mockLogAudit,
	mockLoadAuthorizationsDefaultViewPreference,
	mockNamedPrefMaybeSingle,
	mockUserPrefUpsert,
	mockUserPrefUpsertSingle,
	mockUserPrefDelete,
	mockUserPrefDeleteEq,
	mockUserPrefDeleteResult
} = vi.hoisted(() => ({
	mockRequireAuthorizationAccess: vi.fn(),
	mockListAuthorizations: vi.fn(),
	mockGetFacilities: vi.fn(),
	mockGetInsurances: vi.fn(),
	mockLogAuthorizationReadAudit: vi.fn(),
	mockLogAudit: vi.fn(),
	mockLoadAuthorizationsDefaultViewPreference: vi.fn(),
	mockNamedPrefMaybeSingle: vi.fn(),
	mockUserPrefUpsert: vi.fn(),
	mockUserPrefUpsertSingle: vi.fn(),
	mockUserPrefDelete: vi.fn(),
	mockUserPrefDeleteEq: vi.fn(),
	mockUserPrefDeleteResult: vi.fn()
}));

vi.mock('$lib/server/authorizationAccess', () => ({
	requireAuthorizationAccess: (...args: unknown[]) => mockRequireAuthorizationAccess(...args)
}));
vi.mock('$lib/server/authorizationAudit', () => ({
	logAuthorizationReadAudit: (...args: unknown[]) => mockLogAuthorizationReadAudit(...args)
}));
vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));
vi.mock('$lib/server/clinicDate', () => ({
	clinicToday: () => '2026-12-16'
}));
vi.mock('$lib/server/db/authorizations', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/db/authorizations')>(
		'$lib/server/db/authorizations'
	);
	return {
		...actual,
		listAuthorizations: (...args: unknown[]) => mockListAuthorizations(...args)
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
		loadAuthorizationsDefaultViewPreference: (...args: unknown[]) =>
			mockLoadAuthorizationsDefaultViewPreference(...args)
	};
});

import { actions, load } from './+page.server';

function makeActionSupabase() {
	return {
		marker: 'sb',
		from: vi.fn((table: string) => {
			if (table === 'preferences') {
				return {
					select: vi.fn().mockReturnValue({
						eq: vi.fn().mockReturnValue({
							maybeSingle: () => mockNamedPrefMaybeSingle()
						})
					})
				};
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

function makeEvent(query = '', method: 'GET' | 'POST' = 'GET') {
	const url = new URL(`http://localhost/authorizations${query ? `?${query}` : ''}`);
	return {
		url,
		request: new Request(url, { method, headers: { 'user-agent': 'TrackerTest/1.0' } }),
		locals: {
			supabase: method === 'POST' ? makeActionSupabase() : { marker: 'sb' },
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' }),
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '127.0.0.1'
		}
	} as any;
}

const DEFAULT_LOADED_PREF = {
	available: true,
	preferenceId: 12,
	effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	effectiveSource: 'builtin' as const,
	hasPersonalOverride: false,
	personalView: null,
	personalInvalid: false,
	systemView: null,
	systemInvalid: false
};

beforeEach(() => {
	vi.clearAllMocks();
	mockRequireAuthorizationAccess.mockResolvedValue({ id: 'user-1' });
	mockGetFacilities.mockResolvedValue({ data: [], error: null });
	mockGetInsurances.mockResolvedValue({ data: [], error: null });
	mockLogAuthorizationReadAudit.mockResolvedValue(undefined);
	mockLoadAuthorizationsDefaultViewPreference.mockResolvedValue(DEFAULT_LOADED_PREF);
	mockNamedPrefMaybeSingle.mockResolvedValue({
		data: {
			id: 12,
			name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			data_type: 'json',
			value: null
		},
		error: null
	});
	mockUserPrefUpsertSingle.mockResolvedValue({ data: { preference_id: 12 }, error: null });
	mockUserPrefDeleteResult.mockResolvedValue({ error: null });
});

describe('/authorizations load', () => {
	it('enforces tracker read access and returns 403 when missing permission', async () => {
		mockRequireAuthorizationAccess.mockImplementation(async () => {
			error(403, 'Forbidden');
		});

		await expect(load(makeEvent())).rejects.toMatchObject({ status: 403 });
		expect(mockListAuthorizations).not.toHaveBeenCalled();
		expect(mockLoadAuthorizationsDefaultViewPreference).not.toHaveBeenCalled();
	});

	it('returns 400 for invalid filter query parameters', async () => {
		await expect(load(makeEvent('renewFrom=2026-12-31&renewTo=2026-12-01'))).rejects.toMatchObject({
			status: 400
		});
		await expect(load(makeEvent('pageSize=150'))).rejects.toMatchObject({ status: 400 });
		await expect(load(makeEvent('sort=actions'))).rejects.toMatchObject({ status: 400 });
		await expect(load(makeEvent('sort=patient&dir=up'))).rejects.toMatchObject({ status: 400 });
		expect(mockListAuthorizations).not.toHaveBeenCalled();
	});

	it.each(['pending_approval', 'renewal_due', 'expiring_soon'])(
		'returns 400 for the removed status filter %s',
		async (status) => {
			await expect(load(makeEvent(`status=${status}`))).rejects.toMatchObject({ status: 400 });
			expect(mockListAuthorizations).not.toHaveBeenCalled();
		}
	);

	it('applies saved landing view only on bare URLs and ignores it for explicit URLs', async () => {
		const personalView: AuthorizationsDefaultView = {
			version: 1,
			facilityId: 5,
			insuranceId: null,
			closed: 'open',
			status: 'active',
			progress: null,
			renewalWindow: { kind: 'this_month' },
			sort: { key: 'qty', dir: 'desc' },
			pageSize: 50
		};
		mockLoadAuthorizationsDefaultViewPreference.mockResolvedValue({
			...DEFAULT_LOADED_PREF,
			effectiveView: personalView,
			effectiveSource: 'personal',
			hasPersonalOverride: true,
			personalView
		});
		mockListAuthorizations.mockResolvedValue({ data: { rows: [], total: 0 }, error: null });

		const bareData = (await load(makeEvent())) as any;
		expect(mockListAuthorizations).toHaveBeenCalledWith(
			{ marker: 'sb' },
			expect.objectContaining({
				facilityId: 5,
				closed: 'open',
				status: 'active',
				renewFrom: '2026-12-01',
				renewBefore: '2027-01-01',
				sort: 'qty',
				dir: 'desc',
				page: 1,
				pageSize: 50
			}),
			'2026-12-16'
		);
		expect(bareData.defaultView).toMatchObject({
			available: true,
			effectiveSource: 'personal',
			hasPersonalOverride: true
		});

		mockListAuthorizations.mockClear();
		await load(makeEvent('closed=all'));
		expect(mockListAuthorizations).toHaveBeenCalledWith(
			{ marker: 'sb' },
			expect.objectContaining({
				facilityId: null,
				closed: 'all',
				status: null,
				renewFrom: null,
				renewBefore: null,
				sort: null,
				page: 1,
				pageSize: 25
			}),
			'2026-12-16'
		);
	});

	it('falls back to built-in view and keeps explicit URLs usable when preference store is unavailable', async () => {
		mockLoadAuthorizationsDefaultViewPreference.mockResolvedValue({
			...DEFAULT_LOADED_PREF,
			available: false,
			preferenceId: null
		});
		mockListAuthorizations.mockResolvedValue({ data: { rows: [], total: 0 }, error: null });

		const data = (await load(makeEvent('facilityId=3'))) as any;
		expect(data.defaultView.available).toBe(false);
		expect(mockListAuthorizations).toHaveBeenCalledWith(
			{ marker: 'sb' },
			expect.objectContaining({ facilityId: 3, closed: 'all' }),
			'2026-12-16'
		);
	});

	it('forwards converted inclusive/exclusive bounds and audits read without query PHI', async () => {
		mockListAuthorizations.mockResolvedValue({
			data: {
				rows: [{ id: 1, patient_first_name: 'Jane', patient_last_name: 'Doe' }],
				total: 26
			},
			error: null
		});

		const event = makeEvent('search=Doe&renewFrom=2026-12-01&renewTo=2026-12-31&page=2');
		const data = (await load(event)) as any;

		expect(mockListAuthorizations).toHaveBeenCalledWith(
			{ marker: 'sb' },
			expect.objectContaining({
				search: 'Doe',
				closed: 'all',
				renewFrom: '2026-12-01',
				renewBefore: '2027-01-01',
				page: 2,
				pageSize: 25
			}),
			'2026-12-16'
		);
		expect(data.hasAnyAuthorizations).toBe(true);
		expect(mockLogAuthorizationReadAudit).toHaveBeenCalledWith(event, 'user-1', {
			endpoint: '/authorizations',
			resultCount: 1
		});
	});

	it('redirects out-of-range pages to the last valid page with an explicit URL', async () => {
		mockListAuthorizations.mockResolvedValueOnce({
			data: { rows: [], total: 25 },
			error: null
		});

		await expect(
			load(makeEvent('search=Doe&patientId=7&facilityId=4&page=2&pageSize=25'))
		).rejects.toMatchObject({
			status: 303,
			location: '/authorizations?search=Doe&patientId=7&facilityId=4'
		});
		expect(mockLogAuthorizationReadAudit).not.toHaveBeenCalled();

		mockListAuthorizations.mockResolvedValueOnce({
			data: { rows: [], total: 25 },
			error: null
		});

		await expect(load(makeEvent('page=2'))).rejects.toMatchObject({
			status: 303,
			location: '/authorizations?closed=all'
		});
	});

	it('returns a sanitized 500 error when the list query fails', async () => {
		mockListAuthorizations.mockResolvedValue({
			data: null,
			error: {
				code: 'XX000',
				message: 'raw SQL failure leaking secret patient Doe',
				details: 'internal stack',
				hint: null
			}
		});

		await expect(load(makeEvent())).rejects.toMatchObject({
			status: 500,
			body: {
				message: 'Unable to load authorizations. Please refresh and try again.'
			}
		});
		expect(mockLogAuthorizationReadAudit).not.toHaveBeenCalled();
	});

	it('distinguishes empty database from filtered no-match states', async () => {
		mockListAuthorizations
			.mockResolvedValueOnce({ data: { rows: [], total: 0 }, error: null })
			.mockResolvedValueOnce({ data: { rows: [{ id: 9 }], total: 1 }, error: null });

		const data = (await load(makeEvent('search=NoMatch'))) as any;
		expect(data.total).toBe(0);
		expect(data.hasAnyAuthorizations).toBe(true);
	});
});

describe('/authorizations default view actions', () => {
	it('saveDefault enforces tracker read access and returns 503 when preference store is unavailable', async () => {
		mockRequireAuthorizationAccess.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(actions.saveDefault(makeEvent('/saveDefault', 'POST'))).rejects.toMatchObject({
			status: 403
		});
		expect(mockUserPrefUpsert).not.toHaveBeenCalled();

		mockLoadAuthorizationsDefaultViewPreference.mockResolvedValueOnce({
			...DEFAULT_LOADED_PREF,
			available: false,
			preferenceId: null
		});
		const unavailable = (await actions.saveDefault(
			makeEvent('/saveDefault&facilityId=4', 'POST')
		)) as any;
		expect(unavailable.status).toBe(503);
		expect(mockUserPrefUpsert).not.toHaveBeenCalled();
	});

	it('saveDefault saves projected view without search, patient, or page, audits without payload, and redirects to explicit URL', async () => {
		await expect(
			actions.saveDefault(
				makeEvent(
					'/saveDefault&search=SecretPatient&patientId=9&facilityId=4&closed=open&window=this_month&sort=qty&dir=desc&page=3&pageSize=50',
					'POST'
				)
			)
		).rejects.toMatchObject({
			status: 303,
			location:
				'/authorizations?search=SecretPatient&patientId=9&facilityId=4&closed=open&window=this_month&sort=qty&dir=desc&pageSize=50&page=3'
		});

		expect(mockUserPrefUpsert).toHaveBeenCalledTimes(1);
		const [row, options] = mockUserPrefUpsert.mock.calls[0];
		expect(row.preference_id).toBe(12);
		expect(row.user_id).toBe('user-1');
		expect(options).toEqual({ onConflict: 'preference_id,user_id' });
		const saved = JSON.parse(row.user_value);
		expect(saved).toEqual({
			version: 1,
			facilityId: 4,
			insuranceId: null,
			closed: 'open',
			status: null,
			progress: null,
			renewalWindow: { kind: 'this_month' },
			sort: { key: 'qty', dir: 'desc' },
			pageSize: 50
		});
		expect(saved).not.toHaveProperty('search');
		expect(saved).not.toHaveProperty('patientId');
		expect(saved).not.toHaveProperty('page');

		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'user-1' }),
			'update',
			'preference',
			'12',
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'save_default_view'
			}
		);
	});

	it('removeDefault enforces access, checks store availability, deletes caller-scoped row, audits, and redirects to bare /authorizations', async () => {
		mockRequireAuthorizationAccess.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(actions.removeDefault(makeEvent('/removeDefault', 'POST'))).rejects.toMatchObject({
			status: 403
		});
		expect(mockUserPrefDelete).not.toHaveBeenCalled();

		mockNamedPrefMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
		const missing = (await actions.removeDefault(makeEvent('/removeDefault', 'POST'))) as any;
		expect(missing.status).toBe(503);
		expect(mockUserPrefDelete).not.toHaveBeenCalled();

		const event = makeEvent('/removeDefault', 'POST');
		await expect(actions.removeDefault(event)).rejects.toMatchObject({
			status: 303,
			location: '/authorizations'
		});
		expect(event.locals.supabase.from).toHaveBeenCalledWith('preference_users');
		expect(mockUserPrefDelete).toHaveBeenCalledTimes(1);
		expect(mockUserPrefDeleteEq).toHaveBeenNthCalledWith(1, 'preference_id', 12);
		expect(mockUserPrefDeleteEq).toHaveBeenNthCalledWith(2, 'user_id', 'user-1');
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'user-1' }),
			'delete',
			'preference',
			'12',
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'remove_default_view'
			}
		);
	});
});
