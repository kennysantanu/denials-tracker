import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { SubmitFunction } from '@sveltejs/kit';
import '../../../routes/layout.css';

const harness = vi.hoisted(() => ({
	submitCount: 0
}));

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement, submit?: SubmitFunction) => {
		const onSubmit = async (event: SubmitEvent) => {
			event.preventDefault();
			let cancelled = false;
			const formData = new FormData(form);
			await submit?.({
				action: new URL(form.action || 'http://localhost/?/updateDenial'),
				formData,
				formElement: form,
				controller: new AbortController(),
				submitter: event.submitter,
				cancel: () => {
					cancelled = true;
				}
			});
			if (cancelled) return;
			harness.submitCount += 1;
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

import DenialEditForm from './DenialEditForm.svelte';

const denial = {
	id: 1,
	patient_id: 10,
	service_start_date: '2024-01-15',
	service_end_date: null,
	billed_amount: 100,
	paid_amount: null,
	is_closed: false,
	follow_up_date: null,
	created_at: '2024-01-01T00:00:00Z',
	updated_at: '2024-01-01T00:00:00Z',
	insurances: [],
	labels: []
};

beforeEach(() => {
	harness.submitCount = 0;
});

describe('DenialEditForm.svelte', () => {
	it('has no Closed checkbox and cancels a second save while the first is in flight', async () => {
		const { container } = render(DenialEditForm, {
			denial: denial as any,
			insurances: [],
			labels: [],
			patientId: 10,
			oncancel: vi.fn()
		});

		await expect
			.element(page.getByRole('checkbox', { name: 'Closed' }))
			.not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();

		const form = container.querySelector('form') as HTMLFormElement;
		form.noValidate = true;
		form.requestSubmit();
		form.requestSubmit();

		await expect.poll(() => harness.submitCount).toBe(1);
		const submitBtn = page.getByRole('button', { name: 'Saving…' });
		await expect.element(submitBtn).toBeDisabled();
		await expect.element(submitBtn).toHaveAttribute('aria-busy', 'true');
		expect(form.querySelector('.animate-spin')).not.toBeNull();
		await expect.element(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
	});
});
