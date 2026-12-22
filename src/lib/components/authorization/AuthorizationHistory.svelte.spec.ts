import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationDetailItem, AuthorizationHistoryItem } from '$lib/authorization/types';
import AuthorizationHistory from './AuthorizationHistory.svelte';

const current: AuthorizationDetailItem = {
	id: 20,
	patient_id: 10,
	patient_first_name: 'Jane',
	patient_last_name: 'Doe',
	patient_is_active: true,
	facility_id: 1,
	facility_name: 'North Dialysis',
	insurance_id: 2,
	insurance_name: 'Blue Cross',
	auth_number: 'AUTH-20',
	member_id: 'MEM-20',
	qty: 36,
	start_date: '2026-12-01',
	end_date: '2027-02-28',
	renew_on: '2027-02-10',
	request_method: 'Online',
	notes: null,
	is_closed: false,
	renewal_requested_at: null,
	renewal_received_at: null,

	created_at: '2026-12-01T00:00:00Z',
	updated_at: '2026-12-16T10:00:00.123456+00:00',
	status: 'active',
	progress: 'not_requested',
	starts_in_future: false,
	is_overdue: false
};

const history: AuthorizationHistoryItem[] = [
	{
		...current,
		id: 30,
		auth_number: 'AUTH-30',
		start_date: '2027-03-01',
		end_date: '2027-05-31'
	},
	{
		...current,
		id: 10,
		auth_number: 'AUTH-10',
		start_date: '2026-09-01',
		end_date: '2026-11-30',
		is_closed: true,
		status: 'closed',
		progress: 'received',
		renewal_requested_at: '2026-12-01T10:00:00Z',
		renewal_received_at: '2026-12-12T10:00:00Z'
	}
];

describe('AuthorizationHistory.svelte', () => {
	it('renders ordinary history, lifecycle timestamps, and authorization badges', async () => {
		const { container } = render(AuthorizationHistory, {
			current,
			history,
			historyTotal: 2
		});

		await expect.element(page.getByTestId('renewal-links')).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('link', { name: 'AUTH-10' }))
			.toHaveAttribute('href', '/authorizations/10');
		await expect
			.element(page.getByRole('link', { name: 'AUTH-30' }))
			.toHaveAttribute('href', '/authorizations/30');

		await expect.element(page.getByText('Renewal requested')).toBeVisible();
		await expect.element(page.getByText('Approval received')).toBeVisible();
		await expect.element(page.getByText('12/01/2026', { exact: false })).toBeVisible();
		await expect.element(page.getByText('12/12/2026', { exact: false })).toBeVisible();
		await expect.element(page.getByText('Closed', { exact: true })).toBeVisible();

		const ids = Array.from(container.querySelectorAll('[data-history-id]')).map((el) =>
			el.getAttribute('data-history-id')
		);
		expect(ids).toEqual(['30', '10']);
	});
});
