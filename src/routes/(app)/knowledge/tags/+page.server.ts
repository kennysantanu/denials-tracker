import {
	KNOWLEDGE_SUGGEST_MAX_LIMIT,
	KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX,
	normalizeKnowledgeTag
} from '$lib/knowledge/contracts.mjs';
import { listKnowledgeTags, suggestKnowledge } from '$lib/server/knowledge/service';
import { requireStaffUser, rethrowKnowledgeLoadError } from '$lib/server/knowledge/forms';
import type { PageServerLoad } from './$types';

const DIRECTORY_TAG_LIMIT = 500;

export const load: PageServerLoad = async (event) => {
	await requireStaffUser(event);

	const reader = { event, source: 'ui' as const, endpoint: '/knowledge/tags' };
	const prefix = event.url.searchParams.get('prefix')?.trim() ?? '';
	// Landing query carried through so choosing a tag keeps the current search.
	const query = event.url.searchParams.get('q')?.trim() ?? '';

	try {
		if (prefix) {
			const base = { tags: [], directoryLimitReached: false, prefix, query };
			if (
				prefix.length > KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX ||
				normalizeKnowledgeTag(prefix) === null
			) {
				return {
					...base,
					suggestions: [] as string[],
					suggestionLimitReached: false,
					prefixError: `Enter up to ${KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX} letters, numbers, or hyphens.`
				};
			}
			const result = await suggestKnowledge(reader, {
				kind: 'tag',
				prefix,
				limit: KNOWLEDGE_SUGGEST_MAX_LIMIT
			});
			const suggestions = result.kind === 'tag' ? result.suggestions.map((entry) => entry.tag) : [];
			return {
				...base,
				suggestions,
				suggestionLimitReached: suggestions.length >= KNOWLEDGE_SUGGEST_MAX_LIMIT,
				prefixError: null
			};
		}

		const result = await listKnowledgeTags(reader, { limit: DIRECTORY_TAG_LIMIT });
		return {
			tags: result.tags,
			directoryLimitReached: result.tags.length >= DIRECTORY_TAG_LIMIT,
			prefix,
			query,
			suggestions: null,
			suggestionLimitReached: false,
			prefixError: null
		};
	} catch (err) {
		rethrowKnowledgeLoadError(err, event.url);
	}
};
