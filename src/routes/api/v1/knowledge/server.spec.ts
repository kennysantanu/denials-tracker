import { error as kitError } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeServiceError } from '$lib/server/db/knowledge';

const mocks = vi.hoisted(() => ({
	listKnowledgePages: vi.fn(),
	searchKnowledge: vi.fn(),
	getKnowledgePage: vi.fn(),
	createKnowledgePage: vi.fn(),
	replaceKnowledgePage: vi.fn(),
	suggestKnowledge: vi.fn()
}));

vi.mock('$lib/server/knowledge/service', () => ({
	listKnowledgePages: (...args: unknown[]) => mocks.listKnowledgePages(...args),
	searchKnowledge: (...args: unknown[]) => mocks.searchKnowledge(...args),
	getKnowledgePage: (...args: unknown[]) => mocks.getKnowledgePage(...args),
	createKnowledgePage: (...args: unknown[]) => mocks.createKnowledgePage(...args),
	replaceKnowledgePage: (...args: unknown[]) => mocks.replaceKnowledgePage(...args),
	suggestKnowledge: (...args: unknown[]) => mocks.suggestKnowledge(...args)
}));

import { GET as listOrSearch, POST as createPage } from './+server';
import { GET as getPage, PATCH as patchPage } from './[slug]/+server';
import { POST as suggest } from './suggestions/+server';

function makeEvent(
	urlStr: string,
	init: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
		params?: Record<string, string>;
	} = {}
) {
	const url = new URL(urlStr);
	const request = new Request(url, {
		method: init.method ?? 'GET',
		headers: init.headers,
		body: init.body
	});
	return {
		url,
		request,
		params: init.params ?? {},
		locals: {
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' }),
			supabase: {}
		}
	} as any;
}

const SAMPLE_PAGE = {
	id: '11111111-1111-4111-8111-111111111111',
	title: 'Aetna Appeals',
	title_key: 'aetna appeals',
	slug: 'aetna-appeals',
	body_markdown: '## Filing deadlines\n\nSubmit within 180 days.',
	tags: ['aetna', 'appeals'],
	created_at: '2026-12-30T10:00:00.000000Z',
	updated_at: '2026-12-30T12:00:00.123456Z',
	created_by: 'user-1',
	updated_by: 'user-1',
	deleted_at: null,
	deleted_by: null,
	path: '/knowledge/aetna-appeals',
	sections: []
};

beforeEach(() => {
	vi.clearAllMocks();
});

describe('/api/v1/knowledge GET', () => {
	it('lists active pages without body_markdown and sets private, no-store', async () => {
		mocks.listKnowledgePages.mockResolvedValue({
			pages: [
				{
					id: SAMPLE_PAGE.id,
					title: SAMPLE_PAGE.title,
					slug: SAMPLE_PAGE.slug,
					tags: SAMPLE_PAGE.tags,
					created_at: SAMPLE_PAGE.created_at,
					updated_at: SAMPLE_PAGE.updated_at,
					path: SAMPLE_PAGE.path
				}
			],
			next_cursor: 'cur-2'
		});

		const res = await listOrSearch(
			makeEvent('http://localhost/api/v1/knowledge?tag=aetna&limit=10&cursor=cur-1')
		);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('private, no-store');
		expect(mocks.listKnowledgePages).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'api', endpoint: '/api/v1/knowledge' }),
			{ tag: 'aetna', limit: 10, cursor: 'cur-1' }
		);

		const body = await res.json();
		expect(body).toEqual({
			pages: [
				{
					id: SAMPLE_PAGE.id,
					title: SAMPLE_PAGE.title,
					slug: SAMPLE_PAGE.slug,
					tags: SAMPLE_PAGE.tags,
					created_at: SAMPLE_PAGE.created_at,
					updated_at: SAMPLE_PAGE.updated_at,
					path: SAMPLE_PAGE.path
				}
			],
			next_cursor: 'cur-2'
		});
		expect(body.pages[0]).not.toHaveProperty('body_markdown');
	});

	it('searches sections when q is provided and returns projected section fields', async () => {
		mocks.searchKnowledge.mockResolvedValue({
			sections: [
				{
					citation_id: 'kb:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
					page_id: SAMPLE_PAGE.id,
					section_id: '22222222-2222-4222-8222-222222222222',
					ordinal: 0,
					title: 'Aetna Appeals',
					slug: 'aetna-appeals',
					heading: 'Filing deadlines',
					content: 'Submit within 180 days.',
					tags: ['aetna'],
					updated: SAMPLE_PAGE.updated_at,
					path: '/knowledge/aetna-appeals#kb-22222222-2222-4222-8222-222222222222',
					exact_title_match: false,
					exact_heading_match: true,
					code_phrase_match: false,
					matched_term_count: 2,
					exact_term_count: 2,
					rank_score: 0.9
				}
			],
			count: 1,
			retrieved_at: '2026-12-30T13:00:00.000Z'
		});

		const res = await listOrSearch(
			makeEvent('http://localhost/api/v1/knowledge?q=CO-197&tag=aetna&limit=5')
		);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('private, no-store');
		expect(mocks.searchKnowledge).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'api', endpoint: '/api/v1/knowledge' }),
			{ q: 'CO-197', tag: 'aetna', limit: 5 }
		);

		const body = await res.json();
		expect(body).toEqual({
			sections: [
				{
					citation_id:
						'kb:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
					title: 'Aetna Appeals',
					heading: 'Filing deadlines',
					content: 'Submit within 180 days.',
					updated: SAMPLE_PAGE.updated_at,
					path: '/knowledge/aetna-appeals#kb-22222222-2222-4222-8222-222222222222'
				}
			],
			count: 1,
			retrieved_at: '2026-12-30T13:00:00.000Z'
		});
	});

	it('returns 400 on non-integer limit and translates permission errors to 403 JSON', async () => {
		const badLimit = await listOrSearch(makeEvent('http://localhost/api/v1/knowledge?limit=abc'));
		expect(badLimit.status).toBe(400);
		expect(badLimit.headers.get('cache-control')).toBe('private, no-store');
		expect(await badLimit.json()).toMatchObject({
			error: { code: 'validation_error', fields: [{ field: 'limit', code: 'invalid' }] }
		});

		mocks.listKnowledgePages.mockImplementation(async () => {
			kitError(403, 'Forbidden: missing permission "knowledge.read"');
		});
		const forbidden = await listOrSearch(makeEvent('http://localhost/api/v1/knowledge'));
		expect(forbidden.status).toBe(403);
		expect(await forbidden.json()).toEqual({
			error: {
				code: 'forbidden',
				message: 'You do not have permission to perform this Knowledge Base action.'
			}
		});
	});
});

describe('/api/v1/knowledge POST', () => {
	it('creates a page, returns 201 with canonical Location header, and allows absent or matching Origin', async () => {
		mocks.createKnowledgePage.mockResolvedValue({
			replayed: false,
			operation: 'create',
			page_id: SAMPLE_PAGE.id,
			revision_id: 'rev-1',
			revision_no: 1,
			title: SAMPLE_PAGE.title,
			slug: SAMPLE_PAGE.slug,
			path: SAMPLE_PAGE.path,
			tags: SAMPLE_PAGE.tags,
			created_at: SAMPLE_PAGE.created_at,
			updated_at: SAMPLE_PAGE.updated_at
		});

		const res = await createPage(
			makeEvent('http://localhost/api/v1/knowledge', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost'
				},
				body: JSON.stringify({
					title: SAMPLE_PAGE.title,
					body_markdown: '## Filing deadlines\r\n\r\nSubmit within 180 days.',
					tags: ['Aetna', 'Appeals']
				})
			})
		);

		expect(res.status).toBe(201);
		expect(res.headers.get('location')).toBe('/knowledge/aetna-appeals');
		expect(res.headers.get('cache-control')).toBe('private, no-store');
		expect(await res.json()).toEqual({
			page: {
				id: SAMPLE_PAGE.id,
				title: SAMPLE_PAGE.title,
				slug: SAMPLE_PAGE.slug,
				body_markdown: '## Filing deadlines\n\nSubmit within 180 days.',
				tags: SAMPLE_PAGE.tags,
				created_at: SAMPLE_PAGE.created_at,
				updated_at: SAMPLE_PAGE.updated_at,
				path: SAMPLE_PAGE.path
			}
		});
	});

	it('rejects mismatched Origin with 403, non-JSON with 415, oversized body with 413, and maps 409/500/503', async () => {
		const crossOrigin = await createPage(
			makeEvent('http://localhost/api/v1/knowledge', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://evil.example'
				},
				body: JSON.stringify({ title: 'X', body_markdown: 'Y', tags: [] })
			})
		);
		expect(crossOrigin.status).toBe(403);
		expect(mocks.createKnowledgePage).not.toHaveBeenCalled();

		const wrongMime = await createPage(
			makeEvent('http://localhost/api/v1/knowledge', {
				method: 'POST',
				headers: { 'content-type': 'text/plain' },
				body: 'hello'
			})
		);
		expect(wrongMime.status).toBe(415);

		const oversized = await createPage(
			makeEvent('http://localhost/api/v1/knowledge', {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'content-length': '9999999' },
				body: '{}'
			})
		);
		expect(oversized.status).toBe(413);

		mocks.createKnowledgePage.mockRejectedValueOnce(
			new KnowledgeServiceError(
				409,
				'title_reserved',
				'This title is reserved. Choose another title or contact a Knowledge Base administrator.',
				{ fields: [{ field: 'title', code: 'title_reserved' }] }
			)
		);
		const conflict = await createPage(
			makeEvent('http://localhost/api/v1/knowledge', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Aetna Appeals', body_markdown: 'Body', tags: [] })
			})
		);
		expect(conflict.status).toBe(409);
		expect(await conflict.json()).toEqual({
			error: {
				code: 'title_reserved',
				message:
					'This title is reserved. Choose another title or contact a Knowledge Base administrator.',
				fields: [{ field: 'title', code: 'title_reserved' }]
			}
		});

		mocks.createKnowledgePage.mockRejectedValueOnce(
			new KnowledgeServiceError(
				503,
				'write_status_unknown',
				'Write status unknown. Check the Knowledge Base before retrying.',
				{ ambiguousCommit: true }
			)
		);
		const unknown = await createPage(
			makeEvent('http://localhost/api/v1/knowledge', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Aetna Appeals', body_markdown: 'Body', tags: [] })
			})
		);
		expect(unknown.status).toBe(503);
		expect(await unknown.json()).toMatchObject({
			error: { code: 'write_status_unknown', ambiguous_commit: true }
		});
	});
});

describe('/api/v1/knowledge/[slug] GET and PATCH', () => {
	it('returns canonical page JSON for a current or historical slug', async () => {
		mocks.getKnowledgePage.mockResolvedValue({
			page: SAMPLE_PAGE,
			isHistoricalSlug: true
		});

		const res = await getPage(
			makeEvent('http://localhost/api/v1/knowledge/old-aetna', {
				params: { slug: 'old-aetna' }
			})
		);

		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('private, no-store');
		const body = await res.json();
		expect(body).toEqual({
			page: {
				id: SAMPLE_PAGE.id,
				title: SAMPLE_PAGE.title,
				slug: 'aetna-appeals',
				body_markdown: SAMPLE_PAGE.body_markdown,
				tags: SAMPLE_PAGE.tags,
				created_at: SAMPLE_PAGE.created_at,
				updated_at: SAMPLE_PAGE.updated_at,
				path: '/knowledge/aetna-appeals'
			}
		});
		expect(body.page).not.toHaveProperty('title_key');
		expect(body.page).not.toHaveProperty('sections');
	});

	it('replaces a page via PATCH and surfaces 409 version_conflict metadata', async () => {
		mocks.replaceKnowledgePage.mockResolvedValueOnce({
			replayed: false,
			operation: 'update',
			page_id: SAMPLE_PAGE.id,
			revision_id: 'rev-2',
			revision_no: 2,
			title: 'Aetna Appeals Revised',
			slug: 'aetna-appeals-revised',
			path: '/knowledge/aetna-appeals-revised',
			tags: ['aetna'],
			created_at: SAMPLE_PAGE.created_at,
			updated_at: '2026-12-30T14:00:00.000001Z'
		});

		const okRes = await patchPage(
			makeEvent('http://localhost/api/v1/knowledge/aetna-appeals', {
				method: 'PATCH',
				params: { slug: 'aetna-appeals' },
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					title: 'Aetna Appeals Revised',
					body_markdown: 'Updated guidance.',
					tags: ['aetna'],
					expected_updated_at: SAMPLE_PAGE.updated_at
				})
			})
		);
		expect(okRes.status).toBe(200);
		expect(await okRes.json()).toMatchObject({
			page: {
				slug: 'aetna-appeals-revised',
				path: '/knowledge/aetna-appeals-revised',
				updated_at: '2026-12-30T14:00:00.000001Z'
			}
		});

		mocks.replaceKnowledgePage.mockRejectedValueOnce(
			new KnowledgeServiceError(
				409,
				'version_conflict',
				'This page changed since you loaded it. Reload and review before saving.',
				{
					current_updated_at: '2026-12-30T14:00:00.000001Z',
					canonical_path: '/knowledge/aetna-appeals-revised'
				}
			)
		);
		const staleRes = await patchPage(
			makeEvent('http://localhost/api/v1/knowledge/aetna-appeals', {
				method: 'PATCH',
				params: { slug: 'aetna-appeals' },
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					title: 'Stale Edit',
					body_markdown: 'Body',
					tags: [],
					expected_updated_at: SAMPLE_PAGE.updated_at
				})
			})
		);
		expect(staleRes.status).toBe(409);
		expect(await staleRes.json()).toEqual({
			error: {
				code: 'version_conflict',
				message: 'This page changed since you loaded it. Reload and review before saving.',
				current_updated_at: '2026-12-30T14:00:00.000001Z',
				canonical_path: '/knowledge/aetna-appeals-revised'
			}
		});
	});
});

describe('/api/v1/knowledge/suggestions POST', () => {
	it('returns title and tag suggestions and enforces JSON + Origin', async () => {
		mocks.suggestKnowledge.mockResolvedValueOnce({
			kind: 'title',
			suggestions: [
				{ title: 'Aetna Appeals', slug: 'aetna-appeals', path: '/knowledge/aetna-appeals' }
			]
		});

		const titleRes = await suggest(
			makeEvent('http://localhost/api/v1/knowledge/suggestions', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost' },
				body: JSON.stringify({ kind: 'title', prefix: '', limit: 10 })
			})
		);
		expect(titleRes.status).toBe(200);
		expect(titleRes.headers.get('cache-control')).toBe('private, no-store');
		expect(await titleRes.json()).toEqual({
			suggestions: [
				{ title: 'Aetna Appeals', slug: 'aetna-appeals', path: '/knowledge/aetna-appeals' }
			]
		});

		mocks.suggestKnowledge.mockResolvedValueOnce({
			kind: 'tag',
			suggestions: [{ tag: 'appeals' }]
		});
		const tagRes = await suggest(
			makeEvent('http://localhost/api/v1/knowledge/suggestions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ kind: 'tag', prefix: 'app' })
			})
		);
		expect(tagRes.status).toBe(200);
		expect(await tagRes.json()).toEqual({ suggestions: [{ tag: 'appeals' }] });

		const badOrigin = await suggest(
			makeEvent('http://localhost/api/v1/knowledge/suggestions', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://other.test' },
				body: JSON.stringify({ kind: 'title', prefix: '' })
			})
		);
		expect(badOrigin.status).toBe(403);

		const badType = await suggest(
			makeEvent('http://localhost/api/v1/knowledge/suggestions', {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: 'kind=title'
			})
		);
		expect(badType.status).toBe(415);

		const oversized = await suggest(
			makeEvent('http://localhost/api/v1/knowledge/suggestions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ kind: 'title', prefix: 'a'.repeat(9 * 1024) })
			})
		);
		expect(oversized.status).toBe(413);
		expect(await oversized.json()).toMatchObject({
			error: { code: 'payload_too_large' }
		});
		expect(mocks.suggestKnowledge).toHaveBeenCalledTimes(2);
	});
});
