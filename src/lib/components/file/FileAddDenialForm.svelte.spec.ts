import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import FileAddDenialForm from './FileAddDenialForm.svelte';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const onSubmit = (event: Event) => event.preventDefault();
		form.addEventListener('submit', onSubmit);
		return {
			destroy() {
				form.removeEventListener('submit', onSubmit);
			}
		};
	}
}));

vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('$lib/toast', () => ({
	toastSuccess: vi.fn(),
	toastError: vi.fn()
}));

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(async (input) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

		if (url.startsWith('/api/v1/patients?q=')) {
			return new Response(
				JSON.stringify({
					patients: [{ id: 10, first_name: 'Jane', last_name: 'Smith', date_of_birth: '1980-01-01' }]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
		if (url.startsWith('/api/v1/patients/10/denials')) {
			return new Response(
				JSON.stringify({
					denials: [{ id: 55, service_start_date: '2026-10-01', service_end_date: null, is_closed: false }]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
		if (url === '/api/v1/knowledge/suggestions') {
			return new Response(
				JSON.stringify({
					suggestions: [
						{ title: 'Aetna Appeals', slug: 'aetna-appeals', path: '/knowledge/aetna-appeals' }
					]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
		return new Response('{}', { status: 404 });
	});
});

afterEach(() => {
	fetchSpy.mockRestore();
});

describe('FileAddDenialForm.svelte', () => {
	it('attaches [[ knowledge autocomplete to both initial denial note and existing-denial add-note forms', async () => {
		render(FileAddDenialForm, {
			fileName: '2026/12/30/123_eob.pdf',
			canCreateDenial: true,
			canCreatePatient: false,
			canCreateNote: true,
			canReadKnowledge: true
		});

		await page.getByRole('button', { name: '+ Add Denial or Note' }).click();
		const searchInput = page.getByPlaceholder('e.g. Smith or 1990-01-01');
		await searchInput.fill('Smith');

		await expect.element(page.getByRole('button', { name: /Smith, Jane/ })).toBeVisible();
		await page.getByRole('button', { name: /Smith, Jane/ }).click();

		// 1. Initial denial note textarea
		const initialNote = page.getByLabelText('Note *');
		await initialNote.click();
		await userEvent.type(initialNote, 'Check [[[[Ae');
		await expect
			.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
			.toBeVisible();
		await userEvent.keyboard('{Enter}');
		await expect.element(initialNote).toHaveValue('Check [[Aetna Appeals]]');

		// 2. Existing denial add-note textarea
		await page.getByRole('button', { name: 'Add note', exact: true }).click();
		const existingNote = page.getByLabelText('Note *');
		await existingNote.click();
		await userEvent.type(existingNote, 'Follow [[[[Ae');
		await expect
			.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
			.toBeVisible();
		await userEvent.keyboard('{Enter}');
		await expect.element(existingNote).toHaveValue('Follow [[Aetna Appeals]]');
	});

	it('does not fetch knowledge suggestions when canReadKnowledge is false', async () => {
		render(FileAddDenialForm, {
			fileName: '2026/12/30/123_eob.pdf',
			canCreateDenial: true,
			canCreatePatient: false,
			canCreateNote: true,
			canReadKnowledge: false
		});

		await page.getByRole('button', { name: '+ Add Denial or Note' }).click();
		await page.getByPlaceholder('e.g. Smith or 1990-01-01').fill('Smith');
		await page.getByRole('button', { name: /Smith, Jane/ }).click();

		const initialNote = page.getByLabelText('Note *');
		await initialNote.click();
		await userEvent.type(initialNote, 'Literal [[[[Ae');

		await new Promise((r) => setTimeout(r, 220));
		const kbCalls = fetchSpy.mock.calls.filter(
			(call: unknown[]) => call[0] === '/api/v1/knowledge/suggestions'
		);
		expect(kbCalls).toHaveLength(0);
	});
});
