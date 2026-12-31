import { redirect } from '@sveltejs/kit';
import { extractKnowledgeLinkTitles, renderKnowledgeSections } from '$lib/renderNoteMarkdown';
import {
	canManageKnowledge,
	canWriteKnowledge,
	getKnowledgeAttribution,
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
		const [linkMap, canManage, canWrite, attribution] = await Promise.all([
			keys.length > 0 ? resolveKnowledgeTitles(reader, keys) : Promise.resolve(Object.create(null)),
			canManageKnowledge(reader),
			canWriteKnowledge(reader),
			getKnowledgeAttribution(reader, lookup.page)
		]);

		// Only keys covered by the lookup above may be offered as new pages.
		const renderedHtml = renderKnowledgeSections(
			lookup.page.sections,
			linkMap,
			lookup.page.body_markdown,
			canWrite ? { createLinks: { checkedKeys: new Set(keys) } } : {}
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
			attribution,
			renderedHtml,
			canManage,
			canWrite
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};
