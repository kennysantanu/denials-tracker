import type { RequestHandler } from './$types';
import { loadKnowledgeBrowse } from '$lib/server/knowledge/browse';
import { knowledgeErrorResponse, knowledgeJson } from '$lib/server/knowledge/http';

/**
 * Internal first-page browse data used when the landing search is cleared in place.
 * The leading underscore cannot collide with a valid Knowledge Base slug.
 */
export const GET: RequestHandler = async (event) => {
	try {
		const result = await loadKnowledgeBrowse(
			{ event, source: 'ui', endpoint: '/knowledge' },
			{ tag: event.url.searchParams.get('tag') }
		);
		return knowledgeJson(result);
	} catch (err) {
		return knowledgeErrorResponse(err);
	}
};
