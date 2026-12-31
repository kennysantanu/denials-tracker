import {
	KNOWLEDGE_QUERY_MIN_LENGTH,
	normalizeKnowledgeTag
} from '$lib/knowledge/contracts.mjs';
import {
	canManageKnowledge,
	listKnowledgePages,
	listKnowledgeTags,
	searchKnowledge
} from '$lib/server/knowledge/service';
import { requireStaffUser, rethrowKnowledgeLoadError } from '$lib/server/knowledge/forms';
import type { PageServerLoad } from './$types';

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
			listKnowledgeTags(reader, { limit: 24 }),
			canManageKnowledge(reader)
		]);

		if (invalidTag) {
			return {
				mode: 'list' as const,
				query: rawQ,
				activeTag: null,
				cursor: null,
				pages: [],
				next_cursor: null,
				sections: [],
				sectionCount: 0,
				retrievedAt: null,
				tags: tagsRes.tags,
				canManage,
				queryError: 'Invalid tag filter.'
			};
		}

		if (shortQuery) {
			return {
				mode: 'search' as const,
				query: rawQ,
				activeTag,
				cursor: null,
				pages: [],
				next_cursor: null,
				sections: [],
				sectionCount: 0,
				retrievedAt: null,
				tags: tagsRes.tags,
				canManage,
				queryError: `Search query must be at least ${KNOWLEDGE_QUERY_MIN_LENGTH} characters.`
			};
		}

		if (rawQ.length >= KNOWLEDGE_QUERY_MIN_LENGTH) {
			const searchRes = await searchKnowledge(reader, {
				q: rawQ,
				tag: activeTag,
				limit: 20
			});

			return {
				mode: 'search' as const,
				query: rawQ,
				activeTag,
				cursor: null,
				pages: [],
				next_cursor: null,
				sections: searchRes.sections,
				sectionCount: searchRes.count,
				retrievedAt: searchRes.retrieved_at,
				tags: tagsRes.tags,
				canManage,
				queryError: null
			};
		}

		const listRes = await listKnowledgePages(reader, {
			tag: activeTag,
			limit: 25,
			cursor
		});

		return {
			mode: 'list' as const,
			query: '',
			activeTag,
			cursor,
			pages: listRes.pages,
			next_cursor: listRes.next_cursor,
			sections: [],
			sectionCount: 0,
			retrievedAt: null,
			tags: tagsRes.tags,
			canManage,
			queryError: null
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};
