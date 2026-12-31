import { redirect, type RequestEvent } from '@sveltejs/kit';
import { lintKnowledgeContent } from '$lib/knowledge/content.mjs';
import { KNOWLEDGE_FORM_MAX_BYTES, knowledgeTitleSchema } from '$lib/knowledge/contracts.mjs';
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

/** Accepts a suggested title from a missing-page link, or drops it with a safe notice. */
function readTitlePrefill(url: URL): { prefillTitle: string | null; prefillError: string | null } {
	const raw = url.searchParams.get('title');
	if (raw === null || raw.trim() === '') return { prefillTitle: null, prefillError: null };

	const parsed = knowledgeTitleSchema.safeParse(raw);
	if (
		!parsed.success ||
		!lintKnowledgeContent({ title: parsed.data, body_markdown: '', tags: [] }).ok
	) {
		return {
			prefillTitle: null,
			prefillError: 'The suggested title cannot be used. Enter a title for this page.'
		};
	}
	return { prefillTitle: parsed.data, prefillError: null };
}

export const load: PageServerLoad = async (event) => {
	try {
		await requireCreateAccess(event);
		return readTitlePrefill(event.url);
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
