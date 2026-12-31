import { page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import AuthorizationForm from './AuthorizationForm.svelte';

const { mockSubmitOutcome, mockUpdate, mockToastSuccess, mockToastError } = vi.hoisted(() => ({
	mockSubmitOutcome: {
		current: null as null | { type: string; status?: number; data?: Record<string, unknown> }
	},
	mockUpdate: vi.fn().mockResolvedValue(undefined),
	mockToastSuccess: vi.fn(),
	mockToastError: vi.fn()
}));

vi.mock('$app/forms', () => ({
	deserialize: vi.fn(),
	enhance: (
		form: HTMLFormElement,
		submit?: (input: {
			formElement: HTMLFormElement;
			formData: FormData;
			cancel: () => void;
		}) => void | ((opts: { result: unknown; update: typeof mockUpdate }) => Promise<void>)
	) => {
		const handler = async (e: Event) => {
			e.preventDefault();
			let cancelled = false;
			const cb = submit?.({
				formElement: form,
				formData: new FormData(form),
				cancel: () => {
					cancelled = true;
				}
			});
			if (cancelled || typeof cb !== 'function' || !mockSubmitOutcome.current) return;
			await cb({ result: mockSubmitOutcome.current, update: mockUpdate });
		};
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$lib/toast', () => ({
	toastSuccess: (...args: unknown[]) => mockToastSuccess(...args),
	toastError: (...args: unknown[]) => mockToastError(...args)
}));

const facilities = [
	{ id: 1, name: 'North Dialysis', created_at: '2026-01-01', updated_at: '2026-01-01' }
];
const insurances = [{ id: 10, name: 'Blue Cross' }];

beforeEach(() => {
	mockSubmitOutcome.current = null;
	mockUpdate.mockClear();
	mockToastSuccess.mockClear();
	mockToastError.mockClear();
});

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

	it('surfaces dropdown load failure without falsely claiming no facilities are configured or disabling Save', async () => {
		render(AuthorizationForm, {
			mode: 'edit',
			action: '?/update',
			facilities: [],
			insurances: [],
			facilitiesLoadFailed: true,
			insurancesLoadFailed: true,
			currentFacilityOption: { id: 1, name: 'North Dialysis' },
			currentInsuranceOption: { id: 10, name: 'Blue Cross' },
			authorizationId: 42,
			expectedUpdatedAt: '2026-12-16T10:00:00.123456+00:00',
			initialValues: {
				facility_id: '1',
				insurance_id: '10',
				notes: 'Existing note'
			}
		});

		await expect.element(page.getByTestId('empty-facilities-notice')).not.toBeInTheDocument();
		await expect.element(page.getByTestId('options-load-error-notice')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Save changes' })).toBeEnabled();
		await expect.element(page.getByLabelText(/Facility/)).toHaveValue('1');
		await expect.element(page.getByLabelText(/Insurance/)).toHaveValue('10');
	});

	it('exercises a failed submit, displays server validation errors, and retains entered fields', async () => {
		mockSubmitOutcome.current = {
			type: 'failure',
			status: 400,
			data: {
				form: {
					errors: {
						end_date: ['End date must be on or after start date']
					}
				},
				error: 'End date must be on or after start date'
			}
		};

		render(AuthorizationForm, {
			mode: 'create',
			action: '?/create',
			facilities,
			insurances,
			canCreatePatient: true
		});

		await page.getByLabelText(/Facility/).selectOptions('1');
		await page.getByLabelText(/Insurance/).selectOptions('10');
		await page.getByLabelText('Authorization number').fill('00123-A');
		await page.getByLabelText('Approved quantity').fill('36');
		await page.getByLabelText('Start date').fill('2026-12-31');
		await page.getByLabelText('End date').fill('2026-12-01');
		await page.getByLabelText('Notes').fill('Retained note text');

		await page.getByRole('button', { name: 'Create authorization' }).click();

		await expect
			.element(page.getByText('End date must be on or after start date').first())
			.toBeVisible();
		expect(mockUpdate).toHaveBeenCalledWith({ reset: false });
		expect(mockToastError).toHaveBeenCalledWith('End date must be on or after start date');
		await expect.element(page.getByLabelText('Authorization number')).toHaveValue('00123-A');
		await expect.element(page.getByLabelText('Approved quantity')).toHaveValue('36');
		await expect.element(page.getByLabelText('Start date')).toHaveValue('2026-12-31');
		await expect.element(page.getByLabelText('End date')).toHaveValue('2026-12-01');
		await expect.element(page.getByLabelText('Notes')).toHaveValue('Retained note text');
	});

	it('attaches [[ knowledge link autocomplete to the authorization notes textarea', async () => {
		const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue(
			new Response(
				JSON.stringify({
					suggestions: [
						{
							title: 'Prior Authorization',
							slug: 'prior-authorization',
							path: '/knowledge/prior-authorization'
						}
					]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		try {
			render(AuthorizationForm, {
				mode: 'create',
				action: '?/create',
				facilities,
				insurances,
				canCreatePatient: true
			});

			const notes = page.getByLabelText('Notes');
			await notes.click();
			await userEvent.type(notes, 'Follow [[[[Pri');

			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.toBeVisible();
			await userEvent.keyboard('{Enter}');
			await expect.element(notes).toHaveValue('Follow [[Prior Authorization]]');
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
