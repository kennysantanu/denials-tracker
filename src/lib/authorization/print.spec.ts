import { describe, expect, it } from 'vitest';
import type { AuthorizationPrintItem } from './types';
import { buildDialysisAuthPrintSections, comparePrintItems } from './print';

function makePrintItem(overrides: Partial<AuthorizationPrintItem> = {}): AuthorizationPrintItem {
	return {
		id: 1,
		patient_id: 10,
		patient_first_name: 'Jane',
		patient_last_name: 'Doe',
		facility_id: 1,
		facility_name: 'Alpha Dialysis',
		insurance_id: 2,
		insurance_name: 'Blue Cross',
		start_date: '2026-11-01',
		end_date: '2026-12-31',
		qty: 36,
		auth_number: '000012345',
		renew_on: '2026-12-15',
		renewal_status: 'not_requested',
		is_overdue: true,
		...overrides
	};
}

describe('buildDialysisAuthPrintSections', () => {
	it('retains the empty No renewal date section when there are no rows', () => {
		expect(buildDialysisAuthPrintSections([], '2026-12', '2026-12-01', '2027-01-01')).toEqual([
			{ key: 'no_renewal_date', title: 'No renewal date', blocks: [], rowCount: 0 }
		]);
	});

	it('places Overdue before selected month, preserves leading zeros, and groups multiple approvals per patient/facility/insurance', () => {
		const rows: AuthorizationPrintItem[] = [
			makePrintItem({
				id: 20,
				patient_id: 10,
				patient_first_name: 'Jane',
				patient_last_name: 'Doe',
				facility_id: 1,
				facility_name: 'Alpha Dialysis',
				insurance_id: 2,
				insurance_name: 'Blue Cross',
				start_date: '2026-12-01',
				end_date: '2027-01-31',
				qty: 24,
				auth_number: '000099999',
				renew_on: '2026-12-20',
				is_overdue: false
			}),
			makePrintItem({
				id: 12,
				patient_id: 10,
				patient_first_name: 'Jane',
				patient_last_name: 'Doe',
				facility_id: 1,
				facility_name: 'Alpha Dialysis',
				insurance_id: 2,
				insurance_name: 'Blue Cross',
				start_date: '2026-10-01',
				end_date: '2026-11-30',
				qty: 36,
				auth_number: '000012345',
				renew_on: '2026-11-15',
				is_overdue: true
			}),
			makePrintItem({
				id: 11,
				patient_id: 10,
				patient_first_name: 'Jane',
				patient_last_name: 'Doe',
				facility_id: 1,
				facility_name: 'Alpha Dialysis',
				insurance_id: 2,
				insurance_name: 'Blue Cross',
				start_date: '2026-09-01',
				end_date: '2026-10-31',
				qty: 18,
				auth_number: '000000007',
				renew_on: '2026-10-15',
				is_overdue: true
			}),
			// Different facility for same patient -> separate block
			makePrintItem({
				id: 15,
				patient_id: 10,
				patient_first_name: 'Jane',
				patient_last_name: 'Doe',
				facility_id: 2,
				facility_name: 'Beta Dialysis',
				insurance_id: 2,
				insurance_name: 'Blue Cross',
				start_date: '2026-09-15',
				end_date: '2026-11-15',
				qty: null,
				auth_number: 'AUTH-BETA-1',
				renew_on: '2026-11-01',
				is_overdue: true
			})
		];

		const sections = buildDialysisAuthPrintSections(rows, '2026-12', '2026-12-01', '2027-01-01');

		expect(sections.map((s) => ({ key: s.key, title: s.title, rowCount: s.rowCount }))).toEqual([
			{ key: 'overdue', title: 'Overdue', rowCount: 3 },
			{ key: 'selected_month', title: 'December 2026', rowCount: 1 },
			{ key: 'no_renewal_date', title: 'No renewal date', rowCount: 0 }
		]);

		// Overdue section has two blocks (Alpha Dialysis with 2 rows ordered by start_date, then Beta Dialysis)
		expect(sections[0].blocks).toHaveLength(2);
		expect(sections[0].blocks[0]).toMatchObject({
			patientName: 'Doe, Jane',
			facilityName: 'Alpha Dialysis',
			insuranceName: 'Blue Cross'
		});
		expect(sections[0].blocks[0].rows).toEqual([
			{
				id: 11,
				startDate: '2026-09-01',
				endDate: '2026-10-31',
				units: 18,
				authNumber: '000000007',
				renewalStatus: 'not_requested'
			},
			{
				id: 12,
				startDate: '2026-10-01',
				endDate: '2026-11-30',
				units: 36,
				authNumber: '000012345',
				renewalStatus: 'not_requested'
			}
		]);
		expect(sections[0].blocks[1]).toMatchObject({
			facilityName: 'Beta Dialysis',
			rows: [
				{
					id: 15,
					units: null,
					authNumber: 'AUTH-BETA-1'
				}
			]
		});
	});

	it('labels earlier non-overdue records as Earlier outstanding for future-month browsing without mislabeling them Overdue', () => {
		const rows: AuthorizationPrintItem[] = [
			makePrintItem({
				id: 1,
				renew_on: '2026-12-10',
				is_overdue: true
			}),
			makePrintItem({
				id: 2,
				patient_id: 11,
				patient_first_name: 'Alan',
				patient_last_name: 'Adams',
				renew_on: '2026-12-22',
				is_overdue: false
			}),
			makePrintItem({
				id: 3,
				patient_id: 12,
				patient_first_name: 'Zoe',
				patient_last_name: 'Young',
				renew_on: '2027-01-12',
				is_overdue: false
			})
		];

		const sections = buildDialysisAuthPrintSections(rows, '2027-01', '2027-01-01', '2027-02-01');

		expect(sections.map((s) => ({ key: s.key, title: s.title, rowCount: s.rowCount }))).toEqual([
			{ key: 'overdue', title: 'Overdue', rowCount: 1 },
			{ key: 'earlier_outstanding', title: 'Earlier outstanding', rowCount: 1 },
			{ key: 'selected_month', title: 'January 2027', rowCount: 1 },
			{ key: 'no_renewal_date', title: 'No renewal date', rowCount: 0 }
		]);
	});

	it('groups undated rows with nullable print fields and deterministic validity ordering', () => {
		const sections = buildDialysisAuthPrintSections(
			[
				makePrintItem({
					id: 1,
					renew_on: null,
					start_date: null,
					end_date: null,
					auth_number: null,
					qty: null,
					renewal_status: 'renewed',
					is_overdue: false
				}),
				makePrintItem({ id: 2, renew_on: null, renewal_status: 'requested', is_overdue: false })
			],
			'2026-12',
			'2026-12-01',
			'2027-01-01'
		);

		expect(sections).toHaveLength(1);
		expect(sections[0]).toMatchObject({ key: 'no_renewal_date', rowCount: 2 });
		expect(sections[0].blocks[0].rows).toEqual([
			{
				id: 2,
				startDate: '2026-11-01',
				endDate: '2026-12-31',
				units: 36,
				authNumber: '000012345',
				renewalStatus: 'requested'
			},
			{
				id: 1,
				startDate: null,
				endDate: null,
				units: null,
				authNumber: null,
				renewalStatus: 'renewed'
			}
		]);
	});

	it('sorts within a section by last name, first name, facility, insurance, start date, and ID', () => {
		const items = [
			makePrintItem({
				id: 5,
				patient_last_name: 'Smith',
				patient_first_name: 'Bob',
				facility_name: 'Zeta',
				insurance_name: 'Aetna',
				start_date: '2026-11-01'
			}),
			makePrintItem({
				id: 4,
				patient_last_name: 'smith',
				patient_first_name: 'Alice',
				facility_name: 'Beta',
				insurance_name: 'Cigna',
				start_date: '2026-11-01'
			}),
			makePrintItem({
				id: 3,
				patient_last_name: 'Adams',
				patient_first_name: 'Zoe',
				facility_name: 'Alpha',
				insurance_name: 'Blue',
				start_date: '2026-11-01'
			}),
			makePrintItem({
				id: 2,
				patient_last_name: 'Adams',
				patient_first_name: 'Zoe',
				facility_name: 'Alpha',
				insurance_name: 'Blue',
				start_date: '2026-11-01'
			}),
			makePrintItem({
				id: 1,
				patient_last_name: 'Adams',
				patient_first_name: 'Zoe',
				facility_name: 'Alpha',
				insurance_name: 'Aetna',
				start_date: '2026-12-01'
			})
		];

		const sortedIds = [...items].sort(comparePrintItems).map((r) => r.id);
		expect(sortedIds).toEqual([1, 2, 3, 4, 5]);
	});
});
