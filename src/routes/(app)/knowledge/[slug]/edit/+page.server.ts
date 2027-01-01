import { isHttpError, isRedirect, redirect, type RequestEvent } from '@sveltejs/kit';
import { KNOWLEDGE_FORM_MAX_BYTES } from '$lib/knowledge/contracts.mjs';
import { requirePermission } from '$lib/server/authz';
import { KnowledgeServiceError } from '$lib/server/db/knowledge';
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

/**
 * Answers a stale save with the submitted draft and, separately, the latest page
 * and its matching version token so the editor can compare them.
 */
async function failWithLatest(
	event: RequestEvent<{ slug: string }>,
	conflict: KnowledgeServiceError,
	draft: KnowledgeEditorDraft
) {
	event.setHeaders({ 'cache-control': 'private, no-store' });

	try {
		await requireEditAccess(event);
		const { page } = await getKnowledgePage(
			{ event, source: 'ui', endpoint: '/knowledge/[slug]/edit' },
			event.params.slug
		);
		return knowledgeActionFail(conflict, {
			draft,
			latest: {
				title: page.title,
				body_markdown: page.body_markdown,
				tags: page.tags,
				path: page.path,
				updated_at: page.updated_at
			}
		});
	} catch (err) {
		// The page was deleted, or access was removed, since the draft was opened.
		const denied =
			isRedirect(err) ||
			isHttpError(err) ||
			(err instanceof KnowledgeServiceError && [401, 403, 404].includes(err.status));
		if (denied) return knowledgeActionFail(err, { draft });
		return knowledgeActionFail(conflict, { draft, latest: null });
	}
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
			if (
				draft &&
				err instanceof KnowledgeServiceError &&
				err.status === 409 &&
				err.code === 'version_conflict'
			) {
				return failWithLatest(event, err, draft);
			}
			return knowledgeActionFail(err, draft ? { draft } : undefined);
		}
	}
};
