import { error as kitError } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeServiceError } from '$lib/server/db/knowledge';

const mocks = vi.hoisted(() => ({
	requirePermission: vi.fn(),
	listKnowledgePages: vi.fn(),
	searchKnowledge: vi.fn(),
	getKnowledgePage: vi.fn(),
	listKnowledgeTags: vi.fn(),
	resolveKnowledgeTitles: vi.fn(),
	canManageKnowledge: vi.fn(),
	listDeletedKnowledgePages: vi.fn(),
	listKnowledgeHistory: vi.fn(),
	getKnowledgeRevision: vi.fn(),
	requireKnowledgeRecoveryAccess: vi.fn(),
	createKnowledgePage: vi.fn(),
	replaceKnowledgePage: vi.fn(),
	deleteKnowledgePage: vi.fn(),
	restoreKnowledgeRevision: vi.fn(),
	suggestKnowledge: vi.fn(),
	canWriteKnowledge: vi.fn(),
	getKnowledgeAttribution: vi.fn(),
	getKnowledgeRecoveryPage: vi.fn(),
	getKnowledgeRevisionActors: vi.fn(),
	getKnowledgeRevisionMetadata: vi.fn()
}));

vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mocks.requirePermission(...args)
}));

vi.mock('$lib/server/knowledge/service', () => ({
	listKnowledgePages: (...args: unknown[]) => mocks.listKnowledgePages(...args),
	searchKnowledge: (...args: unknown[]) => mocks.searchKnowledge(...args),
	getKnowledgePage: (...args: unknown[]) => mocks.getKnowledgePage(...args),
	listKnowledgeTags: (...args: unknown[]) => mocks.listKnowledgeTags(...args),
	resolveKnowledgeTitles: (...args: unknown[]) => mocks.resolveKnowledgeTitles(...args),
	canManageKnowledge: (...args: unknown[]) => mocks.canManageKnowledge(...args),
	listDeletedKnowledgePages: (...args: unknown[]) => mocks.listDeletedKnowledgePages(...args),
	listKnowledgeHistory: (...args: unknown[]) => mocks.listKnowledgeHistory(...args),
	getKnowledgeRevision: (...args: unknown[]) => mocks.getKnowledgeRevision(...args),
	requireKnowledgeRecoveryAccess: (...args: unknown[]) =>
		mocks.requireKnowledgeRecoveryAccess(...args),
	createKnowledgePage: (...args: unknown[]) => mocks.createKnowledgePage(...args),
	replaceKnowledgePage: (...args: unknown[]) => mocks.replaceKnowledgePage(...args),
	deleteKnowledgePage: (...args: unknown[]) => mocks.deleteKnowledgePage(...args),
	restoreKnowledgeRevision: (...args: unknown[]) => mocks.restoreKnowledgeRevision(...args),
	suggestKnowledge: (...args: unknown[]) => mocks.suggestKnowledge(...args),
	canWriteKnowledge: (...args: unknown[]) => mocks.canWriteKnowledge(...args),
	getKnowledgeAttribution: (...args: unknown[]) => mocks.getKnowledgeAttribution(...args),
	getKnowledgeRecoveryPage: (...args: unknown[]) => mocks.getKnowledgeRecoveryPage(...args),
	getKnowledgeRevisionActors: (...args: unknown[]) => mocks.getKnowledgeRevisionActors(...args),
	getKnowledgeRevisionMetadata: (...args: unknown[]) => mocks.getKnowledgeRevisionMetadata(...args)
}));

import { load as loadIndex } from './+page.server';
import { load as loadTags } from './tags/+page.server';
import { load as loadNew, actions as newActions } from './new/+page.server';
import { load as loadView } from './[slug]/+page.server';
import { load as loadEdit, actions as editActions } from './[slug]/edit/+page.server';
import { load as loadPageHistory, actions as historyActions } from './[slug]/history/+page.server';
import { load as loadDeletedHistory } from './history/+page.server';
import { GET as getBrowse } from './_browse/+server';

function makeEvent(
	urlStr: string,
	options: {
		user?: { id: string } | null;
		params?: Record<string, string>;
		formData?: Record<string, string | string[]>;
		method?: string;
		request?: Request;
	} = {}
) {
	const url = new URL(urlStr);
	let request: Request;
	if (options.request) {
		request = options.request;
	} else if (options.formData) {
		const params = new URLSearchParams();
		for (const [k, v] of Object.entries(options.formData)) {
			if (Array.isArray(v)) {
				for (const entry of v) params.append(k, entry);
			} else {
				params.set(k, v);
			}
		}
		request = new Request(url, {
			method: options.method ?? 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: params.toString()
		});
	} else {
		request = new Request(url, { method: options.method ?? 'GET' });
	}
	return {
		url,
		params: options.params ?? {},
		request,
		setHeaders: vi.fn(),
		locals: {
			getUser: vi
				.fn()
				.mockResolvedValue(options.user === undefined ? { id: 'user-1' } : options.user),
			supabase: {}
		}
	} as any;
}

const PAGE_ID = '11111111-1111-4111-8111-111111111111';
const SECTION_ID = '22222222-2222-4222-8222-222222222222';
const REV_ID = '33333333-3333-4333-8333-333333333333';

const SAMPLE_PAGE = {
	id: PAGE_ID,
	title: 'Aetna Appeals',
	title_key: 'aetna appeals',
	slug: 'aetna-appeals',
	body_markdown: '## Filing deadlines\n\nSee [[Medicare Timely Filing]].',
	tags: ['aetna', 'appeals'],
	created_at: '2026-12-30T10:00:00.000000Z',
	updated_at: '2026-12-30T12:00:00.123456Z',
	created_by: 'user-1',
	updated_by: 'user-1',
	deleted_at: null,
	deleted_by: null,
	path: '/knowledge/aetna-appeals',
	sections: [
		{
			id: SECTION_ID,
			ordinal: 0,
			heading: 'Filing deadlines',
			heading_search_text: 'filing deadlines',
			content_markdown: '## Filing deadlines\n\nSee [[Medicare Timely Filing]].'
		}
	]
};

/** Internal identifiers that must never reach page or action data. */
const ACTOR_ID = '77777777-7777-4777-8777-777777777777';

function revisionRow(patch: Record<string, unknown> = {}) {
	return {
		id: REV_ID,
		page_id: PAGE_ID,
		revision_no: 1,
		operation: 'create',
		source: 'ui',
		actor_ref: ACTOR_ID,
		request_id: 'req-secret',
		operation_id: 'op-secret',
		recorded_at: SAMPLE_PAGE.created_at,
		title: SAMPLE_PAGE.title,
		slug: SAMPLE_PAGE.slug,
		tags: SAMPLE_PAGE.tags,
		is_deleted: false,
		restored_from_revision_id: null,
		...patch
	};
}

function recoveryPage(patch: Record<string, unknown> = {}) {
	return {
		id: PAGE_ID,
		title: SAMPLE_PAGE.title,
		path: SAMPLE_PAGE.path,
		updated_at: SAMPLE_PAGE.updated_at,
		deleted_at: null,
		...patch
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.canWriteKnowledge.mockResolvedValue(false);
	mocks.getKnowledgeAttribution.mockResolvedValue({
		author: 'ana',
		editor: 'ana',
		editorDiffers: false
	});
	mocks.getKnowledgeRevisionActors.mockResolvedValue(new Map([[REV_ID, 'ana']]));
	mocks.getKnowledgeRecoveryPage.mockResolvedValue(recoveryPage());
	mocks.getKnowledgeRevisionMetadata.mockResolvedValue({
		id: REV_ID,
		recorded_at: SAMPLE_PAGE.created_at,
		is_deleted: false
	});
	mocks.requirePermission.mockResolvedValue({ allowed: true });
	mocks.requireKnowledgeRecoveryAccess.mockResolvedValue('user-1');
	mocks.listKnowledgeTags.mockResolvedValue({ tags: [{ tag: 'aetna', page_count: 2 }] });
	mocks.canManageKnowledge.mockResolvedValue(false);
	mocks.resolveKnowledgeTitles.mockResolvedValue(Object.create(null));
});

describe('/knowledge index and tags loads', () => {
	it('redirects unauthenticated requests to /signin with redirectTo', async () => {
		await expect(
			loadIndex(makeEvent('http://localhost/knowledge?q=aetna', { user: null }))
		).rejects.toMatchObject({
			status: 303,
			location: '/signin?redirectTo=%2Fknowledge%3Fq%3Daetna'
		});
	});

	it('loads paginated active pages, section search, and short-query validation', async () => {
		mocks.listKnowledgePages.mockResolvedValue({
			pages: [SAMPLE_PAGE],
			next_cursor: 'next-1'
		});
		const listData = (await loadIndex(
			makeEvent('http://localhost/knowledge?tag=Aetna&cursor=cur-0')
		)) as any;
		expect(listData.mode).toBe('list');
		expect(listData.activeTag).toBe('aetna');
		expect(listData.pages).toHaveLength(1);
		expect(listData.next_cursor).toBe('next-1');

		mocks.searchKnowledge.mockResolvedValue({
			sections: [
				{
					citation_id: 'kb:1:2',
					title: 'Aetna Appeals',
					heading: 'Filing deadlines',
					content: '## Filing deadlines\n\nFile **within** 180 days.',
					updated: SAMPLE_PAGE.updated_at,
					path: '/knowledge/aetna-appeals#kb-2'
				}
			],
			count: 1,
			retrieved_at: '2026-12-30T12:00:00Z'
		});
		const searchData = (await loadIndex(
			makeEvent('http://localhost/knowledge?q=CO-197&tag=aetna')
		)) as any;
		expect(searchData.mode).toBe('search');
		expect(searchData.sectionCount).toBe(1);
		expect(searchData.sections[0]).toMatchObject({
			heading: 'Filing deadlines',
			excerpt: 'File within 180 days.'
		});
		expect(searchData.sections[0]).not.toHaveProperty('content');

		const shortData = (await loadIndex(makeEvent('http://localhost/knowledge?q=a'))) as any;
		expect(shortData.queryError).toContain('at least 2 characters');
		expect(mocks.searchKnowledge).toHaveBeenCalledTimes(1);
	});

	it('loads active tags index', async () => {
		const data = (await loadTags(makeEvent('http://localhost/knowledge/tags'))) as any;
		expect(data.tags).toEqual([{ tag: 'aetna', page_count: 2 }]);
	});

	it('finds tags by prefix as limited suggestions and keeps the landing query', async () => {
		mocks.suggestKnowledge.mockResolvedValue({
			kind: 'tag',
			suggestions: Array.from({ length: 10 }, (_, index) => ({ tag: `aet-${index}` }))
		});
		const data = (await loadTags(
			makeEvent('http://localhost/knowledge/tags?prefix=aet&q=appeal')
		)) as any;
		expect(data.suggestions).toHaveLength(10);
		expect(data).toMatchObject({ suggestionLimitReached: true, query: 'appeal', prefix: 'aet' });
		expect(mocks.listKnowledgeTags).not.toHaveBeenCalled();

		const invalid = (await loadTags(
			makeEvent(`http://localhost/knowledge/tags?prefix=${'x'.repeat(60)}`)
		)) as any;
		expect(invalid.prefixError).toBeTruthy();
		expect(mocks.suggestKnowledge).toHaveBeenCalledTimes(1);
	});

	it('serves enriched first-page browse data with one list read and no tag or permission reads', async () => {
		mocks.listKnowledgePages.mockResolvedValue({
			pages: [SAMPLE_PAGE],
			next_cursor: 'next-1',
			recent: [SAMPLE_PAGE],
			excerpts: new Map([[PAGE_ID, 'File within 180 days.']])
		});
		const response = await getBrowse(
			makeEvent('http://localhost/knowledge/_browse?tag=aetna&cursor=ignored&limit=100')
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		const body = await response.json();
		expect(Object.keys(body).sort()).toEqual(['next_cursor', 'pages', 'recent']);
		expect(body.pages[0]).toEqual({
			id: PAGE_ID,
			title: SAMPLE_PAGE.title,
			path: SAMPLE_PAGE.path,
			tags: SAMPLE_PAGE.tags,
			updated_at: SAMPLE_PAGE.updated_at,
			excerpt: 'File within 180 days.'
		});
		expect(mocks.listKnowledgePages).toHaveBeenCalledTimes(1);
		expect(mocks.listKnowledgePages.mock.calls[0][1]).toMatchObject({ tag: 'aetna', limit: 25 });
		expect(mocks.listKnowledgePages.mock.calls[0][1].cursor ?? null).toBeNull();
		expect(mocks.listKnowledgeTags).not.toHaveBeenCalled();
		expect(mocks.canManageKnowledge).not.toHaveBeenCalled();

		mocks.listKnowledgePages.mockRejectedValue(
			new KnowledgeServiceError(403, 'forbidden', 'Denied')
		);
		const denied = await getBrowse(makeEvent('http://localhost/knowledge/_browse'));
		expect(denied.status).toBe(403);
	});
});

describe('/knowledge/new load and actions', () => {
	it('enforces read and write permissions on load', async () => {
		mocks.requirePermission.mockImplementationOnce(async () => ({ allowed: true }));
		mocks.requirePermission.mockImplementationOnce(async () => {
			kitError(403, 'Forbidden: missing permission "knowledge.write"');
		});

		await expect(loadNew(makeEvent('http://localhost/knowledge/new'))).rejects.toMatchObject({
			status: 403
		});
	});

	it('accepts a valid title prefill and drops invalid or patient-identifying ones', async () => {
		const prefill = async (title: string) =>
			(await loadNew(
				makeEvent(`http://localhost/knowledge/new?title=${encodeURIComponent(title)}`)
			)) as any;
		expect(await prefill(' New Guide ')).toEqual({ prefillTitle: 'New Guide', prefillError: null });
		expect(await prefill('')).toEqual({ prefillTitle: null, prefillError: null });
		for (const title of ['x'.repeat(200), 'SSN 123-45-6789']) {
			const data = await prefill(title);
			expect(data.prefillTitle).toBeNull();
			expect(data.prefillError).not.toContain('123');
		}
	});

	it('preview validates, lints, resolves links, and renders without calling createKnowledgePage', async () => {
		mocks.resolveKnowledgeTitles.mockResolvedValue({
			'medicare timely filing': {
				page_id: '99999999-9999-4999-8999-999999999999',
				title: 'Medicare Timely Filing',
				slug: 'medicare-timely-filing',
				path: '/knowledge/medicare-timely-filing'
			}
		});

		const res = (await newActions.preview(
			makeEvent('http://localhost/knowledge/new?/preview', {
				formData: {
					title: 'Aetna Appeals',
					tags: 'Aetna, Appeals',
					body_markdown: '## Deadlines\n\nFollow [[Medicare Timely Filing]].'
				}
			})
		)) as any;

		expect(mocks.createKnowledgePage).not.toHaveBeenCalled();
		expect(res.preview.title).toBe('Aetna Appeals');
		expect(res.preview.tags).toEqual(['aetna', 'appeals']);
		expect(res.preview.html).toContain('href="/knowledge/medicare-timely-filing"');
		expect(res.draft.title).toBe('Aetna Appeals');
	});

	it('preview rejects PHI lint violations without mutating and preserves draft', async () => {
		const res = (await newActions.preview(
			makeEvent('http://localhost/knowledge/new?/preview', {
				formData: {
					title: 'Bad Draft',
					tags: '',
					body_markdown: 'Patient SSN 123-45-6789'
				}
			})
		)) as any;

		expect(res.status).toBe(400);
		expect(res.data.code).toBe('phi_lint_failed');
		expect(res.data.draft.title).toBe('Bad Draft');
		expect(mocks.createKnowledgePage).not.toHaveBeenCalled();
	});

	it('save redirects 303 on create and returns generic 409 on title_reserved', async () => {
		mocks.createKnowledgePage.mockResolvedValueOnce({
			replayed: false,
			operation: 'create',
			page_id: PAGE_ID,
			revision_id: REV_ID,
			revision_no: 1,
			title: 'Aetna Appeals',
			slug: 'aetna-appeals',
			path: '/knowledge/aetna-appeals',
			tags: ['aetna'],
			created_at: SAMPLE_PAGE.created_at,
			updated_at: SAMPLE_PAGE.updated_at
		});

		await expect(
			newActions.save(
				makeEvent('http://localhost/knowledge/new?/save', {
					formData: {
						title: 'Aetna Appeals',
						tags: 'aetna',
						body_markdown: 'Workflow details.'
					}
				})
			)
		).rejects.toMatchObject({ status: 303, location: '/knowledge/aetna-appeals' });

		mocks.createKnowledgePage.mockRejectedValueOnce(
			new KnowledgeServiceError(
				409,
				'title_reserved',
				'This title is reserved. Choose another title or contact a Knowledge Base administrator.',
				{ fields: [{ field: 'title', code: 'title_reserved' }] }
			)
		);
		const conflict = (await newActions.save(
			makeEvent('http://localhost/knowledge/new?/save', {
				formData: {
					title: 'Aetna Appeals',
					tags: 'aetna',
					body_markdown: 'Duplicate title.'
				}
			})
		)) as any;
		expect(conflict.status).toBe(409);
		expect(conflict.data.code).toBe('title_reserved');
		expect(conflict.data.error).toBe(
			'This title is reserved. Choose another title or contact a Knowledge Base administrator.'
		);
		expect(conflict.data.draft.body_markdown).toBe('Duplicate title.');
	});

	it('checks auth and permission before reading the form body and enforces the KB form size cap', async () => {
		const readGuard = vi.fn();
		const makeUnreadRequest = () => {
			const req = new Request('http://localhost/knowledge/new?/save', {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new ReadableStream(
					{
						pull() {
							readGuard();
							throw new Error('body should not be read');
						}
					},
					{ highWaterMark: 0 }
				),
				// @ts-expect-error duplex is required by Node fetch for streaming bodies
				duplex: 'half'
			});
			return req;
		};

		const unauthPreviewReq = makeUnreadRequest();
		await expect(
			newActions.preview(
				makeEvent('http://localhost/knowledge/new?/preview', {
					user: null,
					request: unauthPreviewReq
				})
			)
		).rejects.toMatchObject({ status: 303 });
		const unauthSaveReq = makeUnreadRequest();
		await expect(
			newActions.save(
				makeEvent('http://localhost/knowledge/new?/save', {
					user: null,
					request: unauthSaveReq
				})
			)
		).rejects.toMatchObject({ status: 303 });
		expect(readGuard).not.toHaveBeenCalled();
		expect(unauthPreviewReq.bodyUsed).toBe(false);
		expect(unauthSaveReq.bodyUsed).toBe(false);

		mocks.requirePermission.mockImplementation(async (_event: unknown, key: string) => {
			if (key === 'knowledge.write') {
				kitError(403, 'Forbidden: missing permission "knowledge.write"');
			}
			return { allowed: true };
		});
		const forbiddenSaveReq = makeUnreadRequest();
		await expect(
			newActions.save(
				makeEvent('http://localhost/knowledge/new?/save', {
					request: forbiddenSaveReq
				})
			)
		).rejects.toMatchObject({ status: 403 });
		expect(readGuard).not.toHaveBeenCalled();
		expect(forbiddenSaveReq.bodyUsed).toBe(false);
		expect(mocks.createKnowledgePage).not.toHaveBeenCalled();

		mocks.requirePermission.mockResolvedValue({ allowed: true });
		const oversized = (await newActions.save(
			makeEvent('http://localhost/knowledge/new?/save', {
				request: new Request('http://localhost/knowledge/new?/save', {
					method: 'POST',
					headers: {
						'content-type': 'application/x-www-form-urlencoded',
						'content-length': String(2 * 1024 * 1024)
					},
					body: 'title=Huge&body_markdown=x'
				})
			})
		)) as any;
		expect(oversized.status).toBe(413);
		expect(oversized.data.code).toBe('payload_too_large');
		expect(oversized.data.draft).toBeUndefined();
		expect(mocks.createKnowledgePage).not.toHaveBeenCalled();
	});
});

describe('/knowledge/[slug] view and edit routes', () => {
	it('redirects historical slug on view and renders section anchors with resolved links on canonical slug', async () => {
		mocks.getKnowledgePage.mockResolvedValueOnce({
			page: SAMPLE_PAGE,
			isHistoricalSlug: true
		});
		await expect(
			loadView(
				makeEvent('http://localhost/knowledge/old-slug', {
					params: { slug: 'old-slug' }
				})
			)
		).rejects.toMatchObject({ status: 302, location: '/knowledge/aetna-appeals' });

		mocks.getKnowledgePage.mockResolvedValueOnce({
			page: SAMPLE_PAGE,
			isHistoricalSlug: true
		});
		const postViewData = (await loadView(
			makeEvent('http://localhost/knowledge/old-slug', {
				params: { slug: 'old-slug' },
				method: 'POST'
			})
		)) as any;
		expect(postViewData.page.slug).toBe('aetna-appeals');

		mocks.getKnowledgePage.mockResolvedValueOnce({
			page: SAMPLE_PAGE,
			isHistoricalSlug: false
		});
		mocks.resolveKnowledgeTitles.mockResolvedValueOnce({
			'medicare timely filing': {
				page_id: '99999999-9999-4999-8999-999999999999',
				title: 'Medicare Timely Filing',
				slug: 'medicare-timely-filing',
				path: '/knowledge/medicare-timely-filing'
			}
		});
		mocks.canManageKnowledge.mockResolvedValueOnce(true);

		const viewData = (await loadView(
			makeEvent('http://localhost/knowledge/aetna-appeals', {
				params: { slug: 'aetna-appeals' }
			})
		)) as any;
		expect(viewData.canManage).toBe(true);
		expect(viewData.renderedHtml).toContain(`id="kb-${SECTION_ID}"`);
		expect(viewData.renderedHtml).toContain('href="/knowledge/medicare-timely-filing"');
		expect(viewData.page).not.toHaveProperty('title_key');
		expect(viewData.page).not.toHaveProperty('created_by');
		expect(viewData.page).not.toHaveProperty('updated_by');
		expect(viewData.page).not.toHaveProperty('deleted_by');
		expect(viewData.page).not.toHaveProperty('body_markdown');
	});

	it('offers missing-page links only to writers and sends display labels without actor IDs', async () => {
		mocks.getKnowledgePage.mockResolvedValue({
			page: { ...SAMPLE_PAGE, created_by: ACTOR_ID, updated_by: ACTOR_ID },
			isHistoricalSlug: false
		});
		mocks.getKnowledgeAttribution.mockResolvedValue({
			author: 'ana',
			editor: null,
			editorDiffers: true
		});
		const view = async () =>
			(await loadView(
				makeEvent('http://localhost/knowledge/aetna-appeals', { params: { slug: 'aetna-appeals' } })
			)) as any;

		const reader = await view();
		expect(reader.canWrite).toBe(false);
		expect(reader.renderedHtml).toContain('[[Medicare Timely Filing]]');
		expect(reader.attribution).toEqual({ author: 'ana', editor: null, editorDiffers: true });
		expect(JSON.stringify(reader)).not.toContain(ACTOR_ID);

		mocks.canWriteKnowledge.mockResolvedValue(true);
		const writer = await view();
		expect(writer.renderedHtml).toContain('href="/knowledge/new?title=Medicare%20Timely%20Filing"');
	});

	it('returns the latest page and its token on a stale save, privately and apart from the draft', async () => {
		const conflict = new KnowledgeServiceError(409, 'version_conflict', 'Changed.', {
			current_updated_at: '2026-12-30T15:00:00.000001Z',
			canonical_path: '/knowledge/aetna-appeals'
		});
		const save = () => {
			const event = makeEvent('http://localhost/knowledge/aetna-appeals/edit?/save', {
				params: { slug: 'aetna-appeals' },
				formData: {
					title: 'Mine',
					tags: 'mine',
					body_markdown: 'My text',
					expected_updated_at: SAMPLE_PAGE.updated_at
				}
			});
			return { event, result: editActions.save(event) as Promise<any> };
		};

		mocks.replaceKnowledgePage.mockRejectedValue(conflict);
		mocks.getKnowledgePage.mockResolvedValue({
			page: {
				...SAMPLE_PAGE,
				created_by: ACTOR_ID,
				updated_by: ACTOR_ID,
				updated_at: '2026-12-30T16:00:00.000002Z'
			},
			isHistoricalSlug: false
		});
		const stale = save();
		const data = (await stale.result).data;
		expect(stale.event.setHeaders).toHaveBeenCalledWith({ 'cache-control': 'private, no-store' });
		expect(data.latest).toEqual({
			title: SAMPLE_PAGE.title,
			body_markdown: SAMPLE_PAGE.body_markdown,
			tags: SAMPLE_PAGE.tags,
			path: SAMPLE_PAGE.path,
			updated_at: '2026-12-30T16:00:00.000002Z'
		});
		expect(data.draft).toMatchObject({
			title: 'Mine',
			expected_updated_at: SAMPLE_PAGE.updated_at
		});
		expect(JSON.stringify(data)).not.toContain(ACTOR_ID);

		mocks.getKnowledgePage.mockRejectedValueOnce(
			new KnowledgeServiceError(503, 'service_unavailable', 'Down')
		);
		const unavailable = await save().result;
		expect(unavailable.status).toBe(409);
		expect(unavailable.data).toMatchObject({ code: 'version_conflict', latest: null });

		mocks.getKnowledgePage.mockRejectedValueOnce(
			new KnowledgeServiceError(404, 'not_found', 'Knowledge page not found.')
		);
		const deleted = await save().result;
		expect(deleted.status).toBe(404);
		expect(deleted.data.draft.body_markdown).toBe('My text');
		expect(deleted.data).not.toHaveProperty('latest');

		// Access can be withdrawn between opening the draft and saving it.
		mocks.requirePermission
			.mockResolvedValueOnce({ allowed: true })
			.mockResolvedValueOnce({ allowed: true })
			.mockImplementationOnce(async () => kitError(403, 'Forbidden'));
		await expect(save().result).rejects.toMatchObject({ status: 403 });
	});

	it('redirects historical slug on edit GET only, preserves POST load, and surfaces 409 version_conflict with draft', async () => {
		mocks.getKnowledgePage.mockResolvedValueOnce({
			page: SAMPLE_PAGE,
			isHistoricalSlug: true
		});
		await expect(
			loadEdit(
				makeEvent('http://localhost/knowledge/old-slug/edit', {
					params: { slug: 'old-slug' }
				})
			)
		).rejects.toMatchObject({ status: 302, location: '/knowledge/aetna-appeals/edit' });

		mocks.getKnowledgePage.mockResolvedValueOnce({
			page: SAMPLE_PAGE,
			isHistoricalSlug: true
		});
		const postEditData = (await loadEdit(
			makeEvent('http://localhost/knowledge/old-slug/edit?/save', {
				params: { slug: 'old-slug' },
				method: 'POST'
			})
		)) as any;
		expect(postEditData.page.slug).toBe('aetna-appeals');

		mocks.replaceKnowledgePage.mockRejectedValueOnce(
			new KnowledgeServiceError(
				409,
				'version_conflict',
				'This page changed since you loaded it. Reload and review before saving.',
				{
					current_updated_at: '2026-12-30T15:00:00.000001Z',
					canonical_path: '/knowledge/aetna-appeals'
				}
			)
		);

		const stale = (await editActions.save(
			makeEvent('http://localhost/knowledge/aetna-appeals/edit?/save', {
				params: { slug: 'aetna-appeals' },
				formData: {
					title: 'My Draft Title',
					tags: 'aetna',
					body_markdown: 'Unsaved edits',
					expected_updated_at: SAMPLE_PAGE.updated_at
				}
			})
		)) as any;

		expect(stale.status).toBe(409);
		expect(stale.data.code).toBe('version_conflict');
		expect(stale.data.current_updated_at).toBe('2026-12-30T15:00:00.000001Z');
		expect(stale.data.canonical_path).toBe('/knowledge/aetna-appeals');
		expect(stale.data.draft.body_markdown).toBe('Unsaved edits');
		expect(stale.data.draft.expected_updated_at).toBe(SAMPLE_PAGE.updated_at);
	});

	it('authorizes edit actions before reading the form body and enforces the KB form size cap', async () => {
		const readGuard = vi.fn();
		const makeUnreadRequest = () =>
			new Request('http://localhost/knowledge/aetna-appeals/edit?/save', {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new ReadableStream(
					{
						pull() {
							readGuard();
							throw new Error('body should not be read');
						}
					},
					{ highWaterMark: 0 }
				),
				// @ts-expect-error duplex is required by Node fetch for streaming bodies
				duplex: 'half'
			});

		const unauthEditPreviewReq = makeUnreadRequest();
		await expect(
			editActions.preview(
				makeEvent('http://localhost/knowledge/aetna-appeals/edit?/preview', {
					user: null,
					params: { slug: 'aetna-appeals' },
					request: unauthEditPreviewReq
				})
			)
		).rejects.toMatchObject({ status: 303 });
		const unauthEditSaveReq = makeUnreadRequest();
		await expect(
			editActions.save(
				makeEvent('http://localhost/knowledge/aetna-appeals/edit?/save', {
					user: null,
					params: { slug: 'aetna-appeals' },
					request: unauthEditSaveReq
				})
			)
		).rejects.toMatchObject({ status: 303 });
		expect(readGuard).not.toHaveBeenCalled();
		expect(unauthEditPreviewReq.bodyUsed).toBe(false);
		expect(unauthEditSaveReq.bodyUsed).toBe(false);

		mocks.requirePermission.mockImplementation(async (_event: unknown, key: string) => {
			if (key === 'knowledge.write') {
				kitError(403, 'Forbidden: missing permission "knowledge.write"');
			}
			return { allowed: true };
		});
		const forbiddenEditSaveReq = makeUnreadRequest();
		await expect(
			editActions.save(
				makeEvent('http://localhost/knowledge/aetna-appeals/edit?/save', {
					params: { slug: 'aetna-appeals' },
					request: forbiddenEditSaveReq
				})
			)
		).rejects.toMatchObject({ status: 403 });
		expect(readGuard).not.toHaveBeenCalled();
		expect(forbiddenEditSaveReq.bodyUsed).toBe(false);
		expect(mocks.replaceKnowledgePage).not.toHaveBeenCalled();

		mocks.requirePermission.mockResolvedValue({ allowed: true });
		const oversized = (await editActions.save(
			makeEvent('http://localhost/knowledge/aetna-appeals/edit?/save', {
				params: { slug: 'aetna-appeals' },
				request: new Request('http://localhost/knowledge/aetna-appeals/edit?/save', {
					method: 'POST',
					headers: {
						'content-type': 'application/x-www-form-urlencoded',
						'content-length': String(2 * 1024 * 1024)
					},
					body: 'title=Huge&body_markdown=x'
				})
			})
		)) as any;
		expect(oversized.status).toBe(413);
		expect(oversized.data.code).toBe('payload_too_large');
		expect(oversized.data.draft).toBeUndefined();
		expect(mocks.replaceKnowledgePage).not.toHaveBeenCalled();
	});
});

describe('/knowledge/[slug]/history and /knowledge/history recovery routes', () => {
	it('loads page history, on-demand revision snapshot, and deleted pages list', async () => {
		mocks.listKnowledgeHistory.mockResolvedValue({
			page: SAMPLE_PAGE,
			isHistoricalSlug: false,
			revisions: [
				{
					id: REV_ID,
					page_id: PAGE_ID,
					revision_no: 1,
					operation: 'create',
					source: 'ui',
					actor_ref: 'user-1',
					request_id: 'req-1',
					operation_id: 'op-1',
					recorded_at: SAMPLE_PAGE.created_at,
					title: SAMPLE_PAGE.title,
					slug: SAMPLE_PAGE.slug,
					tags: SAMPLE_PAGE.tags,
					is_deleted: false,
					restored_from_revision_id: null
				}
			],
			next_cursor: null
		});
		mocks.getKnowledgeRevision.mockResolvedValue({
			id: REV_ID,
			page_id: PAGE_ID,
			revision_no: 1,
			operation: 'create',
			source: 'ui',
			actor_ref: 'user-1',
			request_id: 'req-1',
			operation_id: 'op-1',
			recorded_at: SAMPLE_PAGE.created_at,
			title: SAMPLE_PAGE.title,
			slug: SAMPLE_PAGE.slug,
			body_markdown: 'Snapshot body.\n\n| Col | Val |\n| --- | --- |\n| A | 1 |',
			tags: SAMPLE_PAGE.tags,
			is_deleted: false,
			section_manifest: [],
			restored_from_revision_id: null
		});

		const historyData = (await loadPageHistory(
			makeEvent(`http://localhost/knowledge/aetna-appeals/history?revision=${REV_ID}`, {
				params: { slug: 'aetna-appeals' }
			})
		)) as any;

		expect(historyData.revisions).toHaveLength(1);
		expect(historyData.selectedRevision?.id).toBe(REV_ID);
		expect(historyData.selectedRevisionHtml).toContain('Snapshot body.');
		expect(historyData.selectedRevisionHtml).toContain('<table>');
		expect(historyData.selectedRevisionHtml).toContain('<td>A</td>');

		mocks.listDeletedKnowledgePages.mockResolvedValue({
			pages: [{ ...SAMPLE_PAGE, deleted_at: '2026-12-30T16:00:00.000000Z' }],
			next_cursor: null
		});
		const deletedData = (await loadDeletedHistory(
			makeEvent('http://localhost/knowledge/history')
		)) as any;
		expect(deletedData.pages).toHaveLength(1);
	});

	it('redirects historical slug on history GET only and keeps POST-driven load intact', async () => {
		mocks.listKnowledgeHistory.mockResolvedValueOnce({
			page: SAMPLE_PAGE,
			isHistoricalSlug: true,
			revisions: [],
			next_cursor: null
		});
		await expect(
			loadPageHistory(
				makeEvent(`http://localhost/knowledge/old-slug/history?revision=${REV_ID}`, {
					params: { slug: 'old-slug' }
				})
			)
		).rejects.toMatchObject({
			status: 302,
			location: `/knowledge/aetna-appeals/history?revision=${REV_ID}`
		});

		mocks.listKnowledgeHistory.mockResolvedValueOnce({
			page: SAMPLE_PAGE,
			isHistoricalSlug: true,
			revisions: [],
			next_cursor: null
		});
		const postHistoryData = (await loadPageHistory(
			makeEvent('http://localhost/knowledge/old-slug/history?/delete', {
				params: { slug: 'old-slug' },
				method: 'POST'
			})
		)) as any;
		expect(postHistoryData.page.slug).toBe('aetna-appeals');
		expect(postHistoryData.revisions).toEqual([]);
	});

	it('projects history with actor labels, the current marker, and a bounded comparison', async () => {
		const current = revisionRow({
			id: '55555555-5555-4555-8555-555555555555',
			revision_no: 3,
			operation: 'update',
			source: 'ai',
			title: 'Aetna Appeals Guide',
			recorded_at: SAMPLE_PAGE.updated_at
		});
		const imported = revisionRow({
			id: '66666666-6666-4666-8666-666666666666',
			revision_no: 2,
			operation: 'import',
			source: 'import'
		});
		mocks.listKnowledgeHistory.mockResolvedValue({
			page: { ...SAMPLE_PAGE, created_by: ACTOR_ID, updated_by: ACTOR_ID },
			isHistoricalSlug: false,
			revisions: [current, imported],
			next_cursor: null
		});
		mocks.getKnowledgeRevision.mockResolvedValue({
			...revisionRow({ title: 'Old title', tags: ['aetna', 'old'] }),
			body_markdown: '## Filing deadlines\n\n<script>x</script>',
			section_manifest: []
		});

		const load = async (revision?: string) =>
			(await loadPageHistory(
				makeEvent(
					`http://localhost/knowledge/aetna-appeals/history${revision ? `?revision=${revision}` : ''}`,
					{ params: { slug: 'aetna-appeals' } }
				)
			)) as any;
		const data = await load(REV_ID);

		expect(data.revisions.map((rev: any) => [rev.actor, rev.is_current, rev.summary])).toEqual([
			['AI', true, 'Edited the page, including title'],
			['Import', false, 'Imported the page']
		]);
		expect(data.selectedRevision).toMatchObject({
			actor: 'ana',
			is_current: false,
			can_restore: true
		});
		expect(data.comparison.title).toEqual({ selected: 'Old title', current: SAMPLE_PAGE.title });
		expect(data.comparison.tags).toEqual({ removed: ['old'], added: ['appeals'] });
		expect(data.comparison.body.rows).toContainEqual({
			type: 'removed',
			text: '<script>x</script>'
		});
		expect(data.comparison.fullBodies).toBeNull();
		expect(mocks.getKnowledgeRevisionActors).toHaveBeenCalledTimes(1);
		expect(mocks.getKnowledgeRevisionActors.mock.calls[0][2]).toHaveLength(3);

		const serialized = JSON.stringify(data);
		for (const secret of [ACTOR_ID, 'req-secret', 'op-secret', 'actor_ref']) {
			expect(serialized).not.toContain(secret);
		}

		mocks.getKnowledgeRevisionActors.mockResolvedValue(new Map());
		expect((await load(REV_ID)).selectedRevision.actor).toBe('Unknown author');

		mocks.getKnowledgeRevision.mockResolvedValue({
			...current,
			body_markdown: SAMPLE_PAGE.body_markdown,
			section_manifest: []
		});
		const currentData = await load(current.id);
		expect(currentData.selectedRevision).toMatchObject({ is_current: true, can_restore: false });
		expect(currentData.comparison).toBeNull();
	});

	it('checks the version before the typed title on delete and never records a page view', async () => {
		const remove = async (formData: Record<string, string>) =>
			(await historyActions.delete(
				makeEvent('http://localhost/knowledge/aetna-appeals/history?/delete', {
					params: { slug: 'aetna-appeals' },
					formData
				})
			)) as any;
		const token = SAMPLE_PAGE.updated_at;

		const missingToken = await remove({ confirm_title: SAMPLE_PAGE.title });
		expect(missingToken.status).toBe(400);
		expect(mocks.getKnowledgeRecoveryPage).not.toHaveBeenCalled();

		mocks.getKnowledgeRecoveryPage.mockResolvedValueOnce(
			recoveryPage({ title: 'Renamed', updated_at: '2026-12-30T13:00:00.000000Z' })
		);
		const stale = await remove({ expected_updated_at: token, confirm_title: SAMPLE_PAGE.title });
		expect(stale.status).toBe(409);
		expect(stale.data).toMatchObject({
			action: 'delete',
			code: 'version_conflict',
			current_title: 'Renamed'
		});

		for (const confirm_title of ['', 'aetna appeals', `${SAMPLE_PAGE.title} `]) {
			const mismatch = await remove({ expected_updated_at: token, confirm_title });
			expect(mismatch.status).toBe(400);
			expect(mismatch.data.fields).toEqual([{ field: 'confirm_title', code: 'mismatch' }]);
			expect(mismatch.data.current_title).toBe(SAMPLE_PAGE.title);
		}

		mocks.getKnowledgeRecoveryPage.mockResolvedValueOnce(recoveryPage({ deleted_at: token }));
		const gone = await remove({ expected_updated_at: token, confirm_title: SAMPLE_PAGE.title });
		expect(gone.status).toBe(404);

		expect(mocks.deleteKnowledgePage).not.toHaveBeenCalled();
		expect(mocks.getKnowledgePage).not.toHaveBeenCalled();
		expect(mocks.listKnowledgeHistory).not.toHaveBeenCalled();
	});

	it('restores only live, earlier revisions of the page named by the route', async () => {
		const token = SAMPLE_PAGE.updated_at;
		const otherPage = '88888888-8888-4888-8888-888888888888';
		const restore = async (formData: Record<string, string> = {}) =>
			(await historyActions.restore(
				makeEvent('http://localhost/knowledge/aetna-appeals/history?/restore', {
					params: { slug: 'aetna-appeals' },
					formData: { revision_id: REV_ID, expected_updated_at: token, ...formData }
				})
			)) as any;

		const stale = await restore({ expected_updated_at: SAMPLE_PAGE.created_at });
		expect(stale.data).toMatchObject({ code: 'version_conflict', revision_id: REV_ID });
		expect(mocks.getKnowledgeRevisionMetadata).not.toHaveBeenCalled();

		mocks.getKnowledgeRevisionMetadata.mockRejectedValueOnce(
			new KnowledgeServiceError(404, 'not_found', 'Knowledge revision not found.')
		);
		expect((await restore({ page_id: otherPage })).status).toBe(404);
		expect(mocks.getKnowledgeRevisionMetadata.mock.calls[0].slice(1)).toEqual([PAGE_ID, REV_ID]);

		for (const patch of [{ recorded_at: token }, { is_deleted: true }]) {
			mocks.getKnowledgeRevisionMetadata.mockResolvedValueOnce({
				id: REV_ID,
				recorded_at: SAMPLE_PAGE.created_at,
				is_deleted: false,
				...patch
			});
			expect((await restore()).status).toBe(400);
		}
		expect(mocks.restoreKnowledgeRevision).not.toHaveBeenCalled();
		expect(mocks.getKnowledgePage).not.toHaveBeenCalled();
		expect(mocks.listKnowledgeHistory).not.toHaveBeenCalled();

		mocks.restoreKnowledgeRevision.mockResolvedValueOnce({ path: SAMPLE_PAGE.path });
		await expect(restore({ page_id: otherPage })).rejects.toMatchObject({ status: 303 });
		expect(mocks.restoreKnowledgeRevision.mock.calls[0].slice(1)).toEqual([
			PAGE_ID,
			REV_ID,
			{ expected_updated_at: token }
		]);
	});

	it('executes delete and restore actions with version tokens and rejects unauthorized callers with 403', async () => {
		mocks.deleteKnowledgePage.mockResolvedValueOnce({
			replayed: false,
			operation: 'delete',
			page_id: PAGE_ID,
			revision_id: REV_ID,
			revision_no: 2,
			title: SAMPLE_PAGE.title,
			slug: SAMPLE_PAGE.slug,
			path: SAMPLE_PAGE.path,
			tags: SAMPLE_PAGE.tags,
			created_at: SAMPLE_PAGE.created_at,
			updated_at: '2026-12-30T16:00:00.000000Z'
		});
		await expect(
			historyActions.delete(
				makeEvent('http://localhost/knowledge/aetna-appeals/history?/delete', {
					params: { slug: 'aetna-appeals' },
					formData: {
						expected_updated_at: SAMPLE_PAGE.updated_at,
						confirm_title: SAMPLE_PAGE.title
					}
				})
			)
		).rejects.toMatchObject({
			status: 303,
			location: '/knowledge/aetna-appeals/history?status=deleted'
		});

		mocks.getKnowledgeRecoveryPage.mockResolvedValueOnce(
			recoveryPage({
				updated_at: '2026-12-30T16:00:00.000000Z',
				deleted_at: '2026-12-30T16:00:00.000000Z'
			})
		);
		mocks.restoreKnowledgeRevision.mockResolvedValueOnce({
			replayed: false,
			operation: 'restore',
			page_id: PAGE_ID,
			revision_id: '44444444-4444-4444-8444-444444444444',
			revision_no: 3,
			restored_from_revision_id: REV_ID,
			title: SAMPLE_PAGE.title,
			slug: SAMPLE_PAGE.slug,
			path: SAMPLE_PAGE.path,
			tags: SAMPLE_PAGE.tags,
			created_at: SAMPLE_PAGE.created_at,
			updated_at: '2026-12-30T17:00:00.000000Z'
		});
		await expect(
			historyActions.restore(
				makeEvent('http://localhost/knowledge/aetna-appeals/history?/restore', {
					params: { slug: 'aetna-appeals' },
					formData: {
						page_id: PAGE_ID,
						revision_id: REV_ID,
						expected_updated_at: '2026-12-30T16:00:00.000000Z'
					}
				})
			)
		).rejects.toMatchObject({
			status: 303,
			location: '/knowledge/aetna-appeals'
		});

		const readGuard = vi.fn();
		const makeUnreadRequest = () =>
			new Request('http://localhost/knowledge/aetna-appeals/history?/delete', {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new ReadableStream(
					{
						pull() {
							readGuard();
							throw new Error('body should not be read');
						}
					},
					{ highWaterMark: 0 }
				),
				// @ts-expect-error duplex is required by Node fetch for streaming bodies
				duplex: 'half'
			});

		const unauthDeleteReq = makeUnreadRequest();
		await expect(
			historyActions.delete(
				makeEvent('http://localhost/knowledge/aetna-appeals/history?/delete', {
					user: null,
					params: { slug: 'aetna-appeals' },
					request: unauthDeleteReq
				})
			)
		).rejects.toMatchObject({ status: 303 });
		const unauthRestoreReq = makeUnreadRequest();
		await expect(
			historyActions.restore(
				makeEvent('http://localhost/knowledge/aetna-appeals/history?/restore', {
					user: null,
					params: { slug: 'aetna-appeals' },
					request: unauthRestoreReq
				})
			)
		).rejects.toMatchObject({ status: 303 });
		expect(readGuard).not.toHaveBeenCalled();
		expect(unauthDeleteReq.bodyUsed).toBe(false);
		expect(unauthRestoreReq.bodyUsed).toBe(false);

		mocks.requireKnowledgeRecoveryAccess.mockRejectedValueOnce(
			new KnowledgeServiceError(403, 'forbidden', 'Denied')
		);
		const forbiddenDeleteReq = makeUnreadRequest();
		await expect(
			historyActions.delete(
				makeEvent('http://localhost/knowledge/aetna-appeals/history?/delete', {
					params: { slug: 'aetna-appeals' },
					request: forbiddenDeleteReq
				})
			)
		).rejects.toMatchObject({ status: 403 });
		expect(readGuard).not.toHaveBeenCalled();
		expect(forbiddenDeleteReq.bodyUsed).toBe(false);
		expect(mocks.deleteKnowledgePage).toHaveBeenCalledTimes(1);

		const oversizedDelete = (await historyActions.delete(
			makeEvent('http://localhost/knowledge/aetna-appeals/history?/delete', {
				params: { slug: 'aetna-appeals' },
				request: new Request('http://localhost/knowledge/aetna-appeals/history?/delete', {
					method: 'POST',
					headers: {
						'content-type': 'application/x-www-form-urlencoded',
						'content-length': String(64 * 1024)
					},
					body: 'expected_updated_at=x'
				})
			})
		)) as any;
		expect(oversizedDelete.status).toBe(413);
		expect(oversizedDelete.data.code).toBe('payload_too_large');
		expect(mocks.deleteKnowledgePage).toHaveBeenCalledTimes(1);
	});
});
