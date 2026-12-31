import { redirect, type RequestEvent } from '@sveltejs/kit';
import { requirePermission } from '$lib/server/authz';
import { createKnowledgePage } from '$lib/server/knowledge/service';
import {
	buildKnowledgePreview,
	knowledgeActionFail,
	readDraftFromFormData,
	requireStaffUser,
	rethrowKnowledgeLoadError
} from '$lib/server/knowledge/forms';
import type { Actions, PageServerLoad } from './$types';

async function requireCreateAccess(event: RequestEvent) {
	await requireStaffUser(event);
	await requirePermission(event, 'knowledge.read', { resourceType: 'knowledge_page' });
	await requirePermission(event, 'knowledge.write', { resourceType: 'knowledge_page' });
}

export const load: PageServerLoad = async (event) => {
	try {
		await requireCreateAccess(event);
		return {};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};

export const actions: Actions = {
	preview: async (event) => {
		const formData = await event.request.formData();
		const { draft, parsedTags } = readDraftFromFormData(formData, false);

		try {
			await requireCreateAccess(event);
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
		const { draft, parsedTags } = readDraftFromFormData(formData, false);

		try {
			await requireStaffUser(event);
			const receipt = await createKnowledgePage(
				{ event, source: 'ui', endpoint: '/knowledge/new' },
				{
					title: draft.title,
					body_markdown: draft.body_markdown,
					tags: parsedTags
				}
			);
			redirect(303, receipt.path);
		} catch (err) {
			return knowledgeActionFail(err, { draft });
		}
	}
};
