import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationListItem } from '$lib/authorization/types';
import AuthorizationTable from './AuthorizationTable.svelte';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

const sampleRows: AuthorizationListItem[] = [
	{
		id: 1,
		patient_id: 10,
		patient_first_name: 'Jane',
		patient_last_name: 'Doe',
		patient_is_active: true,
		facility_id: 1,
		facility_name: 'Regional Comprehensive Outpatient Dialysis Facility North Wing',
		insurance_id: 2,
		insurance_name: 'Blue Cross Blue Shield Advantage Medicare Supplement Plan',
		auth_number: '0042-AUTH',
		member_id: 'MEM-9001',
		qty: 36,
		start_date: '2026-12-01',
		end_date: '2027-02-28',
		renew_on: '2027-02-10',
		request_method: 'Online',
		is_closed: false,
		renewal_requested_at: null,
		renewal_received_at: null,
		renewed_from_id: null,
		updated_at: '2026-12-16T10:00:00.123456+00:00',
		status: 'active',
		progress: 'not_requested',
		starts_in_future: false,
		is_overdue: false
	},
	{
		id: 2,
		patient_id: 11,
		patient_first_name: 'Alex',
		patient_last_name: 'Archived',
		patient_is_active: false,
		facility_id: 1,
		facility_name: 'West Clinic',
		insurance_id: 2,
		insurance_name: 'Aetna',
		auth_number: null,
		member_id: null,
		qty: null,
		start_date: null,
		end_date: null,
		renew_on: null,
		request_method: null,
		is_closed: false,
		renewal_requested_at: null,
		renewal_received_at: null,
		renewed_from_id: null,
		updated_at: '2026-12-16T11:00:00.123456+00:00',
		status: 'pending_approval',
		progress: 'not_requested',
		starts_in_future: false,
		is_overdue: false
	}
];

describe('AuthorizationTable.svelte', () => {
	it('renders desktop columns, long facility/insurance names, archived badge, and pending approval status', async () => {
		render(AuthorizationTable, {
			authorizations: sampleRows,
			effectivePermissions: {
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true,
				'authorization.update': true
			}
		});

		await expect.element(page.getByText('Doe, Jane')).toBeVisible();
		await expect
			.element(page.getByText('Regional Comprehensive Outpatient Dialysis Facility North Wing'))
			.toBeVisible();
		await expect
			.element(page.getByText('Blue Cross Blue Shield Advantage Medicare Supplement Plan'))
			.toBeVisible();
		await expect.element(page.getByText('0042-AUTH')).toBeVisible();
		await expect.element(page.getByText('MEM-9001')).toBeVisible();
		await expect.element(page.getByText('Archived patient')).toBeVisible();
		await expect.element(page.getByText('Pending approval')).toBeVisible();
	});
});
