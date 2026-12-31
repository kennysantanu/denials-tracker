import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ActionResult, BeforeNavigate, SubmitFunction } from '@sveltejs/kit';
import '../../../routes/layout.css';

const app = vi.hoisted(() => ({
	applyAction: vi.fn(),
	guards: [] as ((navigation: BeforeNavigate) => void)[],
	/** Submissions that reached the network, with a way to answer each. */
	sent: [] as { action: string; data: FormData; answer: (result: unknown) => Promise<void> }[]
}));

vi.mock('$app/forms', () => ({
	applyAction: (result: ActionResult) => app.applyAction(result),
	enhance: (form: HTMLFormElement, submit: SubmitFunction) => {
		const handler = async (event: SubmitEvent) => {
			event.preventDefault();
			const submitter = event.submitter as HTMLButtonElement | null;
			const action = new URL(submitter?.formAction ?? form.action);
			const data = new FormData(form);
			let cancelled = false;
			const settle = await submit({
				action,
				formData: data,
				formElement: form,
				controller: new AbortController(),
				submitter,
				cancel: () => (cancelled = true)
			});
			if (cancelled || !settle) return;
			app.sent.push({
				action: action.search,
				data,
				answer: async (result) => {
					await settle({
						action,
						formData: data,
						formElement: form,
						result: result as ActionResult,
						update: async () => {
							throw new Error('the default update must not run');
						}
					});
				}
			});
		};
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({
	beforeNavigate: (callback: (navigation: BeforeNavigate) => void) => app.guards.push(callback)
}));

import KnowledgeEditor from './KnowledgeEditor.svelte';

const TOKEN = '2026-12-30T12:00:00.000001Z';
const LATEST_TOKEN = '2026-12-30T13:00:00.000002Z';
const BODY = 'one\n\ntwo\n\nthree\n';
const saved = { title: 'Guide', body_markdown: BODY, tags: ['aetna'], updated_at: TOKEN };

const title = page.getByRole('textbox', { name: /Title/ });
const body = page.getByLabelText(/Body \(Markdown\)/);
const status = page.getByTestId('kb-editor-status');
const save = page.getByRole('button', { name: 'Save changes' });
const bodyField = () => body.element() as HTMLTextAreaElement;
const token = () =>
	document.querySelector<HTMLInputElement>('input[name="expected_updated_at"]')?.value;

let confirmLeave: ReturnType<typeof vi.spyOn>;

function openEditor(props: Record<string, unknown> = {}) {
	return render(KnowledgeEditor, {
		mode: 'edit' as const,
		saved,
		initialTitle: saved.title,
		initialBody: saved.body_markdown,
		initialTags: 'aetna',
		expectedUpdatedAt: TOKEN,
		cancelHref: '/knowledge/guide',
		...props
	});
}

function leave(type: 'link' | 'leave' = 'link'): boolean {
	const cancel = vi.fn();
	app.guards.at(-1)?.({ type, cancel } as unknown as BeforeNavigate);
	return cancel.mock.calls.length === 0;
}

function conflict(latest: object | null) {
	return {
		type: 'failure',
		status: 409,
		data: {
			code: 'version_conflict',
			error: 'Changed.',
			fields: [],
			current_updated_at: LATEST_TOKEN,
			canonical_path: '/knowledge/guide',
			latest
		}
	};
}

beforeEach(async () => {
	await page.viewport(1280, 900);
	app.sent.length = 0;
	app.guards.length = 0;
	app.applyAction.mockReset().mockResolvedValue(undefined);
	confirmLeave = vi.spyOn(window, 'confirm').mockReturnValue(false);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await page.viewport(414, 896);
});

describe('KnowledgeEditor.svelte edit session', () => {
	it('tracks unsaved changes and guards navigation, reload, and tab close', async () => {
		openEditor();
		expect(leave()).toBe(true);
		await expect.element(status).not.toHaveTextContent('Unsaved changes');

		await title.fill('Guide v2');
		await expect.element(status).toHaveTextContent('Unsaved changes');
		expect(leave()).toBe(false);
		expect(confirmLeave).toHaveBeenCalledTimes(1);
		expect(leave('leave')).toBe(false);
		expect(confirmLeave).toHaveBeenCalledTimes(1);
		confirmLeave.mockReturnValue(true);
		expect(leave()).toBe(true);

		await title.fill('Guide');
		await expect.element(status).not.toHaveTextContent('Unsaved changes');
	});

	it('previews without disturbing the draft, restores focus, and marks later edits stale', async () => {
		openEditor();
		await title.fill('Guide v2');
		await page.getByRole('button', { name: 'Preview' }).click();
		expect(app.sent[0].action).toBe('?/preview');
		await title.fill('Guide v3');
		// Marked as disabled for assistive technology, so press it directly.
		(page.getByRole('button', { name: 'Preview' }).element() as HTMLElement).click();
		expect(app.sent).toHaveLength(1);

		await app.sent[0].answer({
			type: 'success',
			status: 200,
			data: { preview: { title: 'Guide v2', tags: [], html: '<p>Rendered</p>' } }
		});
		await expect.element(page.getByTestId('kb-preview')).toHaveTextContent('Rendered');
		await expect.element(title).toHaveValue('Guide v3');
		await expect.element(page.getByTestId('kb-preview-stale')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Refresh preview' })).toBeVisible();
		await expect.element(status).toHaveTextContent('Unsaved changes');
	});

	it('saves once with the keyboard and lets only the confirmed redirect through', async () => {
		openEditor();
		await body.fill('changed');
		await userEvent.keyboard('{Control>}s{/Control}');
		await userEvent.keyboard('{Control>}s{/Control}');
		expect(app.sent.map(({ action }) => action)).toEqual(['?/save']);
		expect(app.sent[0].data.get('body_markdown')).toBe('changed');
		expect(leave()).toBe(false);

		app.applyAction.mockImplementation(async () => expect(leave()).toBe(true));
		await app.sent[0].answer({ type: 'redirect', status: 303, location: '/knowledge/guide' });
		expect(app.applyAction).toHaveBeenCalledTimes(1);
		// The bypass ends with the redirect, so a failed one leaves the draft guarded.
		expect(leave()).toBe(false);
	});

	it.each([
		[
			'an expired session',
			{ type: 'redirect', status: 303, location: '/signin?redirectTo=x' },
			'Your session has ended'
		],
		['a lost connection', { type: 'error', error: new Error('raw') }, 'could not be confirmed'],
		['lost permission', { type: 'error', status: 403, error: { message: 'raw' } }, 'permission']
	])('keeps the draft in place after %s', async (_name, result, message) => {
		openEditor();
		await body.fill('changed');
		await save.click();
		await app.sent[0].answer(result);
		await expect.element(page.getByTestId('kb-form-error')).toHaveTextContent(message);
		await expect.element(page.getByTestId('kb-form-error')).not.toHaveTextContent('raw');
		await expect.element(page.getByTestId('kb-form-error')).toHaveFocus();
		await expect.element(body).toHaveValue('changed');
		expect(app.applyAction).not.toHaveBeenCalled();
		expect(leave()).toBe(false);
	});

	it('links errors to their fields and opens the PHI notice', async () => {
		openEditor();
		await body.fill('changed');
		await save.click();
		await app.sent[0].answer({
			type: 'failure',
			status: 400,
			data: {
				code: 'phi_lint_failed',
				error: 'Not allowed.',
				fields: [
					{ field: 'tags.1', code: 'invalid', message: 'Too long' },
					{ field: 'body', code: 'ssn' }
				]
			}
		});
		await expect
			.element(page.getByText('Do not enter patient names', { exact: false }))
			.toBeVisible();
		await expect.element(page.getByText('Tag 2: Too long')).toBeVisible();
		await expect.element(body).toHaveAttribute('aria-invalid', 'true');
		expect(bodyField().getAttribute('aria-describedby')).toContain('kb-body-error');
		await page.getByRole('link', { name: 'Go to body' }).click();
		await expect.element(body).toHaveFocus();
	});

	it('commits, edits, and preserves tags in the submitted field', async () => {
		const invalid = 'x'.repeat(60);
		openEditor({ initialTags: `aetna, ${invalid}` });
		const tags = page.getByRole('combobox', { name: /Tags/ });
		await expect.element(page.getByText(`Not usable as a tag: ${invalid}`)).toBeVisible();
		await expect.element(tags).toHaveValue(`aetna, ${invalid}`);
		await tags.fill('Aetna, Appeals');
		await userEvent.keyboard('{Enter}');
		await expect.element(tags).toHaveValue('aetna, appeals, ');
		expect(app.sent).toHaveLength(0);
		await page.getByRole('button', { name: 'Edit tag aetna' }).click();
		await expect.element(tags).toHaveValue('appeals, aetna');
		await userEvent.keyboard('payer');
		await expect.element(tags).toHaveValue('appeals, payer');
	});
});

describe('KnowledgeEditor.svelte formatting and keys', () => {
	it('formats the selection and supports undo', async () => {
		openEditor({ initialBody: 'word' });
		await body.click();
		bodyField().setSelectionRange(0, 4);
		await page.getByRole('button', { name: 'Bold' }).click();
		await expect.element(body).toHaveValue('**word**');
		await expect.element(body).toHaveFocus();
		expect([bodyField().selectionStart, bodyField().selectionEnd]).toEqual([2, 6]);
		document.execCommand('undo');
		await expect.element(body).toHaveValue('word');
	});

	it('indents with Tab, and leaves the field after Escape until the next edit', async () => {
		openEditor({ initialBody: '' });
		await body.click();
		await userEvent.keyboard('{Tab}');
		await expect.element(body).toHaveValue('  ');
		await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
		await expect.element(body).toHaveValue('');

		await userEvent.keyboard('{Escape}a{Tab}');
		await expect.element(body).toHaveValue('a  ');
		await expect.element(body).toHaveFocus();
		await userEvent.keyboard('{Escape}{Tab}');
		await expect.element(body).toHaveValue('a  ');
		await expect.element(body).not.toHaveFocus();
	});

	it('gives page suggestions first use of Escape and Tab', async () => {
		vi.spyOn(window, 'fetch').mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						suggestions: [{ title: 'Guide', slug: 'guide', path: '/knowledge/guide' }]
					}),
					{ status: 200 }
				)
		);
		const menu = page.getByRole('listbox', { name: 'Knowledge Base page suggestions' });
		openEditor({ initialBody: '' });
		await body.click();
		await userEvent.keyboard('[[[[Gu');
		await expect.element(menu).toBeVisible();
		// Escape closes the menu only, so the next Tab still indents.
		await userEvent.keyboard('{Escape}');
		await expect.element(menu).not.toBeInTheDocument();
		await userEvent.keyboard('{Tab}');
		await expect.element(body).toHaveValue('[[Gu  ');

		await body.fill('');
		await userEvent.keyboard('[[[[Gu');
		await expect.element(menu).toBeVisible();
		await userEvent.keyboard('{Tab}');
		await expect.element(menu).not.toBeInTheDocument();
		await expect.element(body).toHaveValue('[[Gu');
		await expect.element(body).not.toHaveFocus();
	});

	it('cancels page suggestions with Escape while they load, and Tab still indents', async () => {
		let signal: AbortSignal | null | undefined;
		let respond = (_response: Response) => {};
		const fetchSpy = vi
			.spyOn(window, 'fetch')
			.mockImplementation(async () => Response.json({ suggestions: [] }))
			.mockImplementationOnce((_input, init) => {
				signal = init?.signal;
				return new Promise((resolve) => (respond = resolve));
			});
		openEditor({ initialBody: '' });
		await body.click();
		await userEvent.keyboard('[[[[Gu');
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
		expect(signal?.aborted).toBe(false);

		await userEvent.keyboard('{Escape}');
		expect(signal?.aborted).toBe(true);
		await userEvent.keyboard('{Tab}');
		await expect.element(body).toHaveValue('[[Gu  ');
		await expect.element(body).toHaveFocus();
		// Indenting starts a search of its own; the cancelled one must stay silent.
		respond(
			Response.json({ suggestions: [{ title: 'Guide', slug: 'guide', path: '/knowledge/guide' }] })
		);
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
		await expect
			.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
			.not.toBeInTheDocument();
	});

	it('switches between editing and preview on narrow screens', async () => {
		await page.viewport(390, 844);
		openEditor();
		await expect.element(body).toBeVisible();
		await page.getByRole('tab', { name: 'Preview' }).click();
		await expect.element(body).not.toBeVisible();
		await userEvent.keyboard('{ArrowLeft}');
		await expect.element(page.getByRole('tab', { name: 'Edit' })).toHaveFocus();
		await expect.element(body).toBeVisible();
	});
});

describe('KnowledgeEditor.svelte conflict review', () => {
	const latest = {
		title: 'Guide',
		body_markdown: 'one\n\ntwo\n\nTHREE\n',
		tags: ['aetna', 'new'],
		path: '/knowledge/guide',
		updated_at: LATEST_TOKEN
	};
	const accept = page.getByRole('button', { name: 'Use combined version' });

	async function submitStale(text: string, answer: object | null) {
		await body.fill(text);
		await save.click();
		await app.sent[0].answer(conflict(answer));
		await expect.element(page.getByTestId('kb-version-conflict')).toBeVisible();
	}

	it('combines separate edits and advances the version only on acceptance', async () => {
		openEditor();
		await submitStale('ONE\n\ntwo\n\nthree\n', latest);
		expect(token()).toBe(TOKEN);
		await expect.element(body).toHaveValue('ONE\n\ntwo\n\nthree\n');

		await accept.click();
		await expect.element(body).toHaveValue('ONE\n\ntwo\n\nTHREE\n');
		await expect.element(page.getByRole('combobox', { name: /Tags/ })).toHaveValue('aetna, new');
		expect(token()).toBe(LATEST_TOKEN);
		await expect.element(status).toHaveTextContent('Unsaved changes');
		expect(app.sent).toHaveLength(1);

		// A second race follows the same path from the newly accepted base.
		await save.click();
		expect(app.sent[1].data.get('expected_updated_at')).toBe(LATEST_TOKEN);
		await app.sent[1].answer(
			conflict({ ...latest, body_markdown: 'one\n\nTWO\n\nTHREE\n', updated_at: TOKEN })
		);
		await accept.click();
		await expect.element(body).toHaveValue('ONE\n\nTWO\n\nTHREE\n');
	});

	it('requires a choice for each overlap and a new comparison after more edits', async () => {
		openEditor();
		await submitStale('one\n\ntwo\n\nmine\n', latest);
		await expect.element(accept).toBeDisabled();
		await page.getByRole('radio', { name: 'Use the latest text' }).click();
		await expect.element(accept).toBeEnabled();

		await title.fill('Guide v2');
		await expect.element(accept).toBeDisabled();
		await page.getByRole('button', { name: 'Compare again' }).click();
		await page.getByRole('radio', { name: 'Write it myself' }).click();
		await page.getByRole('textbox', { name: 'Text for overlap 1' }).fill('both');
		await accept.click();
		await expect.element(body).toHaveValue('one\n\ntwo\n\nboth\n');
		await expect.element(title).toHaveValue('Guide v2');
	});

	const newer = {
		...latest,
		body_markdown: 'one\n\nTWO\n\nTHREE\n',
		updated_at: '2026-12-30T14:00:00.000003Z'
	};

	it('reviews the newest version when an unchanged draft conflicts again', async () => {
		openEditor();
		await submitStale('ONE\n\ntwo\n\nthree\n', latest);
		await save.click();
		await app.sent[1].answer(conflict(newer));
		await expect.element(page.getByTestId('kb-version-conflict')).toHaveFocus();

		await accept.click();
		await expect.element(body).toHaveValue('ONE\n\nTWO\n\nTHREE\n');
		expect(token()).toBe(newer.updated_at);
	});

	it('asks for the overlap choice again when the saved version moved', async () => {
		openEditor();
		await submitStale('one\n\ntwo\n\nmine\n', latest);
		await page.getByRole('radio', { name: 'Use my text' }).click();
		await expect.element(accept).toBeEnabled();
		await save.click();
		await app.sent[1].answer(conflict({ ...newer, body_markdown: 'one\n\ntwo\n\nnewest\n' }));

		await expect.element(accept).toBeDisabled();
		await page.getByRole('radio', { name: 'Use the latest text' }).click();
		await accept.click();
		await expect.element(body).toHaveValue('one\n\ntwo\n\nnewest\n');
	});

	it('withdraws a manual confirmation when the saved version moved', async () => {
		openEditor({
			initialBody: 'my draft',
			expectedUpdatedAt: '2026-12-30T11:00:00.000000Z',
			formCode: 'version_conflict',
			formError: 'Changed.',
			latest
		});
		const reviewed = page.getByRole('checkbox', { name: /I compared both versions/ });
		await reviewed.click();
		await save.click();
		await app.sent[0].answer(conflict(newer));
		await expect
			.element(page.getByRole('textbox', { name: 'Latest version text' }))
			.toHaveValue(newer.body_markdown);
		await expect.element(reviewed).not.toBeChecked();
		await expect
			.element(page.getByRole('button', { name: 'Continue with my draft' }))
			.toBeDisabled();
	});

	it('keeps the review and its choices when a preview fails', async () => {
		openEditor();
		await submitStale('one\n\ntwo\n\nmine\n', latest);
		await page.getByRole('radio', { name: 'Use the latest text' }).click();
		const preview = page.getByRole('button', { name: 'Preview' });
		await preview.click();
		await app.sent[1].answer({
			type: 'failure',
			status: 400,
			data: {
				code: 'phi_lint_failed',
				error: 'Not allowed.',
				fields: [{ field: 'body_markdown', code: 'ssn' }]
			}
		});
		const formError = page.getByTestId('kb-form-error');
		await expect.element(formError).toHaveTextContent('Not allowed.');
		await expect.element(formError).toHaveFocus();
		await expect.element(body).toHaveAttribute('aria-invalid', 'true');
		await expect.element(page.getByTestId('kb-version-conflict')).toBeVisible();
		await expect.element(accept).toBeEnabled();
		expect(token()).toBe(TOKEN);

		// A preview that works clears the error and still leaves the conflict open.
		await preview.click();
		await app.sent[2].answer({
			type: 'success',
			status: 200,
			data: { preview: { title: 'Guide', tags: [], html: '<p>Rendered</p>' } }
		});
		await expect.element(formError).not.toBeInTheDocument();
		await accept.click();
		await expect.element(body).toHaveValue('one\n\ntwo\n\nTHREE\n');
		await expect.element(page.getByTestId('kb-version-conflict')).not.toBeInTheDocument();
		expect(token()).toBe(LATEST_TOKEN);
	});

	it('asks for a manual review when the original version is unknown', async () => {
		openEditor({
			initialBody: 'my draft',
			expectedUpdatedAt: '2026-12-30T11:00:00.000000Z',
			formCode: 'version_conflict',
			formError: 'Changed.',
			latest
		});
		await expect.element(accept).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('textbox', { name: 'Latest version text' }))
			.toHaveValue(latest.body_markdown);
		const proceed = page.getByRole('button', { name: 'Continue with my draft' });
		await expect.element(proceed).toBeDisabled();
		await body.fill('my draft, edited');
		await page.getByRole('checkbox', { name: /I compared both versions/ }).click();
		await proceed.click();
		await expect.element(body).toHaveValue('my draft, edited');
		expect(token()).toBe(LATEST_TOKEN);
	});
});
