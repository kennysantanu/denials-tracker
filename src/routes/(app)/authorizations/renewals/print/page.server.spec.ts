import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRequireAuthorizationAccess, mockPrintRenewals, mockLogAuthorizationReadAudit } =
	vi.hoisted(() => ({
		mockRequireAuthorizationAccess: vi.fn(),
		mockPrintRenewals: vi.fn(),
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
		printRenewals: (...args: unknown[]) => mockPrintRenewals(...args)
	};
});

import { load } from './+page.server';

function makePrintEvent(query = '') {
	const url = new URL(`http://localhost/authorizations/renewals/print${query ? `?${query}` : ''}`);
	return {
		url,
		request: new Request(url, { method: 'GET', headers: { 'user-agent': 'PrintTest/1.0' } }),
		locals: {
			supabase: { marker: 'sb' },
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' })
		}
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	mockRequireAuthorizationAccess.mockResolvedValue({ id: 'user-1' });
	mockLogAuthorizationReadAudit.mockResolvedValue(undefined);
});

describe('/authorizations/renewals/print load', () => {
	it('enforces tracker read permission and rejects invalid query params with 400', async () => {
		mockRequireAuthorizationAccess.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(load(makePrintEvent())).rejects.toMatchObject({ status: 403 });

		await expect(load(makePrintEvent('month=bad'))).rejects.toMatchObject({ status: 400 });
		await expect(load(makePrintEvent('status=closed'))).rejects.toMatchObject({ status: 400 });
	});

	it('loads complete print projection, preserves back link filters, and audits static endpoint with count only', async () => {
		mockPrintRenewals.mockResolvedValue({
			data: {
				rows: [
					{
						id: 10,
						patient_id: 1,
						patient_first_name: 'Jane',
						patient_last_name: 'Doe',
						facility_id: 2,
						facility_name: 'Alpha Dialysis',
						insurance_id: 3,
						insurance_name: 'Blue Cross',
						start_date: null,
						end_date: null,
						qty: null,
						auth_number: null,
						renew_on: null,
						renewal_status: 'renewed',
						is_overdue: false
					}
				],
				count: 1
			},
			error: null
		});

		const event = makePrintEvent(
			'month=2027-01&facilityId=2&includeEarlier=false&progress=received&page=2&noDatePage=3'
		);
		const data = (await load(event)) as any;

		expect(mockPrintRenewals).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{
				monthStart: '2027-01-01',
				nextMonthStart: '2027-02-01',
				facilityId: 2,
				insuranceId: null,
				renewalStatus: 'renewed',
				includeEarlier: false
			},
			'2026-12-16'
		);
		expect(data.count).toBe(1);
		expect(data.hasFilters).toBe(true);
		expect(data.rows[0]).toMatchObject({
			renew_on: null,
			auth_number: null,
			renewal_status: 'renewed'
		});
		expect(data.monthLabel).toBe('January 2027');
		expect(data.backToRenewalsHref).toBe(
			'/authorizations/renewals?month=2027-01&facilityId=2&renewalStatus=renewed&includeEarlier=false&page=2&noDatePage=3'
		);
		expect(mockLogAuthorizationReadAudit).toHaveBeenCalledWith(event, 'user-1', {
			endpoint: '/authorizations/renewals/print',
			resultCount: 1
		});
	});

	it('fails with sanitized 500 when count verification fails and skips audit', async () => {
		mockPrintRenewals.mockResolvedValue({
			data: null,
			error: null,
			countMismatch: true
		});

		await expect(load(makePrintEvent())).rejects.toMatchObject({ status: 500 });
		expect(mockLogAuthorizationReadAudit).not.toHaveBeenCalled();
	});
});
