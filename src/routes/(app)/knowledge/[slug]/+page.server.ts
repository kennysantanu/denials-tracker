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

		const renderedHtml = renderKnowledgeSections(
			lookup.page.sections,
			linkMap,
			lookup.page.body_markdown
		);

		return {
			page: {
				id: lookup.page.id,
				title: lookup.page.title,
				slug: lookup.page.slug,
				path: lookup.page.path,
				tags: lookup.page.tags,
				updated_at: lookup.page.updated_at,
				sections: lookup.page.sections.map((section) => ({
					id: section.id,
					ordinal: section.ordinal,
					heading: section.heading
				}))
			},
			renderedHtml,
			canManage
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};
