import { redirect } from '@sveltejs/kit';
import {
	extractKnowledgeLinkTitles,
	renderKnowledgeSections
} from '$lib/renderNoteMarkdown';
import {
	canManageKnowledge,
	getKnowledgePage,
	resolveKnowledgeTitles
} from '$lib/server/knowledge/service';
import { requireStaffUser, rethrowKnowledgeLoadError } from '$lib/server/knowledge/forms';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	await requireStaffUser(event);

	const reader = { event, source: 'ui' as const, endpoint: '/knowledge/[slug]' };

	try {
		const lookup = await getKnowledgePage(reader, event.params.slug);
		if (lookup.isHistoricalSlug && event.request.method === 'GET') {
			redirect(302, lookup.page.path);
		}

		const keys = extractKnowledgeLinkTitles(lookup.page.body_markdown);
		const [linkMap, canManage] = await Promise.all([
			keys.length > 0 ? resolveKnowledgeTitles(reader, keys) : Promise.resolve(Object.create(null)),
			canManageKnowledge(reader)
		]);

		const renderedHtml = renderKnowledgeSections(lookup.page.sections, linkMap);

		return {
			page: lookup.page,
			renderedHtml,
			canManage
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};
