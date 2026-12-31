import { listKnowledgeTags } from '$lib/server/knowledge/service';
import { requireStaffUser, rethrowKnowledgeLoadError } from '$lib/server/knowledge/forms';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	await requireStaffUser(event);

	try {
		const result = await listKnowledgeTags(
			{ event, source: 'ui', endpoint: '/knowledge/tags' },
			{ limit: 500 }
		);
		return {
			tags: result.tags
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};
