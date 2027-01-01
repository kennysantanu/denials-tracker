import { KNOWLEDGE_QUERY_MIN_LENGTH, normalizeKnowledgeTag } from '$lib/knowledge/contracts.mjs';
import {
	KNOWLEDGE_LANDING_SEARCH_LIMIT,
	toKnowledgeSearchRow,
	type KnowledgeListRow,
	type KnowledgeSearchRow
} from '$lib/knowledge/presentation';
import { loadKnowledgeBrowse } from '$lib/server/knowledge/browse';
import {
	canManageKnowledge,
	listKnowledgeTags,
	searchKnowledge
} from '$lib/server/knowledge/service';
import { requireStaffUser, rethrowKnowledgeLoadError } from '$lib/server/knowledge/forms';
import type { PageServerLoad } from './$types';

const RAIL_TAG_LIMIT = 12;
const DIRECTORY_TAG_LIMIT = 500;

export const load: PageServerLoad = async (event) => {
	await requireStaffUser(event);

	const rawQ = event.url.searchParams.get('q')?.trim() ?? '';
	const rawTag = event.url.searchParams.get('tag')?.trim() ?? '';
	const cursor = event.url.searchParams.get('cursor')?.trim() || null;

	const activeTag = rawTag ? normalizeKnowledgeTag(rawTag) : null;
	const invalidTag = rawTag.length > 0 && activeTag === null;
	const shortQuery = rawQ.length > 0 && rawQ.length < KNOWLEDGE_QUERY_MIN_LENGTH;

	const reader = { event, source: 'ui' as const, endpoint: '/knowledge' };

	try {
		const [tagsRes, canManage] = await Promise.all([
			listKnowledgeTags(reader, { limit: DIRECTORY_TAG_LIMIT }),
			canManageKnowledge(reader)
		]);

		// The rail shows the most used tags; the directory lists the rest.
		const tags = [...tagsRes.tags]
			.sort((a, b) => b.page_count - a.page_count || (a.tag < b.tag ? -1 : 1))
			.slice(0, RAIL_TAG_LIMIT);

		const base = {
			query: rawQ,
			activeTag,
			cursor: null as string | null,
			pages: [] as KnowledgeListRow[],
			next_cursor: null as string | null,
			recent: [] as KnowledgeListRow[],
			sections: [] as KnowledgeSearchRow[],
			sectionCount: 0,
			tags,
			canManage,
			queryError: null as string | null
		};

		if (invalidTag) {
			return { ...base, mode: 'list' as const, queryError: 'Invalid tag filter.' };
		}

		if (shortQuery) {
			return {
				...base,
				mode: 'search' as const,
				queryError: `Search query must be at least ${KNOWLEDGE_QUERY_MIN_LENGTH} characters.`
			};
		}

		if (rawQ.length > 0) {
			const searchRes = await searchKnowledge(reader, {
				q: rawQ,
				tag: activeTag,
				limit: KNOWLEDGE_LANDING_SEARCH_LIMIT
			});
			return {
				...base,
				mode: 'search' as const,
				sections: searchRes.sections.map(toKnowledgeSearchRow),
				sectionCount: searchRes.count
			};
		}

		const browse = await loadKnowledgeBrowse(reader, { tag: activeTag, cursor });
		return { ...base, mode: 'list' as const, cursor, ...browse };
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};
