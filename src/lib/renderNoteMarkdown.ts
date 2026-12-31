import { Marked, type Token, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import sanitizeHtml from 'sanitize-html';
import {
	KNOWLEDGE_RESOLVE_MAX_TITLES,
	KNOWLEDGE_TITLE_MAX_LENGTH,
	hasDisallowedTitleCharacters,
	knowledgePagePath,
	knowledgeSlugSchema,
	knowledgeUuidSchema,
	normalizeKnowledgeTitleKey,
	normalizeLineEndings
} from '$lib/knowledge/contracts.mjs';

export interface NoteKnowledgeLinkTarget {
	slug: string;
	title?: string;
	path?: string;
}

export type NoteKnowledgeLinkMap = Record<string, NoteKnowledgeLinkTarget>;

export interface KnowledgeRenderSection {
	id: string;
	ordinal: number;
	heading: string | null;
	content_markdown: string;
}

const ALLOWED_SCHEMES = ['http', 'https', 'mailto'];
const BASE_ALLOWED_TAGS = [
	'p',
	'br',
	'strong',
	'em',
	'del',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'blockquote',
	'hr',
	'ul',
	'ol',
	'li',
	'pre',
	'code',
	'a'
];
const KB_EXTRA_TAGS = ['table', 'thead', 'tbody', 'tr', 'th', 'td'];

const KNOWLEDGE_PATH_RE =
	/^\/knowledge\/[a-z0-9]+(?:-[a-z0-9]+)*(?:#kb-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;
const KNOWLEDGE_LINK_MATCH_RE = /^\[\[([^\r\n]+?)\]\]/;
const HTML_OPEN_ANCHOR_RE = /<a\b[^>]*>/gi;
const HTML_CLOSE_ANCHOR_RE = /<\/a\s*>/gi;

interface KnowledgeLinkToken {
	type: 'knowledgeLink';
	raw: string;
	label: string;
	key: string;
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function lookupLinkTarget(
	linkMap: NoteKnowledgeLinkMap,
	key: string
): NoteKnowledgeLinkTarget | null {
	if (!Object.prototype.hasOwnProperty.call(linkMap, key)) return null;
	const target = linkMap[key];
	if (!target || typeof target !== 'object') return null;
	return target;
}

function createKnowledgeMarked(linkMap: NoteKnowledgeLinkMap | null): Marked {
	const instance = new Marked({ gfm: true, breaks: true });

	const knowledgeLinkExtension: TokenizerAndRendererExtension = {
		name: 'knowledgeLink',
		level: 'inline',
		start(src: string) {
			let offset = 0;
			while (offset < src.length) {
				const idx = src.indexOf('[[', offset);
				if (idx === -1) return undefined;
				// Skip triple-or-more opening brackets so `[[[foo]]]` is not partially matched
				if (src[idx + 2] === '[') {
					offset = idx + 1;
					continue;
				}
				return idx;
			}
			return undefined;
		},
		tokenizer(src: string): KnowledgeLinkToken | undefined {
			const match = KNOWLEDGE_LINK_MATCH_RE.exec(src);
			if (!match) return undefined;

			const inner = match[1];
			const trimmed = inner.trim();
			if (
				trimmed.length === 0 ||
				trimmed.length > KNOWLEDGE_TITLE_MAX_LENGTH ||
				hasDisallowedTitleCharacters(trimmed)
			) {
				return undefined;
			}

			const key = normalizeKnowledgeTitleKey(trimmed);
			if (!key) return undefined;

			return {
				type: 'knowledgeLink',
				raw: match[0],
				label: trimmed,
				key
			};
		},
		renderer(rawToken) {
			const token = rawToken as unknown as KnowledgeLinkToken;
			if (!linkMap) return escapeHtml(token.raw);

			const target = lookupLinkTarget(linkMap, token.key);
			if (!target) return escapeHtml(token.raw);

			const slugCheck = knowledgeSlugSchema.safeParse(target.slug);
			if (!slugCheck.success) return escapeHtml(token.raw);

			const href = knowledgePagePath(slugCheck.data);
			return `<a href="${href}" class="knowledge-link">${escapeHtml(token.label)}</a>`;
		}
	};

	instance.use({ extensions: [knowledgeLinkExtension] });
	return instance;
}

/**
 * Walks lexed tokens and downgrades any `knowledgeLink` nested inside a
 * Markdown link, image, or raw HTML `<a>...</a>` element back to literal text.
 */
function stripKnowledgeLinksInsideAnchors(
	tokens: Token[],
	state = { inLink: false, htmlAnchorDepth: 0 }
): void {
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i] as Token & {
			tokens?: Token[];
			items?: Array<{ tokens?: Token[] }>;
			header?: Array<{ tokens?: Token[] }>;
			rows?: Array<Array<{ tokens?: Token[] }>>;
			text?: string;
		};

		if (token.type === 'html' && typeof token.text === 'string') {
			const opens = token.text.match(HTML_OPEN_ANCHOR_RE)?.length ?? 0;
			const closes = token.text.match(HTML_CLOSE_ANCHOR_RE)?.length ?? 0;
			state.htmlAnchorDepth = Math.max(0, state.htmlAnchorDepth + opens - closes);
			continue;
		}

		if (token.type === 'knowledgeLink') {
			let insideBrokenBracketLink = false;
			if (!state.inLink && state.htmlAnchorDepth === 0) {
				// CommonMark's link rule stops at nested `[[...]]` inside `[label](url)`,
				// splitting `[outer [[Title]]](url)` into `[outer ` + knowledgeLink + `](url)`.
				const prev = tokens[i - 1] as { type?: string; raw?: string } | undefined;
				const next = tokens[i + 1] as { type?: string; raw?: string } | undefined;
				const prevRaw = typeof prev?.raw === 'string' ? prev.raw : '';
				const nextRaw = typeof next?.raw === 'string' ? next.raw : '';
				const lastOpen = prevRaw.lastIndexOf('[');
				const lastClose = prevRaw.lastIndexOf(']');
				if (lastOpen > lastClose && /^[^\r\n\[]*\]\(/.test(nextRaw)) {
					insideBrokenBracketLink = true;
				}
			}

			if (state.inLink || state.htmlAnchorDepth > 0 || insideBrokenBracketLink) {
				tokens[i] = {
					type: 'text',
					raw: token.raw,
					text: token.raw
				} as Tokens.Text;
			}
			continue;
		}

		if (token.type === 'link' || token.type === 'image') {
			if (Array.isArray(token.tokens)) {
				const prev = state.inLink;
				state.inLink = true;
				stripKnowledgeLinksInsideAnchors(token.tokens, state);
				state.inLink = prev;
			}
			continue;
		}

		if (token.type === 'list' && Array.isArray(token.items)) {
			for (const item of token.items) {
				if (Array.isArray(item.tokens)) {
					stripKnowledgeLinksInsideAnchors(item.tokens, state);
				}
			}
			continue;
		}

		if (token.type === 'table') {
			if (Array.isArray(token.header)) {
				for (const cell of token.header) {
					if (Array.isArray(cell.tokens)) {
						stripKnowledgeLinksInsideAnchors(cell.tokens, state);
					}
				}
			}
			if (Array.isArray(token.rows)) {
				for (const row of token.rows) {
					for (const cell of row) {
						if (Array.isArray(cell.tokens)) {
							stripKnowledgeLinksInsideAnchors(cell.tokens, state);
						}
					}
				}
			}
			continue;
		}

		if (Array.isArray(token.tokens)) {
			stripKnowledgeLinksInsideAnchors(token.tokens, state);
		}
	}
}

/**
 * Extracts unique normalized `[[Title]]` keys from Markdown while skipping
 * code blocks, inline code, raw HTML, and existing links. Bounded by `maxKeys`.
 */
export function extractKnowledgeLinkTitles(
	markdown: string,
	maxKeys = KNOWLEDGE_RESOLVE_MAX_TITLES
): string[] {
	if (!markdown || !markdown.includes('[[')) return [];

	const instance = createKnowledgeMarked(null);
	const tokens = instance.lexer(normalizeLineEndings(markdown));
	stripKnowledgeLinksInsideAnchors(tokens);

	const keys: string[] = [];
	const seen = new Set<string>();

	const visit = (list: Token[]) => {
		for (const raw of list) {
			if (keys.length >= maxKeys) return;
			const token = raw as Token & {
				tokens?: Token[];
				items?: Array<{ tokens?: Token[] }>;
				header?: Array<{ tokens?: Token[] }>;
				rows?: Array<Array<{ tokens?: Token[] }>>;
				key?: string;
			};

			if (token.type === 'knowledgeLink' && typeof token.key === 'string') {
				if (!seen.has(token.key)) {
					seen.add(token.key);
					keys.push(token.key);
				}
				continue;
			}
			if (token.type === 'list' && Array.isArray(token.items)) {
				for (const item of token.items) {
					if (Array.isArray(item.tokens)) visit(item.tokens);
				}
				continue;
			}
			if (token.type === 'table') {
				for (const cell of token.header ?? []) {
					if (Array.isArray(cell.tokens)) visit(cell.tokens);
				}
				for (const row of token.rows ?? []) {
					for (const cell of row) {
						if (Array.isArray(cell.tokens)) visit(cell.tokens);
					}
				}
				continue;
			}
			if (Array.isArray(token.tokens)) {
				visit(token.tokens);
			}
		}
	};

	visit(tokens);
	return keys;
}

/**
 * Extracts unique normalized `[[Title]]` keys across multiple note strings in a
 * single bounded batch for server-side resolution.
 */
export function extractKnowledgeLinkTitlesFromMany(
	texts: readonly (string | null | undefined)[],
	maxKeys = KNOWLEDGE_RESOLVE_MAX_TITLES
): string[] {
	const result: string[] = [];
	const seen = new Set<string>();

	for (const text of texts) {
		if (!text || result.length >= maxKeys) continue;
		const extracted = extractKnowledgeLinkTitles(text, maxKeys - result.length);
		for (const key of extracted) {
			if (seen.has(key)) continue;
			seen.add(key);
			result.push(key);
			if (result.length >= maxKeys) break;
		}
	}

	return result;
}

function sanitizeRenderedHtml(
	rawHtml: string,
	options: {
		allowKnowledgePaths: boolean;
		allowTables?: boolean;
		allowedSectionIds?: Set<string>;
	}
): string {
	const allowedTags = [
		...BASE_ALLOWED_TAGS,
		...(options.allowTables ? KB_EXTRA_TAGS : []),
		...(options.allowedSectionIds ? ['section'] : [])
	];

	const allowedAttributes: Record<string, string[]> = {
		a: ['href', 'rel', 'class']
	};
	if (options.allowedSectionIds) {
		allowedAttributes.section = ['id', 'class'];
	}

	return sanitizeHtml(rawHtml, {
		allowedTags,
		allowedAttributes,
		allowedClasses: {
			a: ['knowledge-link'],
			section: ['kb-section', 'scroll-mt-6']
		},
		allowedSchemes: ALLOWED_SCHEMES,
		allowedSchemesByTag: {
			a: ALLOWED_SCHEMES
		},
		allowProtocolRelative: false,
		disallowedTagsMode: 'discard',
		transformTags: {
			a: (_tagName, attribs) => {
				const href = typeof attribs.href === 'string' ? attribs.href.trim() : '';
				const nextAttribs: Record<string, string> = {};

				if (href) {
					const isExternal = /^(https?:|mailto:)/i.test(href);
					const isAllowedKbPath = options.allowKnowledgePaths && KNOWLEDGE_PATH_RE.test(href);
					if (isExternal || isAllowedKbPath) {
						nextAttribs.href = href;
						nextAttribs.rel = 'noopener noreferrer';
						if (isAllowedKbPath && attribs.class === 'knowledge-link') {
							nextAttribs.class = 'knowledge-link';
						}
					}
				}

				if (!nextAttribs.href) {
					nextAttribs.rel = 'noopener noreferrer';
				}

				return {
					tagName: 'a',
					attribs: nextAttribs
				};
			},
			section: (_tagName, attribs) => {
				const id = typeof attribs.id === 'string' ? attribs.id : '';
				const nextAttribs: Record<string, string> = {};
				if (options.allowedSectionIds && options.allowedSectionIds.has(id)) {
					nextAttribs.id = id;
					nextAttribs.class = 'kb-section scroll-mt-6';
				}
				return {
					tagName: 'section',
					attribs: nextAttribs
				};
			}
		}
	});
}

function renderMarkdownInternal(
	markdown: string,
	linkMap: NoteKnowledgeLinkMap | undefined,
	options: { allowTables?: boolean } = {}
): string {
	const normalized = normalizeLineEndings(markdown);

	if (!linkMap) {
		const plainInstance = new Marked({ gfm: true, breaks: true });
		const raw = plainInstance.parse(normalized, { async: false }) as string;
		return sanitizeRenderedHtml(raw, {
			allowKnowledgePaths: false,
			allowTables: options.allowTables
		});
	}

	const kbInstance = createKnowledgeMarked(linkMap);
	const tokens = kbInstance.lexer(normalized);
	stripKnowledgeLinksInsideAnchors(tokens);
	const raw = kbInstance.parser(tokens);

	return sanitizeRenderedHtml(raw, {
		allowKnowledgePaths: true,
		allowTables: options.allowTables
	});
}

/**
 * Renders Markdown for notes. Pass `linkMap` to opt into resolving `[[Page Title]]`
 * links against the supplied canonical slug map. Omitting `linkMap` preserves
 * plain Markdown rendering without knowledge-link parsing.
 */
export function renderNoteMarkdown(markdown: string, linkMap?: NoteKnowledgeLinkMap): string {
	return renderMarkdownInternal(markdown, linkMap, { allowTables: false });
}

/**
 * Renders a Knowledge Base page from its prepared sections, wrapping each
 * sanitized section in a renderer-generated `id="kb-<uuid>"` anchor while
 * rejecting any user-authored `id` attributes.
 */
export function renderKnowledgeSections(
	sections: readonly KnowledgeRenderSection[],
	linkMap: NoteKnowledgeLinkMap = Object.create(null)
): string {
	const allowedSectionIds = new Set<string>();
	const renderedParts: string[] = [];

	for (const section of sections) {
		// Sanitize section Markdown first with no `id` or `<section>` allowed, so
		// author-supplied HTML cannot spoof renderer-generated `kb-<uuid>` anchors.
		const innerHtml = renderMarkdownInternal(section.content_markdown, linkMap, {
			allowTables: true
		});

		const validId = knowledgeUuidSchema.safeParse(section.id);
		if (validId.success) {
			const anchorId = `kb-${validId.data}`;
			allowedSectionIds.add(anchorId);
			renderedParts.push(`<section id="${anchorId}" class="kb-section scroll-mt-6">${innerHtml}</section>`);
		} else {
			renderedParts.push(innerHtml);
		}
	}

	// Final sanitize-html pass ensures only renderer-generated section IDs survive.
	return sanitizeRenderedHtml(renderedParts.join('\n'), {
		allowKnowledgePaths: true,
		allowTables: true,
		allowedSectionIds
	});
}
