import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationRenewalItem } from '$lib/authorization/types';
import RenewalWorklist from './RenewalWorklist.svelte';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

function makeRow(overrides: Partial<AuthorizationRenewalItem> = {}): AuthorizationRenewalItem {
	return {
		id: 1,
		patient_id: 10,
		patient_first_name: 'Jane',
		patient_last_name: 'Doe',
		patient_is_active: true,
		facility_id: 1,
		facility_name: 'North Dialysis',
		insurance_id: 2,
		insurance_name: 'Blue Cross',
		auth_number: 'AUTH-1',
		member_id: 'MEM-1',
		qty: 36,
		start_date: '2026-10-01',
		end_date: '2026-12-31',
		renew_on: '2026-12-10',
		request_method: 'Online',
		is_closed: false,
		renewal_requested_at: null,
		renewal_received_at: null,
		renewed_from_id: null,
		updated_at: '2026-12-16T10:00:00.123456+00:00',
		status: 'renewal_due',
		progress: 'not_requested',
		starts_in_future: false,
		is_overdue: true,
		...overrides
	};
}

const fullPerms = {
	'authorization.read': true,
	'patient.read': true,
	'insurance.read': true,
	'authorization.create': true,
	'authorization.update': true
};

describe('RenewalWorklist.svelte', () => {
	it('renders Earlier outstanding and Selected month sections with future-month non-overdue distinction and action triggers', async () => {
		const onReceive = vi.fn();
		const earlierUpcoming = makeRow({
			id: 1,
			patient_first_name: 'Alan',
			patient_last_name: 'Early',
			renew_on: '2026-12-22',
			is_overdue: false,
			status: 'expiring_soon',
			progress: 'not_requested'
		});
		const selectedMonth = makeRow({
			id: 2,
			patient_first_name: 'Beth',
			patient_last_name: 'Future',
			renew_on: '2027-01-12',
			is_overdue: false,
			status: 'active',
			progress: 'requested',
			renewal_requested_at: '2026-12-15T10:00:00Z'
		});

		render(RenewalWorklist, {
			earlierRows: [earlierUpcoming],
			selectedMonthRows: [selectedMonth],
			monthLabel: 'January 2027',
			monthStart: '2027-01-01',
			today: '2026-12-16',
			includeEarlier: true,
			effectivePermissions: fullPerms,
			onReceive
		});

		await expect.element(page.getByTestId('earlier-outstanding-section')).toBeVisible();
		await expect.element(page.getByTestId('selected-month-section')).toBeVisible();
		await expect
			.element(page.getByTestId('earlier-outstanding-section'))
			.toHaveTextContent('not yet overdue');
		await expect
			.element(page.getByRole('button', { name: 'Mark requested' }).first())
			.toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Undo requested' }).first())
			.toBeVisible();

		await expect.element(page.getByTestId('earlier-section-count')).toHaveTextContent(/^1$/);
		await expect.element(page.getByTestId('selected-section-count')).toHaveTextContent(/^1$/);

		await page.getByRole('button', { name: 'Receive renewal' }).first().click();
		expect(onReceive).toHaveBeenCalledWith(earlierUpcoming);
	});

	it('labels section counts and mixed future-month subtitle as page-scoped when paginated', async () => {
		const overdueRow = makeRow({
			id: 11,
			renew_on: '2026-12-01',
			is_overdue: true
		});
		const upcomingRow = makeRow({
			id: 12,
			renew_on: '2026-12-22',
			is_overdue: false,
			status: 'expiring_soon'
		});
		const selectedRow = makeRow({
			id: 13,
			renew_on: '2027-01-12',
			is_overdue: false,
			status: 'active'
		});

		render(RenewalWorklist, {
			earlierRows: [overdueRow, upcomingRow],
			selectedMonthRows: [selectedRow],
			monthLabel: 'January 2027',
			monthStart: '2027-01-01',
			today: '2026-12-16',
			includeEarlier: true,
			isPaginated: true,
			effectivePermissions: fullPerms
		});

		await expect
			.element(page.getByTestId('earlier-section-count'))
			.toHaveTextContent('2 on this page');
		await expect
			.element(page.getByTestId('selected-section-count'))
			.toHaveTextContent('1 on this page');
		await expect
			.element(page.getByTestId('earlier-outstanding-section'))
			.toHaveTextContent(
				'On this page: 1 overdue and 1 due before January 2027 (not yet overdue).'
			);
	});

	it('hides Mark requested and Receive renewal for archived patients while keeping Undo requested and Close without renewal', async () => {
		render(RenewalWorklist, {
			earlierRows: [],
			selectedMonthRows: [
				makeRow({
					id: 5,
					patient_is_active: false,
					progress: 'requested',
					renewal_requested_at: '2026-12-10T10:00:00Z'
				})
			],
			monthLabel: 'December 2026',
			monthStart: '2026-12-01',
			today: '2026-12-16',
			includeEarlier: true,
			effectivePermissions: fullPerms
		});

		await expect.element(page.getByTestId('renewal-card')).toHaveTextContent('Archived patient');
		await expect
			.element(page.getByRole('button', { name: 'Receive renewal' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByTestId('renewal-card').getByRole('button', { name: 'Undo requested' }))
			.toBeVisible();
		await expect
			.element(
				page.getByTestId('renewal-card').getByRole('button', { name: 'Close without renewal' })
			)
			.toBeVisible();
	});
});
