export const KNOWLEDGE_SEARCH_MAX_TERMS = 16;
export const KNOWLEDGE_SEARCH_MAX_CANDIDATE_TERMS = 64;
export const KNOWLEDGE_SEARCH_MAX_CODE_PHRASES = 8;
export const KNOWLEDGE_SEARCH_MAX_TOKEN_LENGTH = 64;

const SEARCH_TOKEN_RE = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu;
const ALL_DIGITS_RE = /^[0-9]+$/;
const HAS_LETTER_RE = /\p{L}/u;
const HAS_DIGIT_RE = /[0-9]/;
const JOINED_CODE_RUN_RE =
	/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[-–—/_][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)+/gu;

/**
 * Shared search tokenizer for indexed titles, headings, tags, bodies, and queries.
 * Normalizes with NFKC, lowercases locale-independently, preserves leading zeroes,
 * and treats punctuation, quotes, hyphens, slashes, and whitespace as separators.
 *
 * @param {string | null | undefined} text
 * @returns {string[]}
 */
export function tokenizeKnowledgeSearch(text) {
	if (typeof text !== 'string' || text.length === 0) return [];
	const normalized = text.normalize('NFKC').toLowerCase();
	const matches = normalized.match(SEARCH_TOKEN_RE);
	if (!matches) return [];
	return matches.map((token) =>
		token.length > KNOWLEDGE_SEARCH_MAX_TOKEN_LENGTH
			? token.slice(0, KNOWLEDGE_SEARCH_MAX_TOKEN_LENGTH)
			: token
	);
}

/**
 * Normalizes a single document field into space-separated tokens in original order.
 *
 * @param {string | null | undefined} text
 * @returns {string}
 */
export function normalizeKnowledgeSearchField(text) {
	return tokenizeKnowledgeSearch(text).join(' ');
}

/**
 * Tokenizes each tag individually before joining with single spaces.
 *
 * @param {readonly string[] | null | undefined} tags
 * @returns {string}
 */
export function normalizeKnowledgeTagsSearchText(tags) {
	if (!Array.isArray(tags) || tags.length === 0) return '';
	/** @type {string[]} */
	const tokens = [];
	for (const tag of tags) {
		for (const token of tokenizeKnowledgeSearch(tag)) {
			tokens.push(token);
		}
	}
	return tokens.join(' ');
}

/**
 * Returns true when a search token consists solely of ASCII digits.
 *
 * @param {string} token
 * @returns {boolean}
 */
export function isAllDigitKnowledgeToken(token) {
	return ALL_DIGITS_RE.test(token);
}

/**
 * Extracts consecutive code-token sequences that should be checked as adjacent
 * exact phrases in `search_simple` (for example `co 45` for `CO-45` or `carc 197`
 * for `CARC 197`).
 *
 * @param {string | null | undefined} query
 * @returns {string[]}
 */
export function extractAdjacentCodePhrases(query) {
	if (typeof query !== 'string' || query.length === 0) return [];
	const normalized = query.normalize('NFKC').toLowerCase();
	/** @type {string[]} */
	const phrases = [];
	const seen = new Set();

	/** @param {string[]} parts */
	const addPhrase = (parts) => {
		if (parts.length < 2 || parts.length > 4) return;
		const phrase = parts.join(' ');
		if (seen.has(phrase)) return;
		seen.add(phrase);
		phrases.push(phrase);
	};

	const joinedMatches = normalized.match(JOINED_CODE_RUN_RE) ?? [];
	for (const run of joinedMatches) {
		if (phrases.length >= KNOWLEDGE_SEARCH_MAX_CODE_PHRASES) break;
		const parts = tokenizeKnowledgeSearch(run);
		if (parts.length >= 2 && parts.some((part) => HAS_DIGIT_RE.test(part))) {
			addPhrase(parts);
		}
	}

	const tokens = tokenizeKnowledgeSearch(normalized);
	for (let i = 0; i < tokens.length - 1; i++) {
		if (phrases.length >= KNOWLEDGE_SEARCH_MAX_CODE_PHRASES) break;
		const left = tokens[i];
		const right = tokens[i + 1];
		if (HAS_LETTER_RE.test(left) && !HAS_DIGIT_RE.test(left) && ALL_DIGITS_RE.test(right)) {
			addPhrase([left, right]);
		}
	}

	return phrases;
}

/**
 * Prepares a raw user or AI search query for the Postgres search RPC.
 * Keeps the full token sequence for exact title/heading comparison, deduplicates
 * candidate terms in first-seen order, and extracts adjacent code-token phrases.
 *
 * @param {string | null | undefined} query
 * @returns {{
 *   tokens: string[];
 *   normalizedQuery: string;
 *   terms: string[];
 *   codePhrases: string[];
 * }}
 */
export function prepareKnowledgeSearchQuery(query) {
	const tokens = tokenizeKnowledgeSearch(query);
	const normalizedQuery = tokens.join(' ');
	/** @type {string[]} */
	const terms = [];
	const seen = new Set();

	for (const token of tokens) {
		if (seen.has(token)) continue;
		seen.add(token);
		terms.push(token);
		if (terms.length >= KNOWLEDGE_SEARCH_MAX_CANDIDATE_TERMS) break;
	}

	const codePhrases = extractAdjacentCodePhrases(query);

	return {
		tokens,
		normalizedQuery,
		terms,
		codePhrases
	};
}
