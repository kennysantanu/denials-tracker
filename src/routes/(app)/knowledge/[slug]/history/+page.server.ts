import { redirect } from '@sveltejs/kit';
import { KNOWLEDGE_ACTION_FORM_MAX_BYTES } from '$lib/knowledge/contracts.mjs';
import {
	extractKnowledgeLinkTitles,
	renderKnowledgeMarkdown
} from '$lib/renderNoteMarkdown';
import { KnowledgeServiceError } from '$lib/server/db/knowledge';
import {
	deleteKnowledgePage,
	getKnowledgeRevision,
	listKnowledgeHistory,
	requireKnowledgeRecoveryAccess,
	resolveKnowledgeTitles,
	restoreKnowledgeRevision
} from '$lib/server/knowledge/service';
import {
	knowledgeActionFail,
	requireStaffUser,
	rethrowKnowledgeLoadError
} from '$lib/server/knowledge/forms';
import { readBoundedFormData } from '$lib/server/knowledge/http';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	await requireStaffUser(event);

	const cursor = event.url.searchParams.get('cursor')?.trim() || null;
	const selectedRevisionId = event.url.searchParams.get('revision')?.trim() || null;
	const statusNotice = event.url.searchParams.get('status')?.trim() || null;

	const reader = { event, source: 'ui' as const, endpoint: '/knowledge/[slug]/history' };

	try {
		const history = await listKnowledgeHistory(reader, event.params.slug, {
			limit: 25,
			cursor
		});

		if (history.isHistoricalSlug && event.request.method === 'GET') {
			redirect(302, `${history.page.path}/history${event.url.search}`);
		}

		let selectedRevision = null;
		let selectedRevisionHtml: string | null = null;
		let selectedRevisionError: string | null = null;

		if (selectedRevisionId) {
			try {
				selectedRevision = await getKnowledgeRevision(
					reader,
					history.page.id,
					selectedRevisionId
				);
				const keys = extractKnowledgeLinkTitles(selectedRevision.body_markdown);
				const linkMap =
					keys.length > 0 ? await resolveKnowledgeTitles(reader, keys) : Object.create(null);
				selectedRevisionHtml = renderKnowledgeMarkdown(selectedRevision.body_markdown, linkMap);
			} catch (revErr) {
				if (revErr instanceof KnowledgeServiceError && (revErr.status === 400 || revErr.status === 404)) {
					selectedRevisionError = revErr.message;
				} else {
					throw revErr;
				}
			}
		}

		return {
			page: history.page,
			revisions: history.revisions,
			next_cursor: history.next_cursor,
			cursor,
			selectedRevision,
			selectedRevisionHtml,
			selectedRevisionError,
			statusNotice
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};

export const actions: Actions = {
	delete: async (event) => {
		try {
			await requireStaffUser(event);
			await requireKnowledgeRecoveryAccess(event);
			const formData = await readBoundedFormData(event.request, KNOWLEDGE_ACTION_FORM_MAX_BYTES);
			const expectedUpdatedAt =
				typeof formData.get('expected_updated_at') === 'string'
					? (formData.get('expected_updated_at') as string)
					: '';

			const receipt = await deleteKnowledgePage(
				{ event, source: 'ui', endpoint: '/knowledge/[slug]/history' },
				event.params.slug,
				{ expected_updated_at: expectedUpdatedAt }
			);
			redirect(303, `${receipt.path}/history?status=deleted`);
		} catch (err) {
			return knowledgeActionFail(err, { action: 'delete' });
		}
	},

	restore: async (event) => {
		let revisionId: string | undefined;

		try {
			await requireStaffUser(event);
			await requireKnowledgeRecoveryAccess(event);
			const formData = await readBoundedFormData(event.request, KNOWLEDGE_ACTION_FORM_MAX_BYTES);
			revisionId =
				typeof formData.get('revision_id') === 'string'
					? (formData.get('revision_id') as string).trim()
					: '';
			const expectedUpdatedAt =
				typeof formData.get('expected_updated_at') === 'string'
					? (formData.get('expected_updated_at') as string)
					: '';
			let pageId =
				typeof formData.get('page_id') === 'string'
					? (formData.get('page_id') as string).trim()
					: '';

			if (!pageId) {
				const history = await listKnowledgeHistory(
					{ event, source: 'ui', endpoint: '/knowledge/[slug]/history' },
					event.params.slug,
					{ limit: 1 }
				);
				pageId = history.page.id;
			}

			const receipt = await restoreKnowledgeRevision(
				{ event, source: 'ui', endpoint: '/knowledge/[slug]/history' },
				pageId,
				revisionId,
				{ expected_updated_at: expectedUpdatedAt }
			);
			redirect(303, receipt.path);
		} catch (err) {
			return knowledgeActionFail(
				err,
				revisionId !== undefined ? { action: 'restore', revision_id: revisionId } : { action: 'restore' }
			);
		}
	}
};
