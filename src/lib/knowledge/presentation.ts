import { knowledgeExcerpt } from './excerpt';

/** Sections requested by the landing search; the service returns no total count. */
export const KNOWLEDGE_LANDING_SEARCH_LIMIT = 20;

export interface KnowledgeListRow {
	id: string;
	title: string;
	path: string;
	tags: string[];
	updated_at: string;
	excerpt: string | null;
}

export interface KnowledgeSearchRow {
	citation_id: string;
	title: string;
	heading: string | null;
	excerpt: string | null;
	updated: string;
	path: string;
}

export interface KnowledgeBrowseResult {
	pages: KnowledgeListRow[];
	next_cursor: string | null;
	recent: KnowledgeListRow[];
}

/** Maps a search section (service or JSON API shape) to the landing row it renders as. */
export function toKnowledgeSearchRow(section: {
	citation_id: string;
	title: string;
	heading: string | null;
	content: string;
	updated: string;
	path: string;
}): KnowledgeSearchRow {
	return {
		citation_id: section.citation_id,
		title: section.title,
		heading: section.heading,
		excerpt: knowledgeExcerpt(section.content),
		updated: section.updated,
		path: section.path
	};
}
