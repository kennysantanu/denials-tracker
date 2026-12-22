import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW
} from '$lib/authorization/defaultView';
import {
	BUILT_IN_REPORT_DEFAULT_VIEW,
	REPORT_DEFAULT_VIEW_PREFERENCE_NAME
} from '$lib/report/defaultView';

const {
	mockRequireAuthorizationAccess,
	mockRequirePermission,
	mockGetFacilities,
	mockGetInsurances,
	mockGetLabels,
	mockGetSystemPreferences,
	mockGetUserPreferences,
	mockLoadAuthorizationsDefaultViewPreference,
	mockLoadReportDefaultViewPreference,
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
	mockRequirePermission: vi.fn(),
	mockGetFacilities: vi.fn(),
	mockGetInsurances: vi.fn(),
	mockGetLabels: vi.fn(),
	mockGetSystemPreferences: vi.fn(),
	mockGetUserPreferences: vi.fn(),
	mockLoadAuthorizationsDefaultViewPreference: vi.fn(),
	mockLoadReportDefaultViewPreference: vi.fn(),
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
vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args)
}));
vi.mock('$lib/server/db/facilities', () => ({
	getFacilities: (...args: unknown[]) => mockGetFacilities(...args)
}));
vi.mock('$lib/server/db/insurances', () => ({
	getInsurances: (...args: unknown[]) => mockGetInsurances(...args)
}));
vi.mock('$lib/server/db/labels', () => ({
	getLabels: (...args: unknown[]) => mockGetLabels(...args)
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
		loadReportDefaultViewPreference: (...args: unknown[]) =>
			mockLoadReportDefaultViewPreference(...args),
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
	fields: Record<string, string | string[]>,
	prefLookup?: { data: { id: number; name: string } | null; error: unknown }
) {
	const body = new URLSearchParams();
	for (const [key, value] of Object.entries(fields)) {
		if (Array.isArray(value)) {
			for (const entry of value) body.append(key, entry);
		} else {
			body.set(key, value);
		}
	}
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
	mockRequirePermission.mockResolvedValue(undefined);
	mockGetSystemPreferences.mockResolvedValue({
		data: [
			{ id: 1, name: 'ai_enabled', data_type: 'boolean', value: 'false' },
			{ id: 2, name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME, data_type: 'json', value: null },
			{ id: 3, name: 'theme_density', data_type: 'string', value: 'comfortable' },
			{ id: 4, name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME, data_type: 'json', value: null }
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
			},
			{
				preference_id: 4,
				user_id: 'user-1',
				user_value: '{"version":1}',
				preferences: { name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME, data_type: 'json' }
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
	mockLoadReportDefaultViewPreference.mockResolvedValue({
		available: true,
		preferenceId: 4,
		effectiveView: BUILT_IN_REPORT_DEFAULT_VIEW,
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
	mockGetLabels.mockResolvedValue({
		data: [{ id: 20, label_name: 'Priority', bg_color: '#fef3c7', txt_color: '#92400e' }],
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
		expect(data.reportDefaultView).toBeNull();
		expect(data.systemPreferences.map((p: { name: string }) => p.name)).toEqual(['theme_density']);
		expect(data.userPreferences.map((p: { preference_id: number }) => p.preference_id)).toEqual([
			3
		]);
		expect(mockLoadAuthorizationsDefaultViewPreference).not.toHaveBeenCalled();
		expect(mockLoadReportDefaultViewPreference).not.toHaveBeenCalled();
		expect(mockGetFacilities).not.toHaveBeenCalled();
		expect(mockGetInsurances).not.toHaveBeenCalled();
		expect(mockGetLabels).not.toHaveBeenCalled();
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
		expect(data.reportDefaultView).toBeNull();
		expect(mockLoadAuthorizationsDefaultViewPreference).toHaveBeenCalledTimes(1);
		expect(mockLoadReportDefaultViewPreference).not.toHaveBeenCalled();
		expect(mockGetFacilities).toHaveBeenCalledTimes(1);
		expect(mockGetInsurances).toHaveBeenCalledTimes(1);
		expect(mockGetLabels).not.toHaveBeenCalled();
	});

	it('gates Report card independently and skips catalog lookups when insurance.read and label.read are absent', async () => {
		const data = (await load(makeLoadEvent({ 'report.read': true }))) as any;

		expect(data.authorizationDefaultView).toBeNull();
		expect(data.reportDefaultView).toMatchObject({
			available: true,
			effectiveSource: 'builtin',
			hasPersonalOverride: false,
			insurances: { permissionGranted: false, loadError: null, options: [] },
			labels: { permissionGranted: false, loadError: null, options: [] }
		});
		expect(mockLoadAuthorizationsDefaultViewPreference).not.toHaveBeenCalled();
		expect(mockLoadReportDefaultViewPreference).toHaveBeenCalledTimes(1);
		expect(mockGetFacilities).not.toHaveBeenCalled();
		expect(mockGetInsurances).not.toHaveBeenCalled();
		expect(mockGetLabels).not.toHaveBeenCalled();
	});

	it('loads permitted Report catalogs and reports lookup failures distinctly', async () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mockGetInsurances.mockResolvedValueOnce({ data: null, error: { code: '50000' } });

		const data = (await load(
			makeLoadEvent({ 'report.read': true, 'insurance.read': true, 'label.read': true })
		)) as any;

		expect(data.reportDefaultView.insurances).toMatchObject({
			permissionGranted: true,
			options: []
		});
		expect(data.reportDefaultView.insurances.loadError).toMatch(/unable to load insurance/i);
		expect(data.reportDefaultView.labels).toEqual({
			permissionGranted: true,
			loadError: null,
			options: [{ id: 20, name: 'Priority', bgColor: '#fef3c7', txtColor: '#92400e' }]
		});
		errSpy.mockRestore();
	});
});

describe('/setting/manage/preferences actions', () => {
	it('rejects both structured preferences in the generic setPreference action', async () => {
		for (const pref of [
			{ id: 2, name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME },
			{ id: 4, name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME }
		]) {
			const result = (await actions.setPreference(
				makePostEvent({ preference_id: String(pref.id), value: '{}' }, { data: pref, error: null })
			)) as any;

			expect(result.status).toBe(400);
		}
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
		expect(validResult).toEqual({ success: true, section: 'authorizations' });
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
		expect(result).toEqual({ success: true, section: 'authorizations' });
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

	it('saveReportDefaultView enforces report.read, rejects closed-only combo without writing, saves canonical JSON, and audits without payload', async () => {
		mockNamedPrefMaybeSingle.mockResolvedValue({
			data: {
				id: 4,
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				data_type: 'json',
				value: null
			},
			error: null
		});

		mockRequirePermission.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(
			actions.saveReportDefaultView(
				makePostEvent({
					dateMode: 'lastNote',
					dateRangeKind: 'last_30',
					status: 'all',
					visibleCols: ['patient']
				})
			)
		).rejects.toMatchObject({ status: 403 });
		expect(mockUserPrefUpsert).not.toHaveBeenCalled();

		// Reject status: closed with includeClosed: false without writing
		const invalidClosed = (await actions.saveReportDefaultView(
			makePostEvent({
				dateMode: 'lastNote',
				dateRangeKind: 'last_30',
				status: 'closed',
				visibleCols: ['patient']
			})
		)) as any;
		expect(invalidClosed.status).toBe(400);
		expect(invalidClosed.data.section).toBe('report');
		expect(mockUserPrefUpsert).not.toHaveBeenCalled();

		const validResult = await actions.saveReportDefaultView(
			makePostEvent({
				dateMode: 'service',
				dateRangeKind: 'this_year',
				includeClosed: 'true',
				status: 'closed',
				insuranceIds: ['10', '3', '10'],
				labelIds: ['20'],
				followUpUrgency: 'overdue',
				billedMin: '0',
				billedMax: '250.50',
				sortKey: '',
				sortDir: 'asc',
				visibleCols: ['status', 'patient']
			})
		);
		expect(validResult).toEqual({ success: true, section: 'report' });
		expect(mockRequirePermission).toHaveBeenCalledWith(expect.anything(), 'report.read', {
			resourceType: 'report'
		});
		expect(mockUserPrefUpsert).toHaveBeenCalledTimes(1);
		const [row, options] = mockUserPrefUpsert.mock.calls[0];
		expect(row.preference_id).toBe(4);
		expect(row.user_id).toBe('user-1');
		expect(options).toEqual({ onConflict: 'preference_id,user_id' });
		expect(JSON.parse(row.user_value)).toEqual({
			version: 1,
			dateMode: 'service',
			dateRange: { kind: 'this_year' },
			includeClosed: true,
			status: 'closed',
			insuranceIds: [3, 10],
			labelIds: [20],
			followUpUrgency: 'overdue',
			followUpDateRange: { from: null, through: null },
			serviceDateRange: { from: null, through: null },
			billed: { min: 0, max: 250.5 },
			noteDateRange: { from: null, through: null },
			sort: { key: null, dir: 'asc' },
			columns: { preset: null, visible: ['patient', 'status'] }
		});
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'user-1' }),
			'update',
			'preference',
			'4',
			{
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'save_default_view'
			}
		);
	});

	it('removeReportDefaultView enforces report.read, deletes caller-scoped row, and audits without payload', async () => {
		mockNamedPrefMaybeSingle.mockResolvedValue({
			data: {
				id: 4,
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				data_type: 'json',
				value: null
			},
			error: null
		});

		mockRequirePermission.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(actions.removeReportDefaultView(makePostEvent({}))).rejects.toMatchObject({
			status: 403
		});
		expect(mockUserPrefDelete).not.toHaveBeenCalled();

		const event = makePostEvent({});
		const result = await actions.removeReportDefaultView(event);
		expect(result).toEqual({ success: true, section: 'report' });
		expect(mockUserPrefDelete).toHaveBeenCalledTimes(1);
		expect(mockUserPrefDeleteEq).toHaveBeenNthCalledWith(1, 'preference_id', 4);
		expect(mockUserPrefDeleteEq).toHaveBeenNthCalledWith(2, 'user_id', 'user-1');
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'user-1' }),
			'delete',
			'preference',
			'4',
			{
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'remove_default_view'
			}
		);
	});
});
