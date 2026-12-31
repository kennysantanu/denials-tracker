import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import KnowledgeEditor from './KnowledgeEditor.svelte';

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	fetchSpy = vi.spyOn(window, 'fetch');
});

afterEach(() => {
	fetchSpy.mockRestore();
});

describe('KnowledgeEditor.svelte', () => {
	it('renders plain server-rendered form controls, PHI notice, and native preview/save buttons', async () => {
		const { container } = render(KnowledgeEditor, {
			mode: 'edit',
			initialTitle: 'Aetna Appeals',
			initialTags: 'aetna, appeals',
			initialBody: '## Deadlines\n\nSubmit within 180 days.',
			expectedUpdatedAt: '2026-12-30T12:00:00.123456Z',
			cancelHref: '/knowledge/aetna-appeals'
		});

		await expect.element(page.getByTestId('kb-phi-notice')).toHaveTextContent(
			'Operational knowledge only'
		);

		const form = container.querySelector('form[method="POST"]') as HTMLFormElement;
		expect(form).not.toBeNull();
		expect(form.getAttribute('action')).toBe('?/save');

		const versionInput = container.querySelector(
			'input[type="hidden"][name="expected_updated_at"]'
		) as HTMLInputElement;
		expect(versionInput?.value).toBe('2026-12-30T12:00:00.123456Z');

		const previewBtn = page.getByRole('button', { name: 'Preview' });
		const saveBtn = page.getByRole('button', { name: 'Save changes' });
		await expect.element(previewBtn).toHaveAttribute('formaction', '?/preview');
		await expect.element(saveBtn).toHaveAttribute('formaction', '?/save');

		await expect.element(page.getByRole('button', { name: 'Remove tag aetna' })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Remove tag appeals' })).toBeVisible();
	});

	it('enhances tags with suggestions and supports removing pills', async () => {
		fetchSpy.mockResolvedValue(
			new Response(JSON.stringify({ suggestions: [{ tag: 'appeals' }, { tag: 'authorizations' }] }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			})
		);

		render(KnowledgeEditor, {
			mode: 'create',
			initialTitle: 'New Guide',
			initialTags: 'aetna',
			initialBody: 'Body text.'
		});

		const tagsInput = page.getByRole('combobox', { name: /Tags/i });
		await tagsInput.click();
		await userEvent.type(tagsInput, ', app');

		const option = page.getByRole('option', { name: 'appeals' });
		await expect.element(option).toBeVisible();

		await userEvent.keyboard('{Enter}');
		await expect.element(tagsInput).toHaveValue('aetna, appeals');

		await page.getByRole('button', { name: 'Remove tag aetna' }).click();
		await expect.element(tagsInput).toHaveValue('appeals');
	});

	it('supports [[ title autocomplete with keyboard arrows, Enter insertion, and Escape dismissal', async () => {
		fetchSpy.mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						suggestions: [
							{ title: 'Aetna Appeals', slug: 'aetna-appeals', path: '/knowledge/aetna-appeals' },
							{
								title: 'Medicare Timely Filing',
								slug: 'medicare-timely-filing',
								path: '/knowledge/medicare-timely-filing'
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
		);

		render(KnowledgeEditor, {
			mode: 'create',
			initialTitle: 'Workflow',
			initialBody: ''
		});

		const body = page.getByLabelText(/Body \(Markdown\)/i);
		await body.click();
		await userEvent.type(body, 'See [[[[Ae');

		await expect
			.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
			.toBeVisible();

		// Enter during IME composition must be ignored rather than selecting a suggestion.
		const bodyEl = body.element() as HTMLTextAreaElement;
		bodyEl.dispatchEvent(
			new KeyboardEvent('keydown', {
				key: 'Enter',
				isComposing: true,
				bubbles: true,
				cancelable: true
			})
		);
		await expect.element(body).toHaveValue('See [[Ae');
		await expect
			.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
			.toBeVisible();

		await userEvent.keyboard('{ArrowDown}{Enter}');
		await expect.element(body).toHaveValue('See [[Medicare Timely Filing]]');

		await userEvent.type(body, ' and [[[[Ae');
		await expect
			.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
			.toBeVisible();
		await userEvent.keyboard('{Escape}');
		await expect
			.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
			.not.toBeInTheDocument();
	});

	it('renders version_conflict alert while preserving draft, plus server preview and field errors', async () => {
		render(KnowledgeEditor, {
			mode: 'edit',
			initialTitle: 'My Unsaved Draft',
			initialBody: 'Draft body preserved.',
			expectedUpdatedAt: '2026-12-30T10:00:00.000000Z',
			formCode: 'version_conflict',
			formError: 'This page changed since you loaded it.',
			currentUpdatedAt: '2026-12-30T12:00:00.000001Z',
			canonicalPath: '/knowledge/aetna-appeals',
			fieldErrors: [{ field: 'body_markdown', code: 'ssn' }],
			preview: {
				title: 'My Unsaved Draft',
				tags: ['aetna'],
				html: '<section id="kb-11111111-1111-4111-8111-111111111111"><p>Draft body preserved.</p></section>'
			}
		});

		await expect.element(page.getByTestId('kb-version-conflict')).toBeVisible();
		await expect
			.element(page.getByRole('link', { name: 'Reload latest version' }))
			.toHaveAttribute('href', '/knowledge/aetna-appeals/edit');
		await expect.element(page.getByLabelText(/Title/i)).toHaveValue('My Unsaved Draft');
		await expect.element(page.getByLabelText(/Body \(Markdown\)/i)).toHaveValue(
			'Draft body preserved.'
		);
		await expect.element(page.getByText('Remove Social Security numbers before saving.')).toBeVisible();
		await expect.element(page.getByTestId('kb-preview')).toHaveTextContent('Draft body preserved.');
	});
});
