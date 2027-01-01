import { page, userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../layout.css';

const app = vi.hoisted(() => ({
	replaceState: vi.fn(),
	afterNavigate: [] as ((navigation: { type: string }) => void)[],
	permissions: { 'knowledge.write': true } as Record<string, boolean>
}));

vi.mock('$app/navigation', () => ({
	replaceState: (...args: unknown[]) => app.replaceState(...args),
	beforeNavigate: vi.fn(),
	afterNavigate: (callback: (navigation: { type: string }) => void) =>
		app.afterNavigate.push(callback)
}));
vi.mock('$app/state', () => ({
	page: { state: {}, data: { effectivePermissions: app.permissions } }
}));

import KnowledgePage from './+page.svelte';
import ReadingPage from './[slug]/+page.svelte';
import HistoryPage from './[slug]/history/+page.svelte';

const UPDATED = '2026-12-30T12:00:00.000000Z';
const listRow = (title: string, tags: string[] = []) => ({
	id: title,
	title,
	path: `/knowledge/${title.toLowerCase()}`,
	tags,
	updated_at: UPDATED,
	excerpt: `About ${title}.`
});

const landing = {
	mode: 'list' as const,
	query: '',
	activeTag: null as string | null,
	cursor: null,
	pages: [listRow('Appeals', ['a', 'b', 'c', 'd'])],
	next_cursor: null,
	recent: [listRow('Recent')],
	sections: [],
	sectionCount: 0,
	tags: [{ tag: 'aetna', page_count: 2 }],
	canManage: true,
	queryError: null
};

/** The pages also receive layout data they do not read. */
function show(data: Record<string, unknown> = {}) {
	return render(KnowledgePage, { data: { ...landing, ...data } } as never);
}

let fetchSpy: ReturnType<typeof vi.spyOn>;
const searchBox = page.getByRole('searchbox', { name: 'Search Knowledge Base' });

beforeEach(async () => {
	await page.viewport(1280, 900);
	app.replaceState.mockReset();
	app.afterNavigate.length = 0;
	fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(async () =>
		Response.json({
			sections: Array.from({ length: 20 }, (_, index) => ({
				citation_id: `c${index}`,
				title: `Result ${index}`,
				heading: 'Deadlines',
				content: 'File on time.',
				updated: UPDATED,
				path: `/knowledge/result-${index}#kb-1`
			}))
		})
	);
});

afterEach(async () => {
	document.body.removeAttribute('style');
	vi.restoreAllMocks();
	await page.viewport(414, 896);
});

describe('/knowledge landing page', () => {
	it('shows browse navigation, excerpts, and a few tags per row', async () => {
		show();
		const rail = page.getByRole('complementary', { name: 'Browse Knowledge Base' });
		await expect.element(rail.getByRole('link', { name: /Recent/ })).toBeVisible();
		await expect.element(rail.getByRole('link', { name: 'Browse all tags' })).toBeVisible();
		await expect.element(rail.getByRole('link', { name: 'Deleted pages' })).toBeVisible();
		await expect.element(page.getByText('About Appeals.')).toBeVisible();
		await expect.element(page.getByText('+1 more')).toBeVisible();
	});

	it('focuses search with the slash key only outside editable controls', async () => {
		show();
		await userEvent.keyboard('/');
		await expect.element(searchBox).toHaveFocus();
		await userEvent.keyboard('/');
		await expect.element(searchBox).toHaveValue('/');
	});

	it('searches while typing, keeps focus, and carries the query into tag links', async () => {
		show({ activeTag: 'aetna' });
		await searchBox.click();
		await userEvent.keyboard('late filing');
		await expect
			.element(page.getByTestId('kb-search-status'))
			.toHaveTextContent('20 matching sections shown');
		await expect
			.element(page.getByTestId('kb-search-status'))
			.toHaveTextContent('Only the first 20 are listed');
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(app.replaceState).toHaveBeenCalledWith('/knowledge?q=late+filing&tag=aetna', {});
		await expect.element(searchBox).toHaveFocus();
		await expect
			.element(page.getByRole('link', { name: 'Remove tag filter aetna' }))
			.toHaveAttribute('href', '/knowledge?q=late+filing');
		await expect
			.element(page.getByRole('link', { name: 'Browse all tags' }))
			.toHaveAttribute('href', '/knowledge/tags?q=late%20filing');
	});

	it('offers a retry after a failure', async () => {
		show();
		fetchSpy.mockRejectedValueOnce(new TypeError('offline'));
		await searchBox.fill('appeal');
		await expect.element(page.getByRole('alert')).toHaveTextContent('could not be reached');
		await page.getByRole('button', { name: 'Try again' }).click();
		await expect.element(page.getByRole('link', { name: /Result 0/ })).toBeVisible();
	});

	it('follows the address bar when Back returns to a typed search', async () => {
		const original = window.location.href;
		show();
		const url = new URL(original);
		url.searchParams.set('q', 'appeal');
		history.replaceState(history.state, '', url);
		try {
			app.afterNavigate.at(-1)?.({ type: 'popstate' });
			await expect.element(searchBox).toHaveValue('appeal');
			await expect.element(page.getByRole('link', { name: /Result 0/ })).toBeVisible();
		} finally {
			history.replaceState(history.state, '', original);
		}
	});

	it('uses disclosures and offers recovery from an empty list on narrow screens', async () => {
		await page.viewport(390, 844);
		// The app shell's main region supplies this padding.
		document.body.style.cssText = 'margin: 0; padding: 1rem;';
		show({ pages: [], recent: [] });
		await expect
			.element(page.getByRole('complementary', { name: 'Browse Knowledge Base' }))
			.not.toBeInTheDocument();
		await page.getByText('Browse tags').last().click();
		await expect.element(page.getByRole('link', { name: 'Browse all tags' })).toBeVisible();
		await expect.element(page.getByRole('link', { name: 'View deleted pages' })).toBeVisible();
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
	});
});

describe('/knowledge/[slug] page', () => {
	const link =
		'<p><a href="/knowledge/new?title=Aetna" rel="noopener noreferrer" class="knowledge-link knowledge-link-missing">Aetna</a></p>';
	const prose = '<p>Style it with class="knowledge-link knowledge-link-missing".</p>';

	it.each([
		['shows', 'a writer and a missing link', true, link, 1],
		['hides', 'a reader', false, link, 0],
		['hides', 'text that only quotes the class', true, prose, 0]
	])('%s the missing-page note for %s', async (_verb, _case, canWrite, renderedHtml, count) => {
		render(ReadingPage, {
			data: {
				page: {
					id: 'p1',
					title: 'Appeals',
					slug: 'appeals',
					path: '/knowledge/appeals',
					tags: [],
					updated_at: UPDATED,
					sections: []
				},
				attribution: { author: 'ana', editor: 'ana', editorDiffers: false },
				renderedHtml,
				canManage: false,
				canWrite
			}
		} as never);
		await expect.element(page.getByRole('article')).toBeVisible();
		expect(page.getByText(/point to pages that do not exist yet/).elements()).toHaveLength(count);
	});
});

describe('/knowledge/[slug]/history page', () => {
	const history = {
		page: {
			id: 'p1',
			title: 'Appeals',
			slug: 'appeals',
			path: '/knowledge/appeals',
			updated_at: UPDATED,
			deleted_at: null as string | null
		},
		revisions: [
			{
				id: 'r1',
				revision_no: 1,
				operation: 'create',
				recorded_at: UPDATED,
				actor: 'ana',
				summary: 'Created the page',
				is_current: true
			}
		],
		next_cursor: null,
		cursor: null,
		selectedRevision: null,
		selectedRevisionHtml: null,
		comparison: null,
		selectedRevisionError: null,
		statusNotice: null
	};
	const dialog = page.getByRole('dialog', { name: 'Delete page' });

	it('asks for the title in a dialog and returns focus when cancelled', async () => {
		render(HistoryPage, { data: history, form: null } as never);
		await page.getByText('Actions').click();
		await page.getByRole('button', { name: 'Delete page' }).click();
		await expect.element(dialog.getByRole('textbox', { name: /Appeals/ })).toBeVisible();
		const form = document.querySelector('dialog form') as HTMLFormElement;
		expect(form.getAttribute('action')).toBe('?/delete');
		expect(Object.fromEntries(new FormData(form))).toEqual({
			expected_updated_at: UPDATED,
			confirm_title: ''
		});
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(document.activeElement?.tagName).toBe('SUMMARY');
	});

	it('reopens the confirmation with the reason and current title after a failure', async () => {
		render(HistoryPage, {
			data: history,
			form: {
				action: 'delete',
				error: 'The title does not match.',
				code: 'validation_error',
				current_title: 'Appeals 2027',
				fields: [{ field: 'confirm_title', code: 'mismatch' }]
			}
		} as never);
		await expect.element(dialog.getByRole('alert')).toHaveTextContent('The title does not match.');
		await expect
			.element(dialog.getByRole('textbox', { name: /Appeals 2027/ }))
			.toHaveAttribute('aria-invalid', 'true');
	});

	it('shows labelled line changes and offers restore only for eligible revisions', async () => {
		const selectedRevision = {
			...history.revisions[0],
			title: 'Appeals',
			tags: [],
			is_deleted: false,
			is_current: false,
			can_restore: true
		};
		const data = {
			...history,
			selectedRevision,
			selectedRevisionHtml: '<p>Old</p>',
			comparison: {
				title: null,
				tags: { removed: [], added: ['new'] },
				body: {
					added: 1,
					removed: 1,
					rows: [
						{ type: 'removed', text: '<b>old</b>' },
						{ type: 'added', text: 'new' }
					]
				},
				fullBodies: null
			}
		};
		const view = render(HistoryPage, { data, form: null } as never);
		await expect.element(page.getByTestId('kb-diff')).toHaveTextContent('Removed: <b>old</b>');
		await expect.element(page.getByTestId('kb-diff')).toHaveTextContent('Added: new');
		const restore = page.getByRole('button', { name: 'Restore this revision' });
		await expect.element(restore).toBeVisible();

		await view.rerender({
			data: { ...data, selectedRevision: { ...selectedRevision, can_restore: false } },
			form: null
		} as never);
		await expect.element(restore).not.toBeInTheDocument();
	});
});
