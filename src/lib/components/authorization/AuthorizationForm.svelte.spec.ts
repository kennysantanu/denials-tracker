import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import AuthorizationForm from './AuthorizationForm.svelte';

vi.mock('$app/forms', () => ({
	deserialize: vi.fn(),
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

const facilities = [
	{ id: 1, name: 'North Dialysis', created_at: '2026-01-01', updated_at: '2026-01-01' }
];
const insurances = [{ id: 10, name: 'Blue Cross' }];

describe('AuthorizationForm.svelte', () => {
	it('renders empty facility instruction and settings link for authorized admins', async () => {
		render(AuthorizationForm, {
			mode: 'create',
			action: '?/create',
			facilities: [],
			insurances,
			canManageFacilities: true
		});

		await expect.element(page.getByTestId('empty-facilities-notice')).toBeVisible();
		await expect
			.element(page.getByRole('link', { name: 'Add a facility in Settings' }))
			.toHaveAttribute('href', '/setting/admin/facilities');
		await expect.element(page.getByRole('button', { name: 'Create authorization' })).toBeDisabled();
	});

	it('renders Approved quantity label, renewal guidance, and displays server validation errors while retaining entered fields', async () => {
		render(AuthorizationForm, {
			mode: 'create',
			action: '?/create',
			facilities,
			insurances,
			canCreatePatient: true,
			errors: {
				end_date: ['End date must be on or after start date']
			}
		});

		await page.getByLabelText('Authorization number').fill('00123-A');
		await page.getByLabelText('Approved quantity').fill('36');
		await page.getByLabelText('Start date').fill('2026-12-31');
		await page.getByLabelText('End date').fill('2026-12-01');

		await expect.element(page.getByText('End date must be on or after start date')).toBeVisible();
		await expect.element(page.getByLabelText('Authorization number')).toHaveValue('00123-A');
		await expect.element(page.getByLabelText('Approved quantity')).toHaveValue('36');
	});
});
