import { z } from 'zod';

export const KNOWLEDGE_TITLE_MIN_LENGTH = 1;
export const KNOWLEDGE_TITLE_MAX_LENGTH = 120;
export const KNOWLEDGE_TITLE_KEY_MAX_LENGTH = 240;
export const KNOWLEDGE_SLUG_MAX_LENGTH = 100;
export const KNOWLEDGE_TAG_MAX_COUNT = 12;
export const KNOWLEDGE_TAG_MAX_LENGTH = 40;
export const KNOWLEDGE_BODY_MAX_BYTES = 256 * 1024;
export const KNOWLEDGE_MAX_SECTIONS = 250;

export const KNOWLEDGE_TITLE_SEARCH_MAX_BYTES = 1024;
export const KNOWLEDGE_HEADING_SEARCH_MAX_BYTES = 2048;
export const KNOWLEDGE_TAG_SEARCH_MAX_BYTES = 2048;
export const KNOWLEDGE_BODY_SEARCH_MAX_BYTES = 256 * 1024;

export const KNOWLEDGE_QUERY_MIN_LENGTH = 2;
export const KNOWLEDGE_QUERY_MAX_LENGTH = 300;
export const KNOWLEDGE_SUGGEST_TITLE_PREFIX_MAX = 120;
export const KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX = 40;
export const KNOWLEDGE_SUGGEST_MAX_LIMIT = 10;
export const KNOWLEDGE_LIST_DEFAULT_LIMIT = 25;
export const KNOWLEDGE_LIST_MAX_LIMIT = 100;
export const KNOWLEDGE_HISTORY_DEFAULT_LIMIT = 25;
export const KNOWLEDGE_HISTORY_MAX_LIMIT = 100;
export const KNOWLEDGE_SEARCH_DEFAULT_LIMIT = 20;
export const KNOWLEDGE_SEARCH_MAX_LIMIT = 50;
export const KNOWLEDGE_RESOLVE_MAX_TITLES = 100;
export const KNOWLEDGE_REQUEST_MAX_BYTES = 320 * 1024;
export const KNOWLEDGE_SUGGEST_REQUEST_MAX_BYTES = 8 * 1024;
export const KNOWLEDGE_FORM_MAX_BYTES = 1024 * 1024;
export const KNOWLEDGE_ACTION_FORM_MAX_BYTES = 16 * 1024;

export const KNOWLEDGE_SOURCES = /** @type {const} */ (['ui', 'api', 'ai', 'import']);
export const KNOWLEDGE_OPERATIONS = /** @type {const} */ ([
	'create',
	'update',
	'delete',
	'restore',
	'import'
]);

export const KNOWLEDGE_RESERVED_SLUGS = new Set(['new', 'tags', 'history']);

export const TITLE_RESERVED_MESSAGE =
	'This title is reserved. Choose another title or contact a Knowledge Base administrator.';

const textEncoder = new TextEncoder();

// Control characters (C0, DEL, C1) and Unicode line/paragraph separators.
// eslint-disable-next-line no-control-regex
const TITLE_DISALLOWED_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
const KNOWLEDGE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KNOWLEDGE_TAG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMBINING_DIACRITICS_RE = /[\u0300-\u036f]/g;

/**
 * Computes UTF-8 byte length using standard Web APIs (Node and Worker safe).
 *
 * @param {string} value
 * @returns {number}
 */
export function utf8ByteLength(value) {
	return textEncoder.encode(value).length;
}

/**
 * Normalizes CRLF and CR line endings to LF while preserving formatting.
 *
 * @param {string} value
 * @returns {string}
 */
export function normalizeLineEndings(value) {
	return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * Checks whether a trimmed title contains disallowed control characters, line breaks,
 * or knowledge-link delimiters (`[[`, `]]`, or leading `[` / trailing `]`).
 *
 * @param {string} title
 * @returns {boolean}
 */
export function hasDisallowedTitleCharacters(title) {
	if (TITLE_DISALLOWED_CONTROL_RE.test(title)) return true;
	if (title.includes('[[') || title.includes(']]')) return true;
	if (title.startsWith('[') || title.endsWith(']')) return true;
	return false;
}

/**
 * Produces the canonical bytewise-comparable `title_key` using Unicode NFKC,
 * whitespace collapse, and locale-independent lowercase.
 *
 * @param {string} title
 * @returns {string}
 */
export function normalizeKnowledgeTitleKey(title) {
	return title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Folds Latin diacritics and special characters into an ASCII lowercase slug stem.
 * Falls back to `page-<pageId>` when the title has no ASCII stem.
 *
 * @param {string} title
 * @param {string} [pageId]
 * @returns {string}
 */
export function generateKnowledgeSlugBase(title, pageId) {
	const folded = title
		.normalize('NFKD')
		.replace(COMBINING_DIACRITICS_RE, '')
		.replace(/ß/g, 'ss')
		.replace(/[æÆ]/g, 'ae')
		.replace(/[œŒ]/g, 'oe')
		.replace(/[øØ]/g, 'o')
		.replace(/[đĐ]/g, 'd')
		.replace(/[łŁ]/g, 'l')
		.toLowerCase();

	let stem = folded
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, KNOWLEDGE_SLUG_MAX_LENGTH)
		.replace(/-+$/g, '');

	if (stem.length === 0) {
		const suffix =
			typeof pageId === 'string' && pageId.trim().length > 0
				? pageId
						.toLowerCase()
						.replace(/[^a-z0-9-]+/g, '')
						.replace(/^-+|-+$/g, '')
				: 'untitled';
		stem = `page-${suffix}`.slice(0, KNOWLEDGE_SLUG_MAX_LENGTH).replace(/-+$/g, '');
	}

	return stem;
}

/**
 * Allocates a slug from a normalized base, avoiding reserved slugs and any slug
 * already taken according to `isTaken`. Matches transactional SQL collision logic.
 *
 * @param {string} slugBase
 * @param {(candidate: string) => boolean} isTaken
 * @returns {string}
 */
export function allocateKnowledgeSlug(slugBase, isTaken) {
	const cleanBase = slugBase
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, KNOWLEDGE_SLUG_MAX_LENGTH)
		.replace(/-+$/g, '');

	const base = cleanBase.length > 0 ? cleanBase : 'page';

	if (!KNOWLEDGE_RESERVED_SLUGS.has(base) && !isTaken(base)) {
		return base;
	}

	for (let suffix = 2; suffix < 100000; suffix++) {
		const suffixText = `-${suffix}`;
		const maxStemLen = KNOWLEDGE_SLUG_MAX_LENGTH - suffixText.length;
		const stem = base.slice(0, maxStemLen).replace(/-+$/g, '') || 'page';
		const candidate = `${stem}${suffixText}`;
		if (!KNOWLEDGE_RESERVED_SLUGS.has(candidate) && !isTaken(candidate)) {
			return candidate;
		}
	}

	throw new Error('Unable to allocate unique knowledge slug');
}

/**
 * Normalizes a single tag into a lowercase hyphenated ASCII token of 1..40 chars.
 * Returns null if the input normalizes to empty or exceeds the maximum length.
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeKnowledgeTag(raw) {
	if (typeof raw !== 'string') return null;
	if (TITLE_DISALLOWED_CONTROL_RE.test(raw)) return null;
	const normalized = raw
		.normalize('NFKD')
		.replace(COMBINING_DIACRITICS_RE, '')
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	if (normalized.length === 0 || normalized.length > KNOWLEDGE_TAG_MAX_LENGTH) {
		return null;
	}
	return normalized;
}

/**
 * Normalizes, deduplicates, and sorts a list of raw tags, reporting any rejected
 * values (invalid characters/empty, exceeding 40 chars, or beyond the 12-tag cap).
 *
 * @param {readonly unknown[]} rawTags
 * @returns {{ tags: string[]; rejected: string[] }}
 */
export function parseAndNormalizeTags(rawTags) {
	/** @type {Set<string>} */
	const unique = new Set();
	/** @type {string[]} */
	const rejected = [];

	for (const raw of rawTags) {
		const display = typeof raw === 'string' ? raw : String(raw);
		const normalized = normalizeKnowledgeTag(raw);
		if (normalized === null) {
			rejected.push(display);
			continue;
		}
		unique.add(normalized);
	}

	const sorted = [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	if (sorted.length > KNOWLEDGE_TAG_MAX_COUNT) {
		const overflow = sorted.slice(KNOWLEDGE_TAG_MAX_COUNT);
		for (const item of overflow) {
			rejected.push(item);
		}
		return {
			tags: sorted.slice(0, KNOWLEDGE_TAG_MAX_COUNT),
			rejected
		};
	}

	return { tags: sorted, rejected };
}

/**
 * @param {string} slug
 * @returns {string}
 */
export function knowledgePagePath(slug) {
	return `/knowledge/${slug}`;
}

/**
 * @param {string} slug
 * @param {string} sectionId
 * @returns {string}
 */
export function knowledgeSectionPath(slug, sectionId) {
	return `/knowledge/${slug}#kb-${sectionId}`;
}

/**
 * @param {string} pageId
 * @param {string} sectionId
 * @returns {string}
 */
export function knowledgeCitationId(pageId, sectionId) {
	return `kb:${pageId}:${sectionId}`;
}

/**
 * Preserves the exact database `updated_at` timestamp string without parsing
 * or reformatting through JavaScript `Date` (retains microsecond precision).
 */
export const opaqueUpdatedAtSchema = z
	.string({ message: 'Concurrency token is required' })
	.refine((v) => v.trim().length > 0, 'Concurrency token is required')
	.refine((v) => v.length <= 64, 'Invalid concurrency token');

export const knowledgeUuidSchema = z
	.string({ message: 'ID must be a valid UUID' })
	.regex(UUID_RE, 'ID must be a valid UUID');

export const knowledgeSlugSchema = z
	.string({ message: 'Slug is required' })
	.trim()
	.min(1, 'Slug is required')
	.max(KNOWLEDGE_SLUG_MAX_LENGTH, `Slug must be ${KNOWLEDGE_SLUG_MAX_LENGTH} characters or fewer`)
	.regex(KNOWLEDGE_SLUG_RE, 'Slug must use lowercase letters, numbers, and hyphens');

export const knowledgeTitleSchema = z
	.string({ message: 'Title is required' })
	.trim()
	.min(KNOWLEDGE_TITLE_MIN_LENGTH, 'Title is required')
	.max(
		KNOWLEDGE_TITLE_MAX_LENGTH,
		`Title must be ${KNOWLEDGE_TITLE_MAX_LENGTH} characters or fewer`
	)
	.refine(
		(v) => !hasDisallowedTitleCharacters(v),
		'Title cannot contain control characters, line breaks, or link delimiters'
	)
	.refine(
		(v) => normalizeKnowledgeTitleKey(v).length <= KNOWLEDGE_TITLE_KEY_MAX_LENGTH,
		'Normalized title is too long'
	);

export const knowledgeTagSchema = z
	.string({ message: 'Tag must be text' })
	.transform((val, ctx) => {
		const normalized = normalizeKnowledgeTag(val);
		if (normalized === null || !KNOWLEDGE_TAG_RE.test(normalized)) {
			ctx.addIssue({
				code: 'custom',
				message: `Tag must normalize to 1-${KNOWLEDGE_TAG_MAX_LENGTH} lowercase letters, numbers, or hyphens`
			});
			return z.NEVER;
		}
		return normalized;
	});

export const knowledgeTagsSchema = z
	.array(knowledgeTagSchema, { message: 'Tags must be a list of strings' })
	.transform((tags, ctx) => {
		const deduped = [...new Set(tags)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		if (deduped.length > KNOWLEDGE_TAG_MAX_COUNT) {
			ctx.addIssue({
				code: 'custom',
				message: `At most ${KNOWLEDGE_TAG_MAX_COUNT} tags are allowed`
			});
			return z.NEVER;
		}
		return deduped;
	});

export const knowledgeBodySchema = z
	.string({ message: 'Body is required' })
	.refine((v) => !v.includes('\u0000'), 'Body cannot contain NUL characters')
	.transform((v) => normalizeLineEndings(v))
	.refine((v) => v.trim().length > 0, 'Body cannot be blank')
	.refine(
		(v) => utf8ByteLength(v) <= KNOWLEDGE_BODY_MAX_BYTES,
		`Body must be at most ${KNOWLEDGE_BODY_MAX_BYTES} bytes (256 KiB)`
	);

export const knowledgeDraftSchema = z
	.object({
		title: knowledgeTitleSchema,
		body_markdown: knowledgeBodySchema,
		tags: knowledgeTagsSchema.default([])
	})
	.strict();

export const versionedKnowledgeDraftSchema = z
	.object({
		title: knowledgeTitleSchema,
		body_markdown: knowledgeBodySchema,
		tags: knowledgeTagsSchema.default([]),
		expected_updated_at: opaqueUpdatedAtSchema
	})
	.strict();

export const knowledgeVersionInputSchema = z
	.object({
		expected_updated_at: opaqueUpdatedAtSchema
	})
	.strict();

const optionalTagFilterSchema = z.preprocess((val) => {
	if (val === undefined || val === null) return null;
	if (typeof val === 'string') {
		const trimmed = val.trim();
		return trimmed.length === 0 ? null : trimmed;
	}
	return val;
}, knowledgeTagSchema.nullable());

const optionalCursorSchema = z.preprocess((val) => {
	if (val === undefined || val === null) return null;
	if (typeof val === 'string') {
		const trimmed = val.trim();
		return trimmed.length === 0 ? null : trimmed;
	}
	return val;
}, z.string().max(512, 'Invalid cursor').nullable());

export const listKnowledgeInputSchema = z
	.object({
		tag: optionalTagFilterSchema.optional().default(null),
		limit: z
			.number()
			.int()
			.min(1)
			.max(KNOWLEDGE_LIST_MAX_LIMIT)
			.optional()
			.default(KNOWLEDGE_LIST_DEFAULT_LIMIT),
		cursor: optionalCursorSchema.optional().default(null)
	})
	.strict();

export const searchKnowledgeInputSchema = z
	.object({
		q: z
			.string({ message: 'Search query is required' })
			.trim()
			.min(
				KNOWLEDGE_QUERY_MIN_LENGTH,
				`Search query must be at least ${KNOWLEDGE_QUERY_MIN_LENGTH} characters`
			)
			.max(
				KNOWLEDGE_QUERY_MAX_LENGTH,
				`Search query must be ${KNOWLEDGE_QUERY_MAX_LENGTH} characters or fewer`
			),
		tag: optionalTagFilterSchema.optional().default(null),
		limit: z
			.number()
			.int()
			.min(1)
			.max(KNOWLEDGE_SEARCH_MAX_LIMIT)
			.optional()
			.default(KNOWLEDGE_SEARCH_DEFAULT_LIMIT)
	})
	.strict();

export const tagListInputSchema = z
	.object({
		limit: z.number().int().min(1).max(500).optional().default(200)
	})
	.strict();

export const suggestKnowledgeInputSchema = z
	.object({
		kind: z.enum(['title', 'tag']),
		prefix: z.string({ message: 'Prefix must be text' }),
		limit: z
			.number()
			.int()
			.min(1)
			.max(KNOWLEDGE_SUGGEST_MAX_LIMIT)
			.optional()
			.default(KNOWLEDGE_SUGGEST_MAX_LIMIT)
	})
	.strict()
	.superRefine((data, ctx) => {
		const max =
			data.kind === 'title' ? KNOWLEDGE_SUGGEST_TITLE_PREFIX_MAX : KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX;
		if (data.prefix.length > max) {
			ctx.addIssue({
				code: 'custom',
				path: ['prefix'],
				message: `Prefix must be ${max} characters or fewer`
			});
		}
	});

export const historyInputSchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(KNOWLEDGE_HISTORY_MAX_LIMIT)
			.optional()
			.default(KNOWLEDGE_HISTORY_DEFAULT_LIMIT),
		cursor: optionalCursorSchema.optional().default(null)
	})
	.strict();

export const resolveTitlesInputSchema = z
	.array(z.string().max(KNOWLEDGE_TITLE_KEY_MAX_LENGTH))
	.max(
		KNOWLEDGE_RESOLVE_MAX_TITLES,
		`At most ${KNOWLEDGE_RESOLVE_MAX_TITLES} titles can be resolved per request`
	);
