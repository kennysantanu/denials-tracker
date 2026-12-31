import { Lexer } from 'marked';
import {
	KNOWLEDGE_BODY_SEARCH_MAX_BYTES,
	KNOWLEDGE_HEADING_SEARCH_MAX_BYTES,
	KNOWLEDGE_MAX_SECTIONS,
	KNOWLEDGE_TAG_SEARCH_MAX_BYTES,
	KNOWLEDGE_TITLE_SEARCH_MAX_BYTES,
	generateKnowledgeSlugBase,
	normalizeKnowledgeTitleKey,
	normalizeLineEndings,
	utf8ByteLength
} from './contracts.mjs';
import { normalizeKnowledgeSearchField, normalizeKnowledgeTagsSearchText } from './search.mjs';

/**
 * @typedef {'title' | 'body_markdown' | 'tags'} KnowledgeLintField
 * @typedef {'ssn' | 'labeled_patient_id' | 'labeled_dob' | 'local_record_link'} KnowledgeLintRule
 *
 * @typedef {object} KnowledgeLintIssue
 * @property {KnowledgeLintField} field
 * @property {KnowledgeLintRule} rule
 *
 * @typedef {object} RawKnowledgeSection
 * @property {number} ordinal
 * @property {string | null} heading
 * @property {string} heading_search_text
 * @property {string} content_markdown
 * @property {string} body_visible_text
 * @property {string} body_search_text
 *
 * @typedef {object} ExistingKnowledgeSectionRef
 * @property {string} id
 * @property {number} ordinal
 * @property {string | null} heading
 * @property {string} heading_search_text
 * @property {string} content_markdown
 *
 * @typedef {object} PreparedKnowledgeSection
 * @property {string} id
 * @property {number} ordinal
 * @property {string | null} heading
 * @property {string} content_markdown
 * @property {string} title_search_text
 * @property {string} heading_search_text
 * @property {string} tag_search_text
 * @property {string} body_search_text
 *
 * @typedef {object} SectionManifestEntry
 * @property {string} id
 * @property {number} ordinal
 * @property {string | null} heading
 */

// High-confidence PHI patterns. Never include matched text in reported findings.
const SSN_DASHED_RE = /(?:^|[^\d-])\d{3}-\d{2}-\d{4}(?=$|[^\d-])/;
const SSN_LABELED_RE =
	/\b(?:ssn|social\s+security(?:\s+number)?)\b[\s:#=|-]*\d{3}[\s-]?\d{2}[\s-]?\d{4}\b/i;

const LABELED_PATIENT_ID_RE =
	/\b(?:patient[\s_-]*id|pt[\s_-]*id|mrn|medical[\s_-]*record[\s_-]*(?:number|no\.?|#)|oa[\s_-]*pid)\b(?:[\s]*[:=#|][\s]*|\s+#?)[a-z0-9_-]*\d[a-z0-9_-]*/i;

const LABELED_DOB_RE =
	/\b(?:dob|d\.o\.b\.?|date\s+of\s+birth|birth\s*date)\b[\s:#=|-]*(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2},?\s+\d{2,4})/i;

const LOCAL_RECORD_LINK_TEXT_RE =
	/(?:^|[\s(<"']|https?:\/\/[^\s/]+)(?:(?:\.\.?\/)+|\/)(?:record|patients?|denials?|authorizations|api\/v1\/(?:patients|denials|files))\/\d+(?:[/?#)\s>"']|$)/i;

const LOCAL_RECORD_DEST_RE =
	/(?:^|\/)(?:record|patients?|denials?|authorizations|api\/v1\/(?:patients|denials|files))\/\d+(?:[/?#]|$)/i;

const LOCAL_RECORD_QUERY_RE =
	/(?:^|[?&])(?:patientId|patient_id|denialId|denial_id|authorizationId|authorization_id)=\d+(?:&|#|$)/i;

const HTML_TAG_RE = /<[^>]*>/g;
const HTML_HREF_OR_SRC_RE = /\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

/**
 * Recursively extracts visible text from Marked tokens, excluding Markdown markup
 * and raw link/image destinations while preserving visible link labels and image alt text.
 *
 * @param {readonly Record<string, any>[] | undefined} tokens
 * @returns {string}
 */
export function extractVisibleTextFromTokens(tokens) {
	if (!Array.isArray(tokens) || tokens.length === 0) return '';
	/** @type {string[]} */
	const parts = [];

	/** @param {Record<string, any>} token */
	const visit = (token) => {
		if (!token || typeof token !== 'object') return;
		switch (token.type) {
			case 'space':
			case 'hr':
			case 'br':
				parts.push(' ');
				return;
			case 'codespan':
			case 'code':
			case 'escape':
				if (typeof token.text === 'string' && token.text.length > 0) {
					parts.push(token.text);
				}
				return;
			case 'image':
				if (typeof token.text === 'string' && token.text.length > 0) {
					parts.push(token.text);
				}
				return;
			case 'link':
				if (Array.isArray(token.tokens) && token.tokens.length > 0) {
					for (const child of token.tokens) visit(child);
				} else if (typeof token.text === 'string' && token.text.length > 0) {
					parts.push(token.text);
				}
				return;
			case 'html':
				if (typeof token.text === 'string') {
					const stripped = token.text.replace(HTML_TAG_RE, ' ').trim();
					if (stripped.length > 0) parts.push(stripped);
				}
				return;
			case 'list':
				if (Array.isArray(token.items)) {
					for (const item of token.items) {
						if (Array.isArray(item.tokens)) {
							for (const child of item.tokens) visit(child);
						} else if (typeof item.text === 'string') {
							parts.push(item.text);
						}
					}
				}
				return;
			case 'table':
				if (Array.isArray(token.header)) {
					for (const cell of token.header) {
						if (Array.isArray(cell.tokens)) {
							for (const child of cell.tokens) visit(child);
						} else if (typeof cell.text === 'string') {
							parts.push(cell.text);
						}
					}
				}
				if (Array.isArray(token.rows)) {
					for (const row of token.rows) {
						if (!Array.isArray(row)) continue;
						for (const cell of row) {
							if (Array.isArray(cell.tokens)) {
								for (const child of cell.tokens) visit(child);
							} else if (typeof cell.text === 'string') {
								parts.push(cell.text);
							}
						}
					}
				}
				return;
			default:
				if (Array.isArray(token.tokens) && token.tokens.length > 0) {
					for (const child of token.tokens) visit(child);
				} else if (typeof token.text === 'string' && token.text.length > 0) {
					parts.push(token.text);
				}
		}
	};

	for (const token of tokens) {
		visit(token);
	}

	return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extracts all Markdown link, image, reference-definition, and raw HTML href/src
 * destinations from lexed Marked tokens.
 *
 * @param {any} tokens
 * @returns {string[]}
 */
function extractMarkdownDestinationsFromTokens(tokens) {
	/** @type {string[]} */
	const destinations = [];

	if (tokens.links && typeof tokens.links === 'object') {
		for (const def of Object.values(tokens.links)) {
			if (def && typeof def.href === 'string' && def.href.trim().length > 0) {
				destinations.push(def.href.trim());
			}
		}
	}

	/** @param {Record<string, any>} token */
	const visit = (token) => {
		if (!token || typeof token !== 'object') return;
		if ((token.type === 'link' || token.type === 'image') && typeof token.href === 'string') {
			if (token.href.trim().length > 0) destinations.push(token.href.trim());
		}
		if (token.type === 'html' && typeof token.text === 'string') {
			HTML_HREF_OR_SRC_RE.lastIndex = 0;
			let match;
			while ((match = HTML_HREF_OR_SRC_RE.exec(token.text)) !== null) {
				const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
				if (value.length > 0) destinations.push(value);
			}
		}
		if (Array.isArray(token.tokens)) {
			for (const child of token.tokens) visit(child);
		}
		if (token.type === 'list' && Array.isArray(token.items)) {
			for (const item of token.items) {
				if (Array.isArray(item.tokens)) {
					for (const child of item.tokens) visit(child);
				}
			}
		}
		if (token.type === 'table') {
			for (const cell of token.header ?? []) {
				if (Array.isArray(cell.tokens)) {
					for (const child of cell.tokens) visit(child);
				}
			}
			for (const row of token.rows ?? []) {
				for (const cell of row ?? []) {
					if (Array.isArray(cell.tokens)) {
						for (const child of cell.tokens) visit(child);
					}
				}
			}
		}
	};

	for (const token of tokens) {
		visit(token);
	}

	return destinations;
}

/**
 * Extracts all Markdown link, image, reference-definition, and raw HTML href/src
 * destinations from a Markdown body for PHI linting.
 *
 * @param {string} bodyMarkdown
 * @returns {string[]}
 */
export function extractMarkdownDestinations(bodyMarkdown) {
	const normalized = normalizeLineEndings(bodyMarkdown);
	const lexer = new Lexer({ gfm: true });
	const tokens = lexer.lex(normalized);
	return extractMarkdownDestinationsFromTokens(tokens);
}

/**
 * Splits a Markdown document into preamble and top-level ATX/Setext heading sections
 * using Marked's lexer. Headings inside fenced code blocks, blockquotes, or lists
 * stay inside the enclosing section. Heading-only sections are preserved.
 *
 * @param {string} bodyMarkdown
 * @returns {RawKnowledgeSection[]}
 */
export function splitKnowledgeSections(bodyMarkdown) {
	const normalized = normalizeLineEndings(bodyMarkdown);
	const lexer = new Lexer({ gfm: true });
	const tokens = lexer.lex(normalized);

	/** @type {Array<{ heading: string | null; rawParts: string[]; bodyTokens: Record<string, any>[] }>} */
	const buckets = [];
	/** @type {{ heading: string | null; rawParts: string[]; bodyTokens: Record<string, any>[] } | null} */
	let current = null;

	const flush = () => {
		if (!current) return;
		const content = current.rawParts.join('').trim();
		if (content.length > 0 || current.heading !== null) {
			buckets.push(current);
		}
		current = null;
	};

	for (const token of tokens) {
		if (token.type === 'heading') {
			flush();
			const visibleHeading =
				extractVisibleTextFromTokens(token.tokens) ||
				(typeof token.text === 'string' ? token.text.trim() : '');
			current = {
				heading: visibleHeading.length > 0 ? visibleHeading : null,
				rawParts: [token.raw ?? ''],
				bodyTokens: []
			};
			continue;
		}

		if (!current) {
			if (token.type === 'space' && (token.raw ?? '').trim().length === 0) {
				continue;
			}
			current = {
				heading: null,
				rawParts: [],
				bodyTokens: []
			};
		}

		current.rawParts.push(token.raw ?? '');
		current.bodyTokens.push(token);
	}

	flush();

	return buckets.map((bucket, ordinal) => {
		const content_markdown = bucket.rawParts.join('').trim();
		const heading = bucket.heading;
		const heading_search_text = heading ? normalizeKnowledgeSearchField(heading) : '';
		const body_visible_text = extractVisibleTextFromTokens(bucket.bodyTokens);
		const body_search_text = normalizeKnowledgeSearchField(body_visible_text);

		return {
			ordinal,
			heading,
			heading_search_text,
			content_markdown,
			body_visible_text,
			body_search_text
		};
	});
}

/**
 * Assigns stable UUIDs to prepared sections:
 * 1. Preserves the preamble ID while present.
 * 2. Matches unchanged sections (same normalized heading and identical content) first.
 * 3. Matches uniquely matching normalized headings on the same page.
 * 4. Allocates new UUIDs for ambiguous and new sections.
 *
 * @param {readonly RawKnowledgeSection[]} newSections
 * @param {readonly ExistingKnowledgeSectionRef[]} [existingSections]
 * @param {() => string} [generateUuid]
 * @returns {string[]}
 */
export function assignKnowledgeSectionIds(
	newSections,
	existingSections = [],
	generateUuid = () => globalThis.crypto.randomUUID()
) {
	/** @type {(string | null)[]} */
	const assigned = new Array(newSections.length).fill(null);
	/** @type {Set<string>} */
	const usedExisting = new Set();

	// Pass 0: Keep preamble ID while present.
	if (newSections.length > 0 && newSections[0].heading === null) {
		const existingPreamble = existingSections.find((s) => s.heading === null);
		if (existingPreamble) {
			assigned[0] = existingPreamble.id;
			usedExisting.add(existingPreamble.id);
		}
	}

	// Pass 1: Exact unchanged sections (normalized heading + identical content_markdown).
	for (let i = 0; i < newSections.length; i++) {
		if (assigned[i] !== null || newSections[i].heading === null) continue;
		const candidate = newSections[i];
		const match = existingSections.find(
			(existing) =>
				!usedExisting.has(existing.id) &&
				existing.heading !== null &&
				existing.heading_search_text === candidate.heading_search_text &&
				existing.content_markdown === candidate.content_markdown
		);
		if (match) {
			assigned[i] = match.id;
			usedExisting.add(match.id);
		}
	}

	// Pass 2: Uniquely matching normalized headings among remaining sections.
	/** @type {Map<string, number[]>} */
	const remainingNewByHeading = new Map();
	for (let i = 0; i < newSections.length; i++) {
		if (assigned[i] !== null || newSections[i].heading === null) continue;
		const key = newSections[i].heading_search_text;
		if (!key) continue;
		const list = remainingNewByHeading.get(key) ?? [];
		list.push(i);
		remainingNewByHeading.set(key, list);
	}

	/** @type {Map<string, ExistingKnowledgeSectionRef[]>} */
	const remainingExistingByHeading = new Map();
	for (const existing of existingSections) {
		if (usedExisting.has(existing.id) || existing.heading === null) continue;
		const key = existing.heading_search_text;
		if (!key) continue;
		const list = remainingExistingByHeading.get(key) ?? [];
		list.push(existing);
		remainingExistingByHeading.set(key, list);
	}

	for (const [headingKey, newIndices] of remainingNewByHeading.entries()) {
		if (newIndices.length !== 1) continue;
		const existingMatches = remainingExistingByHeading.get(headingKey);
		if (!existingMatches || existingMatches.length !== 1) continue;
		assigned[newIndices[0]] = existingMatches[0].id;
		usedExisting.add(existingMatches[0].id);
	}

	// Pass 3: New UUIDs for new and ambiguous sections.
	return assigned.map((id) => id ?? generateUuid());
}

/**
 * Safely decodes URI components without throwing on malformed percent sequences.
 *
 * @param {string} value
 * @returns {string}
 */
function safeDecodeUri(value) {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/**
 * Scans a string for high-confidence PHI patterns and records safe rule codes.
 *
 * @param {string} text
 * @param {KnowledgeLintField} field
 * @param {Set<string>} seen
 * @param {KnowledgeLintIssue[]} issues
 */
function lintTextField(text, field, seen, issues) {
	if (!text) return;
	const normalized = text.normalize('NFKC');

	/** @param {KnowledgeLintRule} rule */
	const record = (rule) => {
		const key = `${field}:${rule}`;
		if (seen.has(key)) return;
		seen.add(key);
		issues.push({ field, rule });
	};

	if (SSN_DASHED_RE.test(normalized) || SSN_LABELED_RE.test(normalized)) {
		record('ssn');
	}
	if (LABELED_PATIENT_ID_RE.test(normalized)) {
		record('labeled_patient_id');
	}
	if (LABELED_DOB_RE.test(normalized)) {
		record('labeled_dob');
	}
	if (LOCAL_RECORD_LINK_TEXT_RE.test(normalized) || LOCAL_RECORD_QUERY_RE.test(normalized)) {
		record('local_record_link');
	}
}

/**
 * Scans a Markdown destination (link href, image src, or HTML attribute) for
 * high-confidence PHI and local patient/denial/authorization record links.
 *
 * @param {string} destination
 * @param {Set<string>} seen
 * @param {KnowledgeLintIssue[]} issues
 */
function lintDestination(destination, seen, issues) {
	const candidates = [destination, safeDecodeUri(destination)];
	for (const candidate of candidates) {
		const trimmed = candidate.trim();
		if (LOCAL_RECORD_DEST_RE.test(trimmed) || LOCAL_RECORD_QUERY_RE.test(trimmed)) {
			const key = 'body_markdown:local_record_link';
			if (!seen.has(key)) {
				seen.add(key);
				issues.push({ field: 'body_markdown', rule: 'local_record_link' });
			}
		}
		lintTextField(trimmed, 'body_markdown', seen, issues);
	}
}

/**
 * Lints titles, tags, Markdown body text, and Markdown destinations for
 * high-confidence PHI patterns. Returns only safe field and rule codes.
 *
 * @param {{ title: string; body_markdown: string; tags: readonly string[] }} draft
 * @returns {{ ok: boolean; issues: KnowledgeLintIssue[] }}
 */
export function lintKnowledgeContent(draft) {
	/** @type {Set<string>} */
	const seen = new Set();
	/** @type {KnowledgeLintIssue[]} */
	const issues = [];

	lintTextField(draft.title, 'title', seen, issues);

	for (const tag of draft.tags) {
		lintTextField(tag, 'tags', seen, issues);
	}

	const normalizedBody = normalizeLineEndings(draft.body_markdown);
	lintTextField(normalizedBody, 'body_markdown', seen, issues);

	const lexer = new Lexer({ gfm: true });
	const tokens = lexer.lex(normalizedBody);
	const visibleBodyText = extractVisibleTextFromTokens(tokens);
	lintTextField(visibleBodyText, 'body_markdown', seen, issues);

	const destinations = extractMarkdownDestinationsFromTokens(tokens);
	for (const destination of destinations) {
		lintDestination(destination, seen, issues);
	}

	return {
		ok: issues.length === 0,
		issues
	};
}

/**
 * Prepares validated page fields into database-ready section rows, search fields,
 * slug base, title key, section manifest, and PHI lint findings.
 *
 * @param {{
 *   title: string;
 *   body_markdown: string;
 *   tags: readonly string[];
 *   pageId?: string;
 *   existingSections?: readonly ExistingKnowledgeSectionRef[];
 *   restoredSectionManifest?: readonly SectionManifestEntry[];
 *   generateUuid?: () => string;
 * }} input
 * @returns {{
 *   title: string;
 *   title_key: string;
 *   slug_base: string;
 *   body_markdown: string;
 *   tags: string[];
 *   sections: PreparedKnowledgeSection[];
 *   section_manifest: SectionManifestEntry[];
 *   lint: { ok: boolean; issues: KnowledgeLintIssue[] };
 *   errors: Array<{ field: string; message: string }>;
 * }}
 */
export function prepareKnowledgePageContent(input) {
	const title = input.title.trim();
	const title_key = normalizeKnowledgeTitleKey(title);
	const body_markdown = normalizeLineEndings(input.body_markdown);
	const tags = [...input.tags];
	const slug_base = generateKnowledgeSlugBase(title, input.pageId);
	const generateUuid = input.generateUuid ?? (() => globalThis.crypto.randomUUID());

	/** @type {Array<{ field: string; message: string }>} */
	const errors = [];

	const lint = lintKnowledgeContent({ title, body_markdown, tags });
	const rawSections = splitKnowledgeSections(body_markdown);

	if (rawSections.length === 0) {
		errors.push({ field: 'body_markdown', message: 'Body must contain indexable content' });
	}
	if (rawSections.length > KNOWLEDGE_MAX_SECTIONS) {
		errors.push({
			field: 'body_markdown',
			message: `Body cannot exceed ${KNOWLEDGE_MAX_SECTIONS} sections`
		});
	}

	const title_search_text = normalizeKnowledgeSearchField(title);
	const tag_search_text = normalizeKnowledgeTagsSearchText(tags);

	if (utf8ByteLength(title_search_text) > KNOWLEDGE_TITLE_SEARCH_MAX_BYTES) {
		errors.push({ field: 'title', message: 'Normalized title search text exceeds size limit' });
	}
	if (utf8ByteLength(tag_search_text) > KNOWLEDGE_TAG_SEARCH_MAX_BYTES) {
		errors.push({ field: 'tags', message: 'Normalized tag search text exceeds size limit' });
	}

	/** @type {string[]} */
	let sectionIds;
	if (Array.isArray(input.restoredSectionManifest) && input.restoredSectionManifest.length > 0) {
		sectionIds = rawSections.map((_, index) => {
			const restored = input.restoredSectionManifest?.[index];
			return restored?.id ?? generateUuid();
		});
	} else {
		sectionIds = assignKnowledgeSectionIds(rawSections, input.existingSections ?? [], generateUuid);
	}

	/** @type {PreparedKnowledgeSection[]} */
	const sections = [];
	/** @type {SectionManifestEntry[]} */
	const section_manifest = [];

	for (let i = 0; i < rawSections.length; i++) {
		const raw = rawSections[i];
		const id = sectionIds[i];

		if (utf8ByteLength(raw.heading_search_text) > KNOWLEDGE_HEADING_SEARCH_MAX_BYTES) {
			errors.push({
				field: 'body_markdown',
				message: 'Section heading search text exceeds size limit'
			});
		}
		if (utf8ByteLength(raw.body_search_text) > KNOWLEDGE_BODY_SEARCH_MAX_BYTES) {
			errors.push({
				field: 'body_markdown',
				message: 'Section body search text exceeds size limit'
			});
		}

		sections.push({
			id,
			ordinal: raw.ordinal,
			heading: raw.heading,
			content_markdown: raw.content_markdown,
			title_search_text,
			heading_search_text: raw.heading_search_text,
			tag_search_text,
			body_search_text: raw.body_search_text
		});
		section_manifest.push({
			id,
			ordinal: raw.ordinal,
			heading: raw.heading
		});
	}

	return {
		title,
		title_key,
		slug_base,
		body_markdown,
		tags,
		sections,
		section_manifest,
		lint,
		errors
	};
}
