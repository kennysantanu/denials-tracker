import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	mockRequireAuthorizationAccess,
	mockListRenewals,
	mockGetAuthorization,
	mockGetFacilities,
	mockGetInsurances,
	mockLogAuthorizationReadAudit
} = vi.hoisted(() => ({
	mockRequireAuthorizationAccess: vi.fn(),
	mockListRenewals: vi.fn(),
	mockGetAuthorization: vi.fn(),
	mockGetFacilities: vi.fn(),
	mockGetInsurances: vi.fn(),
	mockLogAuthorizationReadAudit: vi.fn()
}));

vi.mock('$lib/server/authorizationAccess', () => ({
	requireAuthorizationAccess: (...args: unknown[]) => mockRequireAuthorizationAccess(...args)
}));
vi.mock('$lib/server/authorizationAudit', () => ({
	logAuthorizationReadAudit: (...args: unknown[]) => mockLogAuthorizationReadAudit(...args)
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
		listRenewals: (...args: unknown[]) => mockListRenewals(...args),
		getAuthorization: (...args: unknown[]) => mockGetAuthorization(...args)
	};
});
vi.mock('$lib/server/db/facilities', () => ({
	getFacilities: (...args: unknown[]) => mockGetFacilities(...args)
}));
vi.mock('$lib/server/db/insurances', () => ({
	getInsurances: (...args: unknown[]) => mockGetInsurances(...args)
}));

import { load } from './+page.server';

function makeEvent(query = '') {
	const url = new URL(`http://localhost/authorizations/renewals${query ? `?${query}` : ''}`);
	return {
		url,
		request: new Request(url, { method: 'GET', headers: { 'user-agent': 'RenewalsTest/1.0' } }),
		locals: {
			supabase: { marker: 'sb' },
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' })
		}
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	mockRequireAuthorizationAccess.mockResolvedValue({ id: 'user-1' });
	mockGetFacilities.mockResolvedValue({ data: [], error: null });
	mockGetInsurances.mockResolvedValue({ data: [], error: null });
	mockLogAuthorizationReadAudit.mockResolvedValue(undefined);
});

const emptyPage = { datedRows: [], datedTotal: 0, noRenewalDateRows: [], noRenewalDateTotal: 0 };

describe('/authorizations/renewals load', () => {
	it('enforces tracker read access and rejects invalid month filters with 400', async () => {
		mockRequireAuthorizationAccess.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(load(makeEvent())).rejects.toMatchObject({ status: 403 });

		for (const query of [
			'month=2026-99',
			'status=active',
			'progress=requested&renewalStatus=requested'
		]) {
			await expect(load(makeEvent(query))).rejects.toMatchObject({ status: 400 });
		}
	});

	it('defaults to current clinic month with includeEarlier=true, splits dated and undated results, and audits visible rows', async () => {
		mockListRenewals.mockResolvedValue({
			data: {
				datedRows: [
					{ id: 1, renew_on: '2026-11-20', is_overdue: true },
					{ id: 2, renew_on: '2026-12-18', is_overdue: false }
				],
				datedTotal: 25,
				noRenewalDateRows: [{ id: 3, renew_on: null, is_overdue: false }],
				noRenewalDateTotal: 33
			},
			error: null
		});

		const event = makeEvent();
		const data = (await load(event)) as any;

		expect(mockListRenewals).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{
				monthStart: '2026-12-01',
				nextMonthStart: '2027-01-01',
				facilityId: null,
				insuranceId: null,
				renewalStatus: null,
				includeEarlier: true,
				page: 1,
				noDatePage: 1,
				pageSize: 25
			},
			'2026-12-16'
		);
		expect(data).toMatchObject({ datedTotal: 25, noRenewalDateTotal: 33, total: 58 });
		expect(data.noRenewalDateRows.map((r: any) => r.id)).toEqual([3]);
		expect(data.monthLabel).toBe('December 2026');
		expect(data.earlierRows.map((r: any) => r.id)).toEqual([1]);
		expect(data.selectedMonthRows.map((r: any) => r.id)).toEqual([2]);
		expect(mockLogAuthorizationReadAudit).toHaveBeenCalledWith(event, 'user-1', {
			endpoint: '/authorizations/renewals',
			resultCount: 3
		});
	});

	it('loads receiveTarget detail when ?receive=<id> is provided and rejects archived/closed targets safely', async () => {
		mockListRenewals.mockResolvedValue({ data: emptyPage, error: null });
		mockGetAuthorization.mockResolvedValue({
			data: {
				authorization: {
					id: 9,
					patient_is_active: false,
					is_closed: false,
					renewal_received_at: null,
					auth_number: 'A-9',
					qty: 20,
					start_date: '2026-11-01',
					end_date: '2026-12-31',
					renew_on: '2026-12-10',
					notes: 'Existing note'
				},
				history: [],
				history_total: 0
			},
			error: null
		});

		const archivedRes = (await load(makeEvent('receive=9'))) as any;
		expect(archivedRes.receiveTarget).toBeNull();
		expect(archivedRes.receiveTargetError).toContain('archived patient');

		mockGetAuthorization.mockResolvedValue({
			data: {
				authorization: {
					id: 10,
					patient_is_active: true,
					is_closed: false,
					renewal_received_at: null,
					auth_number: null,
					qty: null,
					start_date: null,
					end_date: null,
					renew_on: null,
					notes: 'Carry me over'
				},
				history: [],
				history_total: 0
			},
			error: null
		});

		const eligibleRes = (await load(makeEvent('receive=10'))) as any;
		expect(eligibleRes.receiveTarget?.id).toBe(10);
		expect(eligibleRes.receiveTarget?.renew_on).toBeNull();
		expect(eligibleRes.receiveTarget?.notes).toBe('Carry me over');
		expect(eligibleRes.receiveTargetError).toBeNull();
	});

	it.each([
		[{ datedTotal: 25, noRenewalDateTotal: 100 }, '&noDatePage=4'],
		[{ datedTotal: 75, noRenewalDateTotal: 25 }, '&page=3'],
		[{ datedTotal: 0, noRenewalDateTotal: 0 }, '']
	] as const)('clamps each page to its available results for %o', async (totals, pages) => {
		mockListRenewals.mockResolvedValue({ data: { ...emptyPage, ...totals }, error: null });

		await expect(
			load(makeEvent('month=2026-12&page=3&noDatePage=4&progress=received'))
		).rejects.toMatchObject({
			status: 303,
			location: `/authorizations/renewals?renewalStatus=renewed${pages}`
		});
	});

	it('requires approval permission before loading the approval target', async () => {
		mockRequireAuthorizationAccess.mockImplementation(async (_event, operation) => {
			if (operation === 'receive') error(403, 'Forbidden');
			return { id: 'user-1' };
		});

		await expect(load(makeEvent('receive=10'))).rejects.toMatchObject({ status: 403 });
		expect(mockGetAuthorization).not.toHaveBeenCalled();
	});

	it.each([
		{ is_closed: true, renewal_received_at: null },
		{ is_closed: false, renewal_received_at: 'receipt-time' }
	])('rejects loading the approval form for %o', async (fields) => {
		mockListRenewals.mockResolvedValue({ data: emptyPage, error: null });
		mockGetAuthorization.mockResolvedValue({
			data: { authorization: { id: 10, patient_is_active: true, ...fields } },
			error: null
		});
		expect(await load(makeEvent('receive=10'))).toMatchObject({
			receiveTarget: null,
			receiveTargetError: 'This authorization is no longer eligible to receive approval.'
		});
	});
});
