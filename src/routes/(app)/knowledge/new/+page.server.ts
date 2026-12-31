import { redirect, type RequestEvent } from '@sveltejs/kit';
import { KNOWLEDGE_FORM_MAX_BYTES } from '$lib/knowledge/contracts.mjs';
import { requirePermission } from '$lib/server/authz';
import { createKnowledgePage } from '$lib/server/knowledge/service';
import {
	buildKnowledgePreview,
	knowledgeActionFail,
	readDraftFromFormData,
	requireStaffUser,
	rethrowKnowledgeLoadError,
	type KnowledgeEditorDraft
} from '$lib/server/knowledge/forms';
import { readBoundedFormData } from '$lib/server/knowledge/http';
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
		let draft: KnowledgeEditorDraft | undefined;

		try {
			await requireCreateAccess(event);
			const formData = await readBoundedFormData(event.request, KNOWLEDGE_FORM_MAX_BYTES);
			const parsed = readDraftFromFormData(formData, false);
			draft = parsed.draft;

			const preview = await buildKnowledgePreview(event, {
				title: draft.title,
				body_markdown: draft.body_markdown,
				tags: parsed.parsedTags
			});

			return {
				preview,
				draft
			};
		} catch (err) {
			return knowledgeActionFail(err, draft ? { draft } : undefined);
		}
	},

	save: async (event) => {
		let draft: KnowledgeEditorDraft | undefined;

		try {
			await requireCreateAccess(event);
			const formData = await readBoundedFormData(event.request, KNOWLEDGE_FORM_MAX_BYTES);
			const parsed = readDraftFromFormData(formData, false);
			draft = parsed.draft;

			const receipt = await createKnowledgePage(
				{ event, source: 'ui', endpoint: '/knowledge/new' },
				{
					title: draft.title,
					body_markdown: draft.body_markdown,
					tags: parsed.parsedTags
				}
			);
			redirect(303, receipt.path);
		} catch (err) {
			return knowledgeActionFail(err, draft ? { draft } : undefined);
		}
	}
};
