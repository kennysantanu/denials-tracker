import { redirect, type RequestEvent } from '@sveltejs/kit';
import { requirePermission } from '$lib/server/authz';
import { getKnowledgePage, replaceKnowledgePage } from '$lib/server/knowledge/service';
import {
	buildKnowledgePreview,
	knowledgeActionFail,
	readDraftFromFormData,
	requireStaffUser,
	rethrowKnowledgeLoadError
} from '$lib/server/knowledge/forms';
import type { Actions, PageServerLoad } from './$types';

async function requireEditAccess(event: RequestEvent) {
	await requireStaffUser(event);
	await requirePermission(event, 'knowledge.read', { resourceType: 'knowledge_page' });
	await requirePermission(event, 'knowledge.write', { resourceType: 'knowledge_page' });
}

export const load: PageServerLoad = async (event) => {
	try {
		await requireEditAccess(event);
		const lookup = await getKnowledgePage(
			{ event, source: 'ui', endpoint: '/knowledge/[slug]/edit' },
			event.params.slug
		);
		if (lookup.isHistoricalSlug && event.request.method === 'GET') {
			redirect(302, `${lookup.page.path}/edit`);
		}
		return {
			page: lookup.page
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};

export const actions: Actions = {
	preview: async (event) => {
		const formData = await event.request.formData();
		const { draft, parsedTags } = readDraftFromFormData(formData, true);

		try {
			await requireEditAccess(event);
			const preview = await buildKnowledgePreview(event, {
				title: draft.title,
				body_markdown: draft.body_markdown,
				tags: parsedTags
			});

			return {
				preview,
				draft
			};
		} catch (err) {
			return knowledgeActionFail(err, { draft });
		}
	},

	save: async (event) => {
		const formData = await event.request.formData();
		const { draft, parsedTags, expectedUpdatedAt } = readDraftFromFormData(formData, true);

		try {
			await requireStaffUser(event);
			const receipt = await replaceKnowledgePage(
				{ event, source: 'ui', endpoint: '/knowledge/[slug]/edit' },
				event.params.slug,
				{
					title: draft.title,
					body_markdown: draft.body_markdown,
					tags: parsedTags,
					expected_updated_at: expectedUpdatedAt
				}
			);
			redirect(303, receipt.path);
		} catch (err) {
			return knowledgeActionFail(err, { draft });
		}
	}
};
