import { page } from 'vitest/browser';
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
		lastUpdate: null as ReturnType<typeof vi.fn> | null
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

const predecessor: AuthorizationDetailItem = {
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
	renewed_from_id: null,
	created_at: '2026-10-01T00:00:00Z',
	updated_at: '2026-12-16T10:00:00.123456+00:00',
	status: 'renewal_due',
	progress: 'not_requested',
	starts_in_future: false,
	is_overdue: true,
	successor_id: null,
	successor_updated_at: null,
	successor_auth_number: null,
	successor_is_closed: null,
	successor_has_activity: null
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
});

describe('ReceiveRenewalForm.svelte', () => {
	it('prefills facility, insurance, member ID, method, notes, leaves new approval fields empty, and explains auto-filling request timestamp', async () => {
		const onCancel = vi.fn();
		const { container } = render(ReceiveRenewalForm, {
			predecessor,
			facilities,
			insurances,
			onCancel
		});

		await expect
			.element(page.getByTestId('receive-current-summary'))
			.toHaveTextContent('000012345');
		await expect.element(page.getByTestId('receive-without-request-notice')).toBeVisible();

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

		// New approval entry fields must start blank
		expect((container.querySelector('input[name="auth_number"]') as HTMLInputElement).value).toBe(
			''
		);
		expect((container.querySelector('input[name="qty"]') as HTMLInputElement).value).toBe('');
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

	it('hides the without-request notice when predecessor is already Requested', async () => {
		render(ReceiveRenewalForm, {
			predecessor: {
				...predecessor,
				renewal_requested_at: '2026-12-10T12:00:00Z',
				progress: 'requested'
			},
			facilities,
			insurances
		});

		await expect
			.element(page.getByTestId('receive-without-request-notice'))
			.not.toBeInTheDocument();
	});

	it('delegates navigation to onSuccess without calling update() when onSuccess is provided', async () => {
		const onSuccess = vi.fn().mockResolvedValue(undefined);
		enhanceState.nextResult = {
			type: 'success',
			data: {
				predecessorId: 30,
				successorId: 91,
				successorAuthNumber: 'AUTH-NEW-91',
				message: 'Renewal received and new authorization created.'
			}
		};

		render(ReceiveRenewalForm, {
			predecessor,
			facilities,
			insurances,
			onSuccess
		});

		await page.getByRole('button', { name: 'Save received renewal' }).click();

		expect(onSuccess).toHaveBeenCalledWith({
			predecessorId: 30,
			successorId: 91,
			successorAuthNumber: 'AUTH-NEW-91',
			message: 'Renewal received and new authorization created.'
		});
		expect(enhanceState.lastUpdate).not.toHaveBeenCalled();
	});

	it('calls update({ reset: false }) on success when no onSuccess callback is provided', async () => {
		enhanceState.nextResult = {
			type: 'success',
			data: {
				predecessorId: 30,
				successorId: 92,
				successorAuthNumber: null,
				message: 'Saved.'
			}
		};

		render(ReceiveRenewalForm, {
			predecessor,
			facilities,
			insurances
		});

		await page.getByRole('button', { name: 'Save received renewal' }).click();

		expect(enhanceState.lastUpdate).toHaveBeenCalledWith({ reset: false });
	});

	it('wires aria-invalid and aria-describedby for field validation errors', async () => {
		const { container } = render(ReceiveRenewalForm, {
			predecessor,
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

	it('renders a Refresh record action on stale_record conflict and refreshes via invalidateAll or onRefresh', async () => {
		enhanceState.nextResult = {
			type: 'failure',
			data: {
				error: 'This authorization changed since you opened it. Refresh and try again.',
				code: 'stale_record'
			}
		};

		render(ReceiveRenewalForm, {
			predecessor,
			facilities,
			insurances
		});

		await page.getByRole('button', { name: 'Save received renewal' }).click();

		await expect
			.element(page.getByTestId('receive-form-error'))
			.toHaveTextContent('This authorization changed since you opened it.');
		const refreshBtn = page.getByTestId('receive-form-refresh');
		await expect.element(refreshBtn).toBeVisible();
		expect(enhanceState.lastUpdate).toHaveBeenCalledWith({ reset: false, invalidateAll: false });

		await refreshBtn.click();
		expect(mockInvalidateAll).toHaveBeenCalledTimes(1);
	});
});
