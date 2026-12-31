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
	restoreKnowledgeRevision: vi.fn()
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
	restoreKnowledgeRevision: (...args: unknown[]) => mocks.restoreKnowledgeRevision(...args)
}));

import { load as loadIndex } from './+page.server';
import { load as loadTags } from './tags/+page.server';
import { load as loadNew, actions as newActions } from './new/+page.server';
import { load as loadView } from './[slug]/+page.server';
import { load as loadEdit, actions as editActions } from './[slug]/edit/+page.server';
import { load as loadPageHistory, actions as historyActions } from './[slug]/history/+page.server';
import { load as loadDeletedHistory } from './history/+page.server';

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

beforeEach(() => {
	vi.clearAllMocks();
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
			sections: [{ citation_id: 'kb:1:2', title: 'Aetna Appeals', path: '/knowledge/aetna-appeals#kb-2' }],
			count: 1,
			retrieved_at: '2026-12-30T12:00:00Z'
		});
		const searchData = (await loadIndex(
			makeEvent('http://localhost/knowledge?q=CO-197&tag=aetna')
		)) as any;
		expect(searchData.mode).toBe('search');
		expect(searchData.sectionCount).toBe(1);

		const shortData = (await loadIndex(makeEvent('http://localhost/knowledge?q=a'))) as any;
		expect(shortData.queryError).toContain('at least 2 characters');
		expect(mocks.searchKnowledge).toHaveBeenCalledTimes(1);
	});

	it('loads active tags index', async () => {
		const data = (await loadTags(makeEvent('http://localhost/knowledge/tags'))) as any;
		expect(data.tags).toEqual([{ tag: 'aetna', page_count: 2 }]);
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
					formData: { expected_updated_at: SAMPLE_PAGE.updated_at }
				})
			)
		).rejects.toMatchObject({
			status: 303,
			location: '/knowledge/aetna-appeals/history?status=deleted'
		});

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
