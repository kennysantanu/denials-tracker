import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationListItem } from '$lib/authorization/types';
import AuthorizationCard from './AuthorizationCard.svelte';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

const cardAuth: AuthorizationListItem = {
	id: 7,
	patient_id: 21,
	patient_first_name: 'Maria',
	patient_last_name: 'Garcia',
	patient_is_active: true,
	facility_id: 3,
	facility_name: 'Long Valley Comprehensive Dialysis Center',
	insurance_id: 4,
	insurance_name: 'UnitedHealthcare Dual Complete Special Needs Plan',
	auth_number: '000991',
	member_id: 'UHC-7712',
	qty: 24,
	start_date: '2026-11-01',
	end_date: '2026-12-20',
	renew_on: '2026-12-10',
	request_method: 'Fax',
	is_closed: false,
	renewal_requested_at: '2026-12-11T10:00:00Z',
	renewal_received_at: null,
	renewed_from_id: null,
	updated_at: '2026-12-16T10:00:00.123456+00:00',
	status: 'renewal_due',
	progress: 'requested',
	starts_in_future: false,
	is_overdue: true
};

describe('AuthorizationCard.svelte', () => {
	it('displays mobile fields, status, progress, overdue indicator, and accessible action menu', async () => {
		render(AuthorizationCard, {
			authorization: cardAuth,
			effectivePermissions: {
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true,
				'authorization.update': true,
				'authorization.delete': true
			}
		});

		await expect.element(page.getByText('Garcia, Maria')).toBeVisible();
		await expect.element(page.getByText('Long Valley Comprehensive Dialysis Center')).toBeVisible();
		await expect.element(page.getByText('000991')).toBeVisible();
		await expect.element(page.getByText('UHC-7712')).toBeVisible();
		await expect.element(page.getByText('Renewal due')).toBeVisible();
		await expect.element(page.getByText('Requested')).toBeVisible();
		await expect.element(page.getByText('Overdue')).toBeVisible();

		await page.getByRole('button', { name: 'Actions for Garcia, Maria' }).click();
		await expect.element(page.getByRole('menuitem', { name: 'View details' })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Close' })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
	});
});
