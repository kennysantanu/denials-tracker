import { page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ActionResult, SubmitFunction } from '@sveltejs/kit';

type EnhanceCallback = (opts: {
	result: ActionResult;
	update: (opts?: { reset?: boolean }) => Promise<void>;
}) => void | Promise<void>;

let pendingSubmission: {
	resolve: (result: ActionResult) => Promise<void>;
	formData: FormData;
} | null = null;
let submitCount = 0;

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement, submit?: SubmitFunction) => {
		const onSubmit = async (event: SubmitEvent) => {
			event.preventDefault();
			let cancelled = false;
			const formData = new FormData(form);
			const callback = (await submit?.({
				action: new URL(form.action || 'http://localhost/?/closeDenialAsPaid'),
				formData,
				formElement: form,
				controller: new AbortController(),
				submitter: event.submitter,
				cancel: () => {
					cancelled = true;
				}
			})) as EnhanceCallback | void;

			if (cancelled) return;
			submitCount += 1;

			if (typeof callback === 'function') {
				pendingSubmission = {
					formData,
					resolve: async (result: ActionResult) => {
						pendingSubmission = null;
						await callback({ result, update: async () => {} });
					}
				};
			}
		};

		form.addEventListener('submit', onSubmit);
		return {
			destroy() {
				form.removeEventListener('submit', onSubmit);
			}
		};
	}
}));

vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn().mockResolvedValue(undefined),
	goto: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('$lib/toast', () => ({
	toastSuccess: vi.fn(),
	toastError: vi.fn()
}));

import CloseDenialAsPaidModal from './CloseDenialAsPaidModal.svelte';
import { invalidateAll } from '$app/navigation';
import { toastSuccess } from '$lib/toast';

const baseDenial = {
	id: 42,
	service_start_date: '2024-01-15',
	service_end_date: '2024-01-20',
	billed_amount: 1500.0,
	paid_amount: 750.5,
	follow_up_date: '2024-02-01'
};

beforeEach(() => {
	vi.clearAllMocks();
	pendingSubmission = null;
	submitCount = 0;
});

describe('CloseDenialAsPaidModal.svelte', () => {
	it('prefills from paid_amount when greater than zero and focuses the amount field on open', async () => {
		render(CloseDenialAsPaidModal, {
			denial: baseDenial,
			onclose: vi.fn()
		});

		await expect.element(page.getByRole('heading', { name: 'Close as paid' })).toBeInTheDocument();
		await expect
			.element(page.getByText('01/15/2024 – 01/20/2024 · Billed $1500.00'))
			.toBeInTheDocument();

		const amountInput = page.getByLabelText(/Amount paid/i);
		await expect.element(amountInput).toHaveValue('750.50');
		await expect.element(amountInput).toHaveFocus();
	});

	it('prefills from billed_amount when paid_amount is null and leaves empty for stored zero', async () => {
		const first = render(CloseDenialAsPaidModal, {
			denial: { ...baseDenial, paid_amount: null, billed_amount: 420 },
			onclose: vi.fn()
		});
		await expect.element(page.getByLabelText(/Amount paid/i)).toHaveValue('420.00');
		first.unmount();

		const second = render(CloseDenialAsPaidModal, {
			denial: { ...baseDenial, paid_amount: 0, billed_amount: 420 },
			onclose: vi.fn()
		});
		await expect.element(page.getByLabelText(/Amount paid/i)).toHaveValue('');
		second.unmount();

		render(CloseDenialAsPaidModal, {
			denial: { ...baseDenial, paid_amount: null, billed_amount: 0 },
			onclose: vi.fn()
		});
		await expect.element(page.getByLabelText(/Amount paid/i)).toHaveValue('');
	});

	it('renders the follow-up clause only when follow_up_date exists', async () => {
		const withFollowUp = render(CloseDenialAsPaidModal, {
			denial: baseDenial,
			onclose: vi.fn()
		});
		await expect
			.element(
				page.getByText(
					'This closes the denial, applies the paid label, and clears the follow-up date of 02/01/2024.'
				)
			)
			.toBeInTheDocument();
		withFollowUp.unmount();

		render(CloseDenialAsPaidModal, {
			denial: { ...baseDenial, follow_up_date: null },
			onclose: vi.fn()
		});
		await expect
			.element(page.getByText('This closes the denial and applies the paid label.'))
			.toBeInTheDocument();
		await expect.element(page.getByText(/clears the follow-up date/)).not.toBeInTheDocument();
	});

	it('supports dismissal via X, Cancel, Escape, and backdrop click', async () => {
		const onclose = vi.fn();
		const { container } = render(CloseDenialAsPaidModal, {
			denial: baseDenial,
			onclose
		});

		await page.getByRole('button', { name: 'Close', exact: true }).click();
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await userEvent.keyboard('{Escape}');

		const backdrop = container.querySelector('.fixed.inset-0') as HTMLElement;
		backdrop.click();

		expect(onclose).toHaveBeenCalledTimes(4);
	});

	it('rejects zero inline without submitting', async () => {
		render(CloseDenialAsPaidModal, {
			denial: { ...baseDenial, paid_amount: null, billed_amount: null },
			onclose: vi.fn()
		});

		await page.getByLabelText(/Amount paid/i).fill('0');
		await page.getByRole('button', { name: 'Close denial' }).click();

		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent('Enter a paid amount greater than zero.');
		expect(submitCount).toBe(0);
	});

	it('submits on Enter in amount field, disables with a spinner while pending, then toasts and notifies on success', async () => {
		const onclose = vi.fn();
		const onsuccess = vi.fn();
		const { container } = render(CloseDenialAsPaidModal, {
			denial: baseDenial,
			onclose,
			onsuccess
		});

		await userEvent.keyboard('{Enter}');
		expect(submitCount).toBe(1);
		expect(pendingSubmission).not.toBeNull();

		const submitBtn = page.getByRole('button', { name: 'Close denial' });
		await expect.element(submitBtn).toBeDisabled();
		expect(container.querySelector('.animate-spin')).not.toBeNull();

		await pendingSubmission!.resolve({ type: 'success', status: 200, data: { success: true } });

		expect(toastSuccess).toHaveBeenCalledWith('Denial closed as paid');
		expect(onsuccess).toHaveBeenCalledWith(42);
	});

	it('preserves inputs and displays inline error on failure', async () => {
		const onclose = vi.fn();
		render(CloseDenialAsPaidModal, {
			denial: baseDenial,
			onclose
		});

		const amountInput = page.getByLabelText(/Amount paid/i);
		const noteInput = page.getByLabelText('Note');
		await amountInput.fill('325.75');
		await noteInput.fill('EOB #5501');
		await page.getByRole('button', { name: 'Close denial' }).click();

		await pendingSubmission!.resolve({
			type: 'failure',
			status: 422,
			data: {
				code: 'paid_label_missing',
				error: 'The Paid label is missing. Ask an administrator to restore it.'
			}
		});

		expect(onclose).not.toHaveBeenCalled();
		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent('The Paid label is missing. Ask an administrator to restore it.');
		await expect.element(amountInput).toHaveValue('325.75');
		await expect.element(noteInput).toHaveValue('EOB #5501');
	});

	it('keeps the modal open, shows inline message, and refreshes on already_closed', async () => {
		const onclose = vi.fn();
		render(CloseDenialAsPaidModal, {
			denial: baseDenial,
			onclose
		});

		await page.getByRole('button', { name: 'Close denial' }).click();
		await pendingSubmission!.resolve({
			type: 'failure',
			status: 409,
			data: {
				code: 'already_closed',
				error: 'This denial is already closed'
			}
		});

		expect(onclose).not.toHaveBeenCalled();
		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent('This denial is already closed');
		expect(invalidateAll).toHaveBeenCalledTimes(1);
	});

	it('traps Tab and Shift+Tab focus inside the modal without reaching elements behind it', async () => {
		const outsideButton = document.createElement('button');
		outsideButton.textContent = 'Outside page action';
		document.body.appendChild(outsideButton);

		try {
			render(CloseDenialAsPaidModal, {
				denial: baseDenial,
				onclose: vi.fn()
			});

			const closeBtn = page.getByRole('button', { name: 'Close', exact: true });
			const amountInput = page.getByLabelText(/Amount paid/i);
			const noteInput = page.getByLabelText('Note');
			const cancelBtn = page.getByRole('button', { name: 'Cancel', exact: true });
			const submitBtn = page.getByRole('button', { name: 'Close denial', exact: true });

			await expect.element(amountInput).toHaveFocus();

			await userEvent.tab();
			await expect.element(noteInput).toHaveFocus();

			await userEvent.tab();
			await expect.element(cancelBtn).toHaveFocus();

			await userEvent.tab();
			await expect.element(submitBtn).toHaveFocus();

			await userEvent.tab();
			await expect.element(closeBtn).toHaveFocus();
			expect(document.activeElement).not.toBe(outsideButton);

			await userEvent.tab({ shift: true });
			await expect.element(submitBtn).toHaveFocus();
			expect(document.activeElement).not.toBe(outsideButton);
		} finally {
			outsideButton.remove();
		}
	});

	it('blocks Escape, Cancel, X, and backdrop dismissal while submitting, and restores dismissal when idle', async () => {
		const onclose = vi.fn();
		const { container } = render(CloseDenialAsPaidModal, {
			denial: baseDenial,
			onclose
		});

		const closeBtn = page.getByRole('button', { name: 'Close', exact: true });
		const cancelBtn = page.getByRole('button', { name: 'Cancel', exact: true });

		await page.getByRole('button', { name: 'Close denial' }).click();
		expect(pendingSubmission).not.toBeNull();

		await expect.element(closeBtn).toBeDisabled();
		await expect.element(cancelBtn).toBeDisabled();

		await userEvent.keyboard('{Escape}');
		const backdrop = container.querySelector('.fixed.inset-0') as HTMLElement;
		backdrop.click();
		(container.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click();

		expect(onclose).not.toHaveBeenCalled();
		expect(container.querySelector('.animate-spin')).not.toBeNull();

		await pendingSubmission!.resolve({
			type: 'failure',
			status: 500,
			data: { code: 'close_failed', error: 'Could not close denial. Please try again.' }
		});

		await expect.element(closeBtn).toBeEnabled();
		await expect.element(cancelBtn).toBeEnabled();

		await userEvent.keyboard('{Escape}');
		await cancelBtn.click();
		expect(onclose).toHaveBeenCalledTimes(2);
	});

	it('supports [[ knowledge autocomplete in the note input and closes suggestions on Escape without dismissing the modal', async () => {
		const fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						suggestions: [
							{
								title: 'Payment Posting',
								slug: 'payment-posting',
								path: '/knowledge/payment-posting'
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
		);
		const onclose = vi.fn();

		try {
			render(CloseDenialAsPaidModal, {
				denial: baseDenial,
				onclose
			});

			const noteInput = page.getByLabelText('Note');
			await noteInput.click();
			await userEvent.type(noteInput, 'Paid per [[[[Pay');

			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.toBeVisible();

			await userEvent.keyboard('{Escape}');
			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.not.toBeInTheDocument();
			expect(onclose).not.toHaveBeenCalled();

			await userEvent.type(noteInput, 'm');
			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.toBeVisible();
			await userEvent.keyboard('{Enter}');
			await expect.element(noteInput).toHaveValue('Paid per [[Payment Posting]]');
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
