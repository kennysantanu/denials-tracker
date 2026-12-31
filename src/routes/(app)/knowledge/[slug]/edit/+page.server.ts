import { redirect, type RequestEvent } from '@sveltejs/kit';
import { KNOWLEDGE_FORM_MAX_BYTES } from '$lib/knowledge/contracts.mjs';
import { requirePermission } from '$lib/server/authz';
import { getKnowledgePage, replaceKnowledgePage } from '$lib/server/knowledge/service';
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
			page: {
				id: lookup.page.id,
				title: lookup.page.title,
				slug: lookup.page.slug,
				path: lookup.page.path,
				body_markdown: lookup.page.body_markdown,
				tags: lookup.page.tags,
				updated_at: lookup.page.updated_at
			}
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};

export const actions: Actions = {
	preview: async (event) => {
		let draft: KnowledgeEditorDraft | undefined;

		try {
			await requireEditAccess(event);
			const formData = await readBoundedFormData(event.request, KNOWLEDGE_FORM_MAX_BYTES);
			const parsed = readDraftFromFormData(formData, true);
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
			await requireEditAccess(event);
			const formData = await readBoundedFormData(event.request, KNOWLEDGE_FORM_MAX_BYTES);
			const parsed = readDraftFromFormData(formData, true);
			draft = parsed.draft;

			const receipt = await replaceKnowledgePage(
				{ event, source: 'ui', endpoint: '/knowledge/[slug]/edit' },
				event.params.slug,
				{
					title: draft.title,
					body_markdown: draft.body_markdown,
					tags: parsed.parsedTags,
					expected_updated_at: parsed.expectedUpdatedAt
				}
			);
			redirect(303, receipt.path);
		} catch (err) {
			return knowledgeActionFail(err, draft ? { draft } : undefined);
		}
	}
};
