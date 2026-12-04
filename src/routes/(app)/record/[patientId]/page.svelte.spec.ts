import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { PageData } from './$types';
import '../../../layout.css';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const onSubmit = (event: Event) => {
			event.preventDefault();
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

function renderPage(data: { failedQueries: string[]; denials: unknown[] }) {
	render(RecordPage, {
		data: {
			patient,
			denials: data.denials,
			allInsurances: [],
			allLabels: [],
			patientFiles: [],
			effectivePermissions: {},
			failedQueries: data.failedQueries
		} as unknown as PageData
	});
}

beforeEach(() => {
	vi.mocked(invalidateAll).mockClear();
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
});
