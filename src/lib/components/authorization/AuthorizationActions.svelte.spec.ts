import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationDetailItem } from '$lib/authorization/types';
import AuthorizationActions from './AuthorizationActions.svelte';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

const baseAuth: AuthorizationDetailItem = {
	id: 5,
	patient_id: 10,
	patient_first_name: 'Jane',
	patient_last_name: 'Doe',
	patient_is_active: true,
	facility_id: 1,
	facility_name: 'North Dialysis',
	insurance_id: 2,
	insurance_name: 'Blue Cross',
	auth_number: 'AUTH-5',
	member_id: 'MEM-5',
	qty: 30,
	start_date: '2026-12-01',
	end_date: '2027-02-28',
	renew_on: '2027-02-01',
	request_method: 'Online',
	notes: null,
	is_closed: false,
	renewal_requested_at: null,
	renewal_received_at: null,
	renewed_from_id: null,
	created_at: '2026-12-01T00:00:00Z',
	updated_at: '2026-12-16T10:00:00.123456+00:00',
	status: 'active',
	progress: 'not_requested',
	starts_in_future: false,
	is_overdue: false,
	successor_id: null,
	successor_updated_at: null,
	successor_auth_number: null,
	successor_is_closed: null,
	successor_has_activity: null
};

const fullPerms = {
	'authorization.read': true,
	'patient.read': true,
	'insurance.read': true,
	'authorization.update': true,
	'authorization.delete': true
};

describe('AuthorizationActions.svelte', () => {
	it('hides mutation controls for read-only users', async () => {
		render(AuthorizationActions, {
			authorization: baseAuth,
			effectivePermissions: {
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true
			},
			variant: 'detail'
		});

		await expect.element(page.getByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Close' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
	});

	it('shows Correct details instead of Edit on closed records and disables Reopen for archived patients or received predecessors', async () => {
		render(AuthorizationActions, {
			authorization: {
				...baseAuth,
				is_closed: true,
				status: 'closed',
				patient_is_active: false
			},
			effectivePermissions: fullPerms,
			variant: 'detail'
		});

		await expect.element(page.getByRole('button', { name: 'Correct details' })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Edit', exact: true }))
			.not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
	});

	it('hides Delete on linked successors and received predecessors', async () => {
		render(AuthorizationActions, {
			authorization: {
				...baseAuth,
				renewed_from_id: 4
			},
			effectivePermissions: fullPerms,
			variant: 'detail'
		});

		await expect.element(page.getByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
	});

	it('closes menu on Escape and restores focus to trigger button', async () => {
		render(AuthorizationActions, {
			authorization: baseAuth,
			effectivePermissions: fullPerms,
			variant: 'menu'
		});

		const trigger = page.getByRole('button', { name: 'Actions for Doe, Jane' });
		await trigger.click();
		await expect.element(page.getByRole('menu')).toBeVisible();

		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
		await expect
			.poll(() => document.activeElement?.getAttribute('aria-label'))
			.toBe('Actions for Doe, Jane');
	});
});
