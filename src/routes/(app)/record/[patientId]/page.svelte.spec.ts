import { page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { SubmitFunction } from '@sveltejs/kit';
import type { PageData } from './$types';
import '../../../layout.css';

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
				action: new URL(form.action || 'http://localhost/?/createDenial'),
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

import RecordPage from './+page.svelte';
import { invalidateAll } from '$app/navigation';

const patient = {
	id: 10,
	first_name: 'Ada',
	last_name: 'Lovelace',
	date_of_birth: '1990-01-01',
	note: null,
	created_at: '2024-01-01T00:00:00Z'
};

const openDenial = {
	id: 4,
	patient_id: 10,
	service_start_date: '2024-04-01',
	service_end_date: null,
	billed_amount: 100,
	paid_amount: 0,
	is_closed: false,
	follow_up_date: null,
	created_at: '2024-01-01T00:00:00Z',
	updated_at: '2024-01-01T00:00:00Z',
	insurances: [],
	labels: [],
	notes: []
};

const closedDenial = {
	id: 3,
	patient_id: 10,
	service_start_date: '2024-03-01',
	service_end_date: null,
	billed_amount: 80,
	paid_amount: 40,
	is_closed: true,
	follow_up_date: null,
	created_at: '2024-01-01T00:00:00Z',
	updated_at: '2024-01-01T00:00:00Z',
	insurances: [],
	labels: [],
	notes: [
		{
			id: 9,
			note: 'Paid in full',
			created_at: '2024-03-02T00:00:00Z',
			created_by: 'admin'
		}
	]
};

function renderPage(data: {
	failedQueries: string[];
	denials: unknown[];
	effectivePermissions?: Record<string, boolean>;
}) {
	render(RecordPage, {
		data: {
			patient,
			denials: data.denials,
			allInsurances: [],
			allLabels: [],
			patientFiles: [],
			effectivePermissions: data.effectivePermissions ?? {},
			failedQueries: data.failedQueries
		} as unknown as PageData
	});
}

beforeEach(() => {
	vi.mocked(invalidateAll).mockClear();
	harness.submitCount = 0;
});

describe('Patient record page', () => {
	it('shows a claims error instead of an empty list when the denials query failed', async () => {
		renderPage({ failedQueries: ['denials'], denials: [] });

		await expect.element(page.getByRole('alert')).toHaveTextContent("Couldn't load claims.");
		await expect
			.element(page.getByText('No open claims.', { exact: true }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByText('No open claims match your filters.'))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByText('No closed claims.', { exact: true }))
			.not.toBeInTheDocument();

		await page.getByRole('button', { name: 'Retry' }).click();
		expect(invalidateAll).toHaveBeenCalledTimes(1);

		await page.getByRole('button', { name: /Closed Claims/ }).click();
		await expect
			.element(page.getByText('No closed claims.', { exact: true }))
			.not.toBeInTheDocument();
		await expect.element(page.getByText("Couldn't load claims.").first()).toBeInTheDocument();
	});

	it('shows an empty claims list when the denials query succeeded with no rows', async () => {
		renderPage({ failedQueries: [], denials: [] });

		await expect.element(page.getByText('No open claims.', { exact: true })).toBeInTheDocument();
		await expect.element(page.getByText("Couldn't load claims.")).not.toBeInTheDocument();
		await expect.element(page.getByRole('searchbox', { name: 'Search notes' })).toBeInTheDocument();

		await page.getByRole('button', { name: /Closed Claims/ }).click();
		await expect.element(page.getByText('No closed claims.', { exact: true })).toBeInTheDocument();
		await expect
			.element(page.getByText('No closed claims match your filters.'))
			.not.toBeInTheDocument();
	});

	it('shows a filter message for closed claims that do not match the note search', async () => {
		renderPage({ failedQueries: [], denials: [closedDenial] });

		await page.getByRole('searchbox', { name: 'Search notes' }).fill('not-in-the-note');
		await expect
			.element(page.getByText('No closed claims match your filters.'))
			.not.toBeInTheDocument();

		await page.getByRole('button', { name: /Closed Claims/ }).click();
		await expect
			.element(page.getByText('No closed claims match your filters.'))
			.toBeInTheDocument();
		await expect
			.element(page.getByText('No closed claims.', { exact: true }))
			.not.toBeInTheDocument();
	});

	it('shows a notes error instead of an empty note list', async () => {
		renderPage({ failedQueries: ['notes'], denials: [openDenial] });

		await expect.element(page.getByText("Couldn't load notes.")).toBeInTheDocument();
		await expect.element(page.getByText('No notes yet.')).not.toBeInTheDocument();
		await expect.element(page.getByText('Notes (0)')).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('heading', { name: 'Notes', exact: true }))
			.toBeInTheDocument();
	});

	it('names only the insurers and files that failed to load', async () => {
		renderPage({ failedQueries: ['insurances', 'files'], denials: [openDenial] });

		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent("Couldn't load insurers and files.");
		await expect.element(page.getByText("Couldn't load claims.")).not.toBeInTheDocument();
		await expect.element(page.getByText("Couldn't load notes.")).not.toBeInTheDocument();
		await expect.element(page.getByText('$100.00')).toBeInTheDocument();
	});

	it('counts the first create denial submit and cancels the second', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'denial.create': true }
		});

		await page.getByRole('button', { name: 'New Denial' }).click();
		const form = document.querySelector('form[action="?/createDenial"]') as HTMLFormElement;
		expect(form).not.toBeNull();
		form.noValidate = true;
		form.requestSubmit();
		form.requestSubmit();

		await expect.poll(() => harness.submitCount).toBe(1);
		const submitBtn = page.getByRole('button', { name: 'Creating…' });
		await expect.element(submitBtn).toBeDisabled();
		await expect.element(submitBtn).toHaveAttribute('aria-busy', 'true');
		expect(form.querySelector('.animate-spin')).not.toBeNull();
		const cancel = Array.from(form.querySelectorAll('button')).find(
			(button) => button.textContent?.trim() === 'Cancel'
		) as HTMLButtonElement;
		expect(cancel.disabled).toBe(false);
	});

	it('does not show a Closed checkbox on the new denial form', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'denial.create': true }
		});

		await page.getByRole('button', { name: 'New Denial' }).click();
		await expect.element(page.getByRole('checkbox', { name: 'Closed' })).not.toBeInTheDocument();
	});

	it('opens the patient actions menu from the keyboard without a focus ring and stacks above page content', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.update': true }
		});

		const trigger = page.getByRole('button', { name: 'Patient actions' });
		await expect.element(trigger).toHaveAttribute('aria-haspopup', 'menu');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');
		(trigger.element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');

		await expect.element(page.getByRole('menu')).toBeVisible();
		const menuEl = document.querySelector('[role="menu"]') as HTMLElement | null;
		expect(menuEl).not.toBeNull();
		await expect.poll(() => document.activeElement).toBe(menuEl);
		expect(menuEl!.getAttribute('tabindex')).not.toBeNull();
		expect(menuEl!.matches(':focus-visible')).toBe(true);
		expect(getComputedStyle(menuEl!).outlineStyle).toBe('none');
		expect(menuEl!.classList.contains('z-50')).toBe(true);
		const positioner = menuEl!.parentElement as HTMLElement | null;
		expect(positioner).not.toBeNull();
		expect(positioner!.getAttribute('data-part')).toBe('positioner');
		await expect.poll(() => getComputedStyle(positioner!).zIndex).toBe('50');
	});
});
