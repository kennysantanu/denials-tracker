import type { RequestHandler } from './$types';
import { normalizeLineEndings } from '$lib/knowledge/contracts.mjs';
import { KnowledgeServiceError } from '$lib/server/db/knowledge';
import {
	assertMatchingOriginIfSupplied,
	knowledgeErrorResponse,
	knowledgeJson,
	readBoundedJsonBody
} from '$lib/server/knowledge/http';
import {
	createKnowledgePage,
	listKnowledgePages,
	searchKnowledge,
	type KnowledgeDraft
} from '$lib/server/knowledge/service';

function parseOptionalLimit(raw: string | null): number | undefined {
	if (raw === null || raw.trim() === '') return undefined;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) {
		throw new KnowledgeServiceError(400, 'validation_error', 'Invalid limit parameter.', {
			fields: [{ field: 'limit', code: 'invalid' }]
		});
	}
	const value = Number(trimmed);
	if (!Number.isSafeInteger(value)) {
		throw new KnowledgeServiceError(400, 'validation_error', 'Invalid limit parameter.', {
			fields: [{ field: 'limit', code: 'invalid' }]
		});
	}
	return value;
}

export const GET: RequestHandler = async (event) => {
	try {
		const params = event.url.searchParams;
		const rawQ = params.get('q');
		const tag = params.get('tag');
		const limit = parseOptionalLimit(params.get('limit'));
		const cursor = params.get('cursor');

		if (rawQ !== null && rawQ.length > 0) {
			const results = await searchKnowledge(
				{ event, source: 'api', endpoint: '/api/v1/knowledge' },
				{ q: rawQ, tag, limit }
			);
			return knowledgeJson({
				sections: results.sections.map((section) => ({
					citation_id: section.citation_id,
					title: section.title,
					heading: section.heading,
					content: section.content,
					updated: section.updated,
					path: section.path
				})),
				count: results.count,
				retrieved_at: results.retrieved_at
			});
		}

		const list = await listKnowledgePages(
			{ event, source: 'api', endpoint: '/api/v1/knowledge' },
			{ tag, limit, cursor }
		);
		return knowledgeJson({
			pages: list.pages.map((page) => ({
				id: page.id,
				title: page.title,
				slug: page.slug,
				tags: page.tags,
				created_at: page.created_at,
				updated_at: page.updated_at,
				path: page.path
			})),
			next_cursor: list.next_cursor
		});
	} catch (err) {
		return knowledgeErrorResponse(err);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		assertMatchingOriginIfSupplied(event.request, event.url.origin);
		const body = await readBoundedJsonBody(event.request);
		const receipt = await createKnowledgePage(
			{ event, source: 'api', endpoint: '/api/v1/knowledge' },
			body as KnowledgeDraft
		);
		const bodyMarkdown =
			body && typeof body === 'object' && typeof (body as Record<string, unknown>).body_markdown === 'string'
				? normalizeLineEndings((body as Record<string, unknown>).body_markdown as string)
				: '';

		return knowledgeJson(
			{
				page: {
					id: receipt.page_id,
					title: receipt.title,
					slug: receipt.slug,
					body_markdown: bodyMarkdown,
					tags: receipt.tags,
					created_at: receipt.created_at,
					updated_at: receipt.updated_at,
					path: receipt.path
				}
			},
			{
				status: 201,
				headers: {
					location: receipt.path
				}
			}
		);
	} catch (err) {
		return knowledgeErrorResponse(err);
	}
};
