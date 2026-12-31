import type { RequestHandler } from './$types';
import { normalizeLineEndings } from '$lib/knowledge/contracts.mjs';
import {
	assertMatchingOriginIfSupplied,
	knowledgeErrorResponse,
	knowledgeJson,
	readBoundedJsonBody
} from '$lib/server/knowledge/http';
import {
	getKnowledgePage,
	replaceKnowledgePage,
	type VersionedKnowledgeDraft
} from '$lib/server/knowledge/service';

export const GET: RequestHandler = async (event) => {
	try {
		const { page } = await getKnowledgePage(
			{ event, source: 'api', endpoint: '/api/v1/knowledge/[slug]' },
			event.params.slug
		);

		return knowledgeJson({
			page: {
				id: page.id,
				title: page.title,
				slug: page.slug,
				body_markdown: page.body_markdown,
				tags: page.tags,
				created_at: page.created_at,
				updated_at: page.updated_at,
				path: page.path
			}
		});
	} catch (err) {
		return knowledgeErrorResponse(err);
	}
};

export const PATCH: RequestHandler = async (event) => {
	try {
		assertMatchingOriginIfSupplied(event.request, event.url.origin);
		const body = await readBoundedJsonBody(event.request);
		const receipt = await replaceKnowledgePage(
			{ event, source: 'api', endpoint: '/api/v1/knowledge/[slug]' },
			event.params.slug,
			body as VersionedKnowledgeDraft
		);
		const bodyMarkdown =
			body && typeof body === 'object' && typeof (body as Record<string, unknown>).body_markdown === 'string'
				? normalizeLineEndings((body as Record<string, unknown>).body_markdown as string)
				: '';

		return knowledgeJson({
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
		});
	} catch (err) {
		return knowledgeErrorResponse(err);
	}
};
