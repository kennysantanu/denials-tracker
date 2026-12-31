import { redirect, type RequestEvent } from '@sveltejs/kit';
import {
	KNOWLEDGE_ACTION_FORM_MAX_BYTES,
	knowledgeVersionInputSchema
} from '$lib/knowledge/contracts.mjs';
import { compareText } from '$lib/knowledge/diff';
import { extractKnowledgeLinkTitles, renderKnowledgeMarkdown } from '$lib/renderNoteMarkdown';
import {
	KnowledgeServiceError,
	type KnowledgeRecoveryPage,
	type KnowledgeRevisionSummary
} from '$lib/server/db/knowledge';
import {
	deleteKnowledgePage,
	getKnowledgeRecoveryPage,
	getKnowledgeRevision,
	getKnowledgeRevisionActors,
	getKnowledgeRevisionMetadata,
	listKnowledgeHistory,
	requireKnowledgeRecoveryAccess,
	resolveKnowledgeTitles,
	restoreKnowledgeRevision,
	type KnowledgeHistory,
	type KnowledgeReader,
	type KnowledgeRevision
} from '$lib/server/knowledge/service';
import {
	knowledgeActionFail,
	requireStaffUser,
	rethrowKnowledgeLoadError
} from '$lib/server/knowledge/forms';
import { readBoundedFormData } from '$lib/server/knowledge/http';
import type { Actions, PageServerLoad } from './$types';

function actorLabel(
	revision: Pick<KnowledgeRevisionSummary, 'id' | 'source'>,
	actors: Map<string, string | null>
): string {
	if (revision.source === 'ai') return 'AI';
	if (revision.source === 'import') return 'Import';
	return actors.get(revision.id) ?? 'Unknown author';
}

/** Describes a revision from its metadata and, when listed, the revision before it. */
function summarizeRevision(
	revision: KnowledgeRevisionSummary,
	previous: KnowledgeRevisionSummary | undefined,
	revisions: KnowledgeRevisionSummary[]
): string {
	switch (revision.operation) {
		case 'create':
			return 'Created the page';
		case 'import':
			return 'Imported the page';
		case 'delete':
			return 'Deleted the page';
		case 'restore': {
			const from = revisions.find((item) => item.id === revision.restored_from_revision_id);
			return from ? `Restored revision ${from.revision_no}` : 'Restored an earlier revision';
		}
		case 'update': {
			const changes: string[] = [];
			if (previous && previous.title !== revision.title) changes.push('title');
			if (previous && previous.tags.join('\n') !== revision.tags.join('\n')) changes.push('tags');
			return changes.length > 0
				? `Edited the page, including ${changes.join(' and ')}`
				: 'Edited the page';
		}
	}
}

/** Compares a revision with the current page. Full bodies are sent only as a fallback. */
function buildComparison(revision: KnowledgeRevision, page: KnowledgeHistory['page']) {
	const body = compareText(revision.body_markdown, page.body_markdown);
	return {
		title: revision.title === page.title ? null : { selected: revision.title, current: page.title },
		tags: {
			removed: revision.tags.filter((tag) => !page.tags.includes(tag)),
			added: page.tags.filter((tag) => !revision.tags.includes(tag))
		},
		body,
		fullBodies: body ? null : { selected: revision.body_markdown, current: page.body_markdown }
	};
}

export const load: PageServerLoad = async (event) => {
	await requireStaffUser(event);

	const cursor = event.url.searchParams.get('cursor')?.trim() || null;
	const selectedRevisionId = event.url.searchParams.get('revision')?.trim() || null;
	const statusNotice = event.url.searchParams.get('status')?.trim() || null;

	const reader = { event, source: 'ui' as const, endpoint: '/knowledge/[slug]/history' };

	try {
		const { page, revisions, next_cursor, isHistoricalSlug } = await listKnowledgeHistory(
			reader,
			event.params.slug,
			{ limit: 25, cursor }
		);

		if (isHistoricalSlug && event.request.method === 'GET') {
			redirect(302, `${page.path}/history${event.url.search}`);
		}

		let revision: KnowledgeRevision | null = null;
		let selectedRevisionHtml: string | null = null;
		let selectedRevisionError: string | null = null;

		if (selectedRevisionId) {
			try {
				revision = await getKnowledgeRevision(reader, page.id, selectedRevisionId);
				const keys = extractKnowledgeLinkTitles(revision.body_markdown);
				const linkMap =
					keys.length > 0 ? await resolveKnowledgeTitles(reader, keys) : Object.create(null);
				selectedRevisionHtml = renderKnowledgeMarkdown(revision.body_markdown, linkMap);
			} catch (revErr) {
				if (
					revErr instanceof KnowledgeServiceError &&
					(revErr.status === 400 || revErr.status === 404)
				) {
					selectedRevisionError = revErr.message;
				} else {
					throw revErr;
				}
			}
		}

		const labelled = revision ? [...revisions, revision] : revisions;
		const actors =
			labelled.length > 0
				? await getKnowledgeRevisionActors(reader, page.id, [
						...new Set(labelled.map((item) => item.id))
					])
				: new Map<string, string | null>();
		const isCurrent = (item: KnowledgeRevisionSummary) => item.recorded_at === page.updated_at;

		// Actor, request, and operation identifiers stay on the server.
		return {
			page: {
				id: page.id,
				title: page.title,
				slug: page.slug,
				path: page.path,
				updated_at: page.updated_at,
				deleted_at: page.deleted_at ?? null
			},
			revisions: revisions.map((item, index) => ({
				id: item.id,
				revision_no: item.revision_no,
				operation: item.operation,
				recorded_at: item.recorded_at,
				actor: actorLabel(item, actors),
				summary: summarizeRevision(item, revisions[index + 1], revisions),
				is_current: isCurrent(item)
			})),
			next_cursor,
			cursor,
			selectedRevision: revision && {
				id: revision.id,
				revision_no: revision.revision_no,
				operation: revision.operation,
				recorded_at: revision.recorded_at,
				title: revision.title,
				tags: revision.tags,
				is_deleted: revision.is_deleted,
				actor: actorLabel(revision, actors),
				is_current: isCurrent(revision),
				can_restore: !revision.is_deleted && !isCurrent(revision)
			},
			selectedRevisionHtml,
			comparison: revision && !isCurrent(revision) ? buildComparison(revision, page) : null,
			selectedRevisionError,
			statusNotice
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};

function readTextField(formData: FormData, name: string): string {
	const value = formData.get(name);
	return typeof value === 'string' ? value : '';
}

function readVersionToken(formData: FormData): string {
	const parsed = knowledgeVersionInputSchema.safeParse({
		expected_updated_at: readTextField(formData, 'expected_updated_at')
	});
	if (!parsed.success) {
		throw new KnowledgeServiceError(
			400,
			'validation_error',
			'This page is missing its version. Reload the page and try again.',
			{ fields: [{ field: 'expected_updated_at', code: 'invalid' }] }
		);
	}
	return parsed.data.expected_updated_at;
}

function assertCurrentVersion(page: KnowledgeRecoveryPage, expectedUpdatedAt: string): void {
	if (page.updated_at === expectedUpdatedAt) return;
	throw new KnowledgeServiceError(
		409,
		'version_conflict',
		'This page changed since you loaded it. Review the latest version before trying again.',
		{ current_updated_at: page.updated_at, canonical_path: page.path }
	);
}

async function readRecoveryForm(event: RequestEvent): Promise<FormData> {
	await requireStaffUser(event);
	await requireKnowledgeRecoveryAccess(event);
	return readBoundedFormData(event.request, KNOWLEDGE_ACTION_FORM_MAX_BYTES);
}

export const actions: Actions = {
	delete: async (event) => {
		const reader: KnowledgeReader = { event, source: 'ui', endpoint: '/knowledge/[slug]/history' };
		let currentTitle: string | null = null;

		try {
			const formData = await readRecoveryForm(event);
			const expectedUpdatedAt = readVersionToken(formData);

			const page = await getKnowledgeRecoveryPage(reader, event.params.slug);
			if (page.deleted_at) {
				throw new KnowledgeServiceError(404, 'not_found', 'This page is already deleted.');
			}
			currentTitle = page.title;
			assertCurrentVersion(page, expectedUpdatedAt);
			if (readTextField(formData, 'confirm_title') !== page.title) {
				throw new KnowledgeServiceError(
					400,
					'validation_error',
					'The title does not match. Type the page title exactly as shown.',
					{ fields: [{ field: 'confirm_title', code: 'mismatch' }] }
				);
			}

			const receipt = await deleteKnowledgePage(
				{ event, source: 'ui', endpoint: '/knowledge/[slug]/history' },
				event.params.slug,
				{ expected_updated_at: expectedUpdatedAt }
			);
			redirect(303, `${receipt.path}/history?status=deleted`);
		} catch (err) {
			return knowledgeActionFail(err, { action: 'delete', current_title: currentTitle });
		}
	},

	restore: async (event) => {
		const reader: KnowledgeReader = { event, source: 'ui', endpoint: '/knowledge/[slug]/history' };
		let revisionId: string | undefined;

		try {
			const formData = await readRecoveryForm(event);
			revisionId = readTextField(formData, 'revision_id').trim();
			const expectedUpdatedAt = readVersionToken(formData);

			// The page always comes from the route; a submitted page ID is ignored.
			const page = await getKnowledgeRecoveryPage(reader, event.params.slug);
			assertCurrentVersion(page, expectedUpdatedAt);

			const revision = await getKnowledgeRevisionMetadata(reader, page.id, revisionId);
			if (revision.is_deleted || revision.recorded_at === page.updated_at) {
				throw new KnowledgeServiceError(
					400,
					'validation_error',
					revision.is_deleted
						? 'A deletion record cannot be restored. Choose an earlier revision.'
						: 'This revision is already the current version.',
					{ fields: [{ field: 'revision_id', code: 'invalid' }] }
				);
			}

			const receipt = await restoreKnowledgeRevision(
				{ event, source: 'ui', endpoint: '/knowledge/[slug]/history' },
				page.id,
				revisionId,
				{ expected_updated_at: expectedUpdatedAt }
			);
			redirect(303, receipt.path);
		} catch (err) {
			return knowledgeActionFail(
				err,
				revisionId !== undefined
					? { action: 'restore', revision_id: revisionId }
					: { action: 'restore' }
			);
		}
	}
};
