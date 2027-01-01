import type { KnowledgeBrowseResult, KnowledgeListRow } from '$lib/knowledge/presentation';
import { listKnowledgePages, type KnowledgeReader } from '$lib/server/knowledge/service';

const LANDING_PAGE_SIZE = 25;

/**
 * Enriched landing list shared by the page load and the internal browse handler,
 * so both perform the same single authorized, audited list operation.
 */
export async function loadKnowledgeBrowse(
	reader: KnowledgeReader,
	input: { tag?: string | null; cursor?: string | null }
): Promise<KnowledgeBrowseResult> {
	const result = await listKnowledgePages(
		reader,
		{ tag: input.tag, cursor: input.cursor, limit: LANDING_PAGE_SIZE },
		{ excerpts: true, recent: true }
	);

	const toRow = (page: (typeof result.pages)[number]): KnowledgeListRow => ({
		id: page.id,
		title: page.title,
		path: page.path,
		tags: page.tags,
		updated_at: page.updated_at,
		excerpt: result.excerpts?.get(page.id) ?? null
	});

	return {
		pages: result.pages.map(toRow),
		next_cursor: result.next_cursor,
		recent: (result.recent ?? []).map(toRow)
	};
}
