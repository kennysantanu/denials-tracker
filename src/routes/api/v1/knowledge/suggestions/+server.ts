import type { RequestHandler } from './$types';
import {
	assertMatchingOriginIfSupplied,
	knowledgeErrorResponse,
	knowledgeJson,
	readBoundedJsonBody
} from '$lib/server/knowledge/http';
import { suggestKnowledge, type SuggestInput } from '$lib/server/knowledge/service';

export const POST: RequestHandler = async (event) => {
	try {
		assertMatchingOriginIfSupplied(event.request, event.url.origin);
		const body = await readBoundedJsonBody(event.request);
		const result = await suggestKnowledge(
			{ event, source: 'api', endpoint: '/api/v1/knowledge/suggestions' },
			body as SuggestInput
		);

		return knowledgeJson({
			suggestions: result.suggestions
		});
	} catch (err) {
		return knowledgeErrorResponse(err);
	}
};
