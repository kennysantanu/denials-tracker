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

	updated_at: '2026-12-16T10:00:00.123456+00:00',
	status: 'active',
	progress: 'requested',
	starts_in_future: false,
	is_overdue: true
};

describe('AuthorizationCard.svelte', () => {
	it('omits Member ID, displays single authorization badge, red overdue renew date, and Skeleton kebab menu', async () => {
		const { container } = render(AuthorizationCard, {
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
		await expect
			.element(page.getByText('UnitedHealthcare Dual Complete Special Needs Plan'))
			.toBeVisible();
		await expect.element(page.getByText('000991')).toBeVisible();
		const copyButton = page.getByRole('button', { name: 'Copy auth number 000991', exact: true });
		await expect.element(copyButton).toHaveAttribute('title', '000991 — click to copy');
		await expect.element(copyButton.getByText('000991')).toHaveClass('break-all');
		await expect.element(page.getByText('Member ID')).not.toBeInTheDocument();
		await expect.element(page.getByText('UHC-7712')).not.toBeInTheDocument();

		const badge = page.getByTestId('authorization-status-badge');
		await expect.element(badge).toHaveTextContent('Active');
		await expect.element(page.getByText('Requested', { exact: true })).not.toBeInTheDocument();
		await expect.element(page.getByText('Overdue', { exact: true })).not.toBeInTheDocument();
		await expect.element(page.getByTestId('renewal-progress-badge')).not.toBeInTheDocument();
		expect(container.querySelector('dd.text-red-700')?.textContent?.trim()).toBe('12/10/2026');

		await page.getByRole('button', { name: 'Actions for Garcia, Maria' }).click();
		await expect.element(page.getByRole('menuitem', { name: 'View', exact: true })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
	});

	it('shows a muted dash without a copy button when the auth number is missing', async () => {
		render(AuthorizationCard, { authorization: { ...cardAuth, auth_number: null } });
		await expect
			.element(page.getByText('—', { exact: true }))
			.toHaveClass('font-sans', 'text-surface-400');
		await expect
			.element(page.getByRole('button', { name: /^Copy auth number/ }))
			.not.toBeInTheDocument();
	});

	it('keeps a renewed authorization active without overdue emphasis', async () => {
		const { container } = render(AuthorizationCard, {
			authorization: {
				...cardAuth,
				progress: 'received',
				renewal_received_at: '2026-12-12T10:00:00Z',
				is_overdue: false
			}
		});

		await expect
			.element(page.getByTestId('authorization-status-badge'))
			.toHaveTextContent('Active');
		await expect.element(page.getByText('12/10/2026')).not.toHaveClass('text-red-700');
		expect(container.querySelector('dd.text-red-700')).toBeNull();
	});

	it('renders future-start secondary text beneath the single badge', async () => {
		render(AuthorizationCard, {
			authorization: {
				...cardAuth,
				start_date: '2027-02-01',
				end_date: '2027-04-30',
				renew_on: '2027-04-15',
				renewal_requested_at: null,
				status: 'active',
				progress: 'not_requested',
				starts_in_future: true,
				is_overdue: false
			},
			effectivePermissions: {
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true
			}
		});

		await expect
			.element(page.getByTestId('authorization-status-badge'))
			.toHaveTextContent('Active');
		await expect
			.element(page.getByTestId('future-start-text'))
			.toHaveTextContent('Starts 02/01/2027');
	});
});
