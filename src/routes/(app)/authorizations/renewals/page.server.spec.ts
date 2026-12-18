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

describe('/authorizations/renewals load', () => {
	it('enforces tracker read access and rejects invalid month filters with 400', async () => {
		mockRequireAuthorizationAccess.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(load(makeEvent())).rejects.toMatchObject({ status: 403 });

		await expect(load(makeEvent('month=2026-99'))).rejects.toMatchObject({ status: 400 });
	});

	it('defaults to current clinic month with includeEarlier=true, splits earlier vs selected month, and audits read', async () => {
		mockListRenewals.mockResolvedValue({
			data: {
				rows: [
					{ id: 1, renew_on: '2026-11-20', is_overdue: true },
					{ id: 2, renew_on: '2026-12-18', is_overdue: false }
				],
				total: 2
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
				progress: null,
				status: null,
				includeEarlier: true,
				page: 1,
				pageSize: 25
			},
			'2026-12-16'
		);
		expect(data.monthLabel).toBe('December 2026');
		expect(data.earlierRows.map((r: any) => r.id)).toEqual([1]);
		expect(data.selectedMonthRows.map((r: any) => r.id)).toEqual([2]);
		expect(mockLogAuthorizationReadAudit).toHaveBeenCalledWith(event, 'user-1', {
			endpoint: '/authorizations/renewals',
			resultCount: 2
		});
	});

	it('loads receiveTarget detail when ?receive=<id> is provided and rejects archived/closed targets safely', async () => {
		mockListRenewals.mockResolvedValue({ data: { rows: [], total: 0 }, error: null });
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
					auth_number: 'A-10',
					qty: 20,
					start_date: '2026-11-01',
					end_date: '2026-12-31',
					renew_on: '2026-12-10',
					notes: 'Carry me over'
				},
				history: [],
				history_total: 0
			},
			error: null
		});

		const eligibleRes = (await load(makeEvent('receive=10'))) as any;
		expect(eligibleRes.receiveTarget?.id).toBe(10);
		expect(eligibleRes.receiveTarget?.notes).toBe('Carry me over');
		expect(eligibleRes.receiveTargetError).toBeNull();
	});

	it('redirects out-of-range page back to the last valid page', async () => {
		mockListRenewals.mockResolvedValue({
			data: { rows: [], total: 25 },
			error: null
		});

		await expect(load(makeEvent('month=2026-12&page=3'))).rejects.toMatchObject({
			status: 303,
			location: '/authorizations/renewals'
		});
	});
});
