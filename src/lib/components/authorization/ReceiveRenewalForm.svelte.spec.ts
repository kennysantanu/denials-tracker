import { page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationDetailItem } from '$lib/authorization/types';
import ReceiveRenewalForm from './ReceiveRenewalForm.svelte';

const { mockInvalidateAll, mockToastSuccess, mockToastError, enhanceState } = vi.hoisted(() => ({
	mockInvalidateAll: vi.fn().mockResolvedValue(undefined),
	mockToastSuccess: vi.fn(),
	mockToastError: vi.fn(),
	enhanceState: {
		nextResult: null as { type: string; data?: Record<string, unknown> } | null,
		lastUpdate: null as ReturnType<typeof vi.fn> | null,
		lastFields: null as FormData | null
	}
}));

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement, submit?: (input: { cancel: () => void }) => unknown) => {
		const handler = async (e: Event) => {
			e.preventDefault();
			if (!submit || !enhanceState.nextResult) return;
			let cancelled = false;
			const after = submit({
				cancel: () => {
					cancelled = true;
				}
			});
			if (cancelled || typeof after !== 'function') return;
			enhanceState.lastFields = new FormData(form);
			const update = vi.fn().mockResolvedValue(undefined);
			enhanceState.lastUpdate = update;
			await after({ result: enhanceState.nextResult, update });
		};
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({
	invalidateAll: (...args: unknown[]) => mockInvalidateAll(...args)
}));
vi.mock('$lib/toast', () => ({
	toastSuccess: (...args: unknown[]) => mockToastSuccess(...args),
	toastError: (...args: unknown[]) => mockToastError(...args)
}));

const authorization: AuthorizationDetailItem = {
	id: 30,
	patient_id: 10,
	patient_first_name: 'Jane',
	patient_last_name: 'Doe',
	patient_is_active: true,
	facility_id: 1,
	facility_name: 'North Dialysis',
	insurance_id: 2,
	insurance_name: 'Blue Cross',
	auth_number: '000012345',
	member_id: 'MEM-778',
	qty: 36,
	start_date: '2026-10-01',
	end_date: '2026-12-31',
	renew_on: '2026-12-15',
	request_method: 'Fax',
	notes: 'Existing coordinator note',
	is_closed: false,
	renewal_requested_at: null,
	renewal_received_at: null,

	created_at: '2026-10-01T00:00:00Z',
	updated_at: '2026-12-16T10:00:00.123456+00:00',
	status: 'active',
	progress: 'not_requested',
	starts_in_future: false,
	is_overdue: true
};

const facilities = [
	{ id: 1, name: 'North Dialysis', created_at: '2026-01-01', updated_at: '2026-01-01' },
	{ id: 2, name: 'South Dialysis', created_at: '2026-01-01', updated_at: '2026-01-01' }
];
const insurances = [
	{ id: 2, name: 'Blue Cross' },
	{ id: 3, name: 'Aetna' }
];

beforeEach(() => {
	mockInvalidateAll.mockClear();
	mockToastSuccess.mockClear();
	mockToastError.mockClear();
	enhanceState.nextResult = null;
	enhanceState.lastUpdate = null;
	enhanceState.lastFields = null;
});

describe('ReceiveRenewalForm.svelte', () => {
	it('prefills the patient and seven authorization fields and leaves all dates blank', async () => {
		const onCancel = vi.fn();
		const { container } = render(ReceiveRenewalForm, {
			authorization,
			facilities,
			insurances,
			onCancel
		});

		await expect
			.element(page.getByTestId('receive-current-summary'))
			.toHaveTextContent('000012345');
		await expect
			.element(page.getByTestId('receive-current-summary'))
			.toHaveTextContent('Doe, Jane');
		await expect
			.element(page.getByTestId('renewal-status-badge'))
			.toHaveTextContent('Not requested');
		expect(container.querySelector('input[name="patient_id"]')).toBeNull();

		expect((container.querySelector('select[name="facility_id"]') as HTMLSelectElement).value).toBe(
			'1'
		);
		expect(
			(container.querySelector('select[name="insurance_id"]') as HTMLSelectElement).value
		).toBe('2');
		expect((container.querySelector('input[name="member_id"]') as HTMLInputElement).value).toBe(
			'MEM-778'
		);
		expect(
			(container.querySelector('select[name="request_method"]') as HTMLSelectElement).value
		).toBe('Fax');
		expect((container.querySelector('textarea[name="notes"]') as HTMLTextAreaElement).value).toBe(
			'Existing coordinator note'
		);

		await expect.element(page.getByLabelText('New authorization number')).toHaveValue('000012345');
		await expect.element(page.getByLabelText('Approved quantity')).toHaveValue('36');
		expect((container.querySelector('input[name="start_date"]') as HTMLInputElement).value).toBe(
			''
		);
		expect((container.querySelector('input[name="end_date"]') as HTMLInputElement).value).toBe('');
		expect((container.querySelector('input[name="renew_on"]') as HTMLInputElement).value).toBe('');

		// Opaque concurrency token preserved verbatim
		expect(
			(container.querySelector('input[name="expected_updated_at"]') as HTMLInputElement).value
		).toBe('2026-12-16T10:00:00.123456+00:00');

		await page.getByRole('button', { name: 'Cancel' }).click();
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it('shows a Requested workflow badge and clears the dates when switching approval targets', async () => {
		const { rerender } = render(ReceiveRenewalForm, { authorization, facilities, insurances });
		await page.getByLabelText('Start date').fill('2027-01-01');
		await page.getByLabelText('End date').fill('2027-03-01');
		await page.getByLabelText('Next renewal date').fill('2027-02-01');

		await rerender({
			authorization: {
				...authorization,
				id: 31,
				auth_number: null,
				qty: null,
				renewal_requested_at: '2026-12-10T12:00:00Z',
				progress: 'requested'
			},
			facilities,
			insurances
		});
		await expect.element(page.getByTestId('renewal-status-badge')).toHaveTextContent('Requested');
		for (const label of [
			'Start date',
			'End date',
			'Next renewal date',
			'New authorization number',
			'Approved quantity'
		]) {
			await expect.element(page.getByLabelText(label)).toHaveValue('');
		}
	});

	it('submits blank dates, announces approval, and delegates refresh to the parent', async () => {
		const onSuccess = vi.fn().mockResolvedValue(undefined);
		enhanceState.nextResult = {
			type: 'success',
			data: {
				message: 'Approval recorded and new authorization created.'
			}
		};

		render(ReceiveRenewalForm, {
			authorization,
			facilities,
			insurances,
			onSuccess
		});

		await page.getByRole('button', { name: 'Save approval' }).click();

		const success = 'Approval recorded and new authorization created.';
		expect(onSuccess).toHaveBeenCalledWith(success);
		expect(mockToastSuccess).toHaveBeenCalledWith(success);
		expect(enhanceState.lastFields?.get('start_date')).toBe('');
		expect(enhanceState.lastFields?.get('end_date')).toBe('');
		expect(enhanceState.lastFields?.get('renew_on')).toBe('');
		expect(enhanceState.lastFields?.get('patient_id')).toBeNull();
		expect(enhanceState.lastUpdate).not.toHaveBeenCalled();
	});

	it('calls update({ reset: false }) on success when no onSuccess callback is provided', async () => {
		enhanceState.nextResult = {
			type: 'success',
			data: {
				message: 'Saved.'
			}
		};

		render(ReceiveRenewalForm, {
			authorization,
			facilities,
			insurances
		});

		await page.getByRole('button', { name: 'Save approval' }).click();

		expect(enhanceState.lastUpdate).toHaveBeenCalledWith({ reset: false });
	});

	it('wires aria-invalid and aria-describedby for field validation errors', async () => {
		const { container } = render(ReceiveRenewalForm, {
			authorization,
			facilities,
			insurances,
			errors: {
				facility_id: ['Select a facility'],
				insurance_id: ['Select an insurance'],
				auth_number: ['Invalid auth number'],
				qty: ['Must be positive'],
				start_date: ['Start date required'],
				end_date: ['End date must be on or after start date'],
				renew_on: ['Invalid renewal date'],
				member_id: ['Member ID too long'],
				request_method: ['Invalid method'],
				notes: ['Notes too long']
			}
		});

		const fieldChecks: Array<[string, string]> = [
			['select[name="facility_id"]', 'receive-facility-error'],
			['select[name="insurance_id"]', 'receive-insurance-error'],
			['input[name="auth_number"]', 'receive-auth-number-error'],
			['input[name="qty"]', 'receive-qty-error'],
			['input[name="start_date"]', 'receive-start-date-error'],
			['input[name="end_date"]', 'receive-end-date-error'],
			['input[name="renew_on"]', 'receive-renew-on-error'],
			['input[name="member_id"]', 'receive-member-id-error'],
			['select[name="request_method"]', 'receive-request-method-error'],
			['textarea[name="notes"]', 'receive-notes-error']
		];

		for (const [selector, errorId] of fieldChecks) {
			const control = container.querySelector(selector);
			expect(control?.getAttribute('aria-invalid')).toBe('true');
			expect(control?.getAttribute('aria-describedby')).toBe(errorId);
			expect(container.querySelector(`#${errorId}`)?.textContent?.trim().length).toBeGreaterThan(0);
		}
	});
	it('applies create validation to both lookups, each validity date, their order, and quantity', async () => {
		enhanceState.nextResult = { type: 'success' };
		render(ReceiveRenewalForm, { authorization, facilities, insurances });

		const save = page.getByRole('button', { name: 'Save approval' });
		const facility = page.getByLabelText(/Facility/);
		const insurance = page.getByLabelText(/Insurance/);
		const start = page.getByLabelText(/^Start date\b/);
		const end = page.getByLabelText(/^End date\b/);
		const qty = page.getByLabelText('Approved quantity');
		await facility.selectOptions('');
		await insurance.selectOptions('');
		await save.click();
		await expect.element(facility).toHaveAttribute('aria-invalid', 'true');
		await expect.element(insurance).toHaveAttribute('aria-invalid', 'true');

		await facility.selectOptions('1');
		await insurance.selectOptions('2');
		await start.fill('2027-02-01');
		await save.click();
		await expect.element(end).toHaveAttribute('aria-invalid', 'true');
		await start.fill('');
		await end.fill('2027-01-01');
		await save.click();
		await expect.element(start).toHaveAttribute('aria-invalid', 'true');
		await start.fill('2027-02-01');
		await save.click();
		await expect.element(page.getByText('End date must be on or after start date')).toBeVisible();

		await end.fill('2027-03-01');
		await qty.fill('1.5');
		await save.click();
		await expect.element(qty).toHaveAttribute('aria-invalid', 'true');
		await expect.element(qty).toHaveValue('1.5');
		await expect.element(end).toHaveValue('2027-03-01');
		expect(enhanceState.lastFields).toBeNull();
	});

	it('keeps staff edits when the server rejects a submission', async () => {
		enhanceState.nextResult = {
			type: 'failure',
			data: {
				error: 'The selected insurance is unavailable.',
				receiveForm: { errors: { insurance_id: ['The selected insurance is unavailable.'] } }
			}
		};
		render(ReceiveRenewalForm, { authorization, facilities, insurances });

		await page.getByLabelText('New authorization number').fill('000199');
		await page.getByLabelText('Member ID').fill('Edited ID');
		await page.getByLabelText('Notes').fill('Retained draft');
		await page.getByRole('button', { name: 'Save approval' }).click();
		await expect
			.element(page.getByTestId('receive-form-error'))
			.toHaveTextContent('The selected insurance is unavailable.');
		await expect.element(page.getByLabelText('New authorization number')).toHaveValue('000199');
		await expect.element(page.getByLabelText('Member ID')).toHaveValue('Edited ID');
		await expect.element(page.getByLabelText('Notes')).toHaveValue('Retained draft');
	});

	it.each(['stale_record', 'already_received'])('offers refresh on %s', async (code) => {
		enhanceState.nextResult = {
			type: 'failure',
			data: {
				error: 'This authorization changed since you opened it. Refresh and try again.',
				code
			}
		};

		render(ReceiveRenewalForm, {
			authorization,
			facilities,
			insurances
		});

		await page.getByRole('button', { name: 'Save approval' }).click();

		await expect
			.element(page.getByTestId('receive-form-error'))
			.toHaveTextContent('This authorization changed since you opened it.');
		const refreshBtn = page.getByTestId('receive-form-refresh');
		await expect.element(refreshBtn).toBeVisible();
		expect(enhanceState.lastUpdate).toHaveBeenCalledWith({ reset: false, invalidateAll: false });

		await refreshBtn.click();
		expect(mockInvalidateAll).toHaveBeenCalledTimes(1);
	});

	it('attaches [[ knowledge link autocomplete to the renewal receipt notes textarea', async () => {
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
			render(ReceiveRenewalForm, {
				authorization: { ...authorization, notes: '' },
				facilities,
				insurances
			});

			const notes = page.getByLabelText('Notes');
			await notes.click();
			await userEvent.type(notes, 'Renewal per [[[[Pri');

			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.toBeVisible();
			await userEvent.keyboard('{Enter}');
			await expect.element(notes).toHaveValue('Renewal per [[Prior Authorization]]');
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
