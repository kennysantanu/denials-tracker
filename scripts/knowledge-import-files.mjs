import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Lexer } from 'marked';
import {
	KNOWLEDGE_BODY_MAX_BYTES,
	KNOWLEDGE_MAX_SECTIONS,
	KNOWLEDGE_RESERVED_SLUGS,
	allocateKnowledgeSlug,
	generateKnowledgeSlugBase,
	knowledgePagePath,
	knowledgeSectionPath,
	knowledgeTitleSchema,
	normalizeKnowledgeTitleKey,
	normalizeLineEndings,
	parseAndNormalizeTags,
	utf8ByteLength
} from '../src/lib/knowledge/contracts.mjs';
import {
	prepareKnowledgePageContent,
	splitKnowledgeSections
} from '../src/lib/knowledge/content.mjs';
import { normalizeKnowledgeSearchField } from '../src/lib/knowledge/search.mjs';

export const IMPORT_MAX_FILES = 500;
export const IMPORT_MAX_FILE_BYTES = KNOWLEDGE_BODY_MAX_BYTES;
export const IMPORT_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
export const IMPORT_MAX_DEPTH = 8;

const KNOWN_FRONTMATTER_KEYS = new Set(['title', 'tags', 'aliases', 'updated', 'confidence']);
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const EXTERNAL_OR_SPECIAL_HREF_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/knowledge\/)/i;
const HTML_HREF_OR_SRC_RE = /\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

/**
 * @param {string} value
 * @returns {string}
 */
function unquote(value) {
	const trimmed = value.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

/**
 * Validates that a YYYY-MM-DD string is an actual calendar date.
 *
 * @param {string | null | undefined} value
 * @returns {boolean}
 */
export function isValidIsoCalendarDate(value) {
	if (typeof value !== 'string') return false;
	const match = ISO_DATE_RE.exec(value.trim());
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
	);
}

/**
 * Parses YAML-like frontmatter used by clinic Markdown documents: scalar values,
 * inline lists (`tags: [a, b]`), and dash lists. Strips frontmatter from body and
 * reports `confidence` and any unknown keys.
 *
 * @param {string} raw
 * @returns {{
 *   frontmatter: {
 *     title: string | null;
 *     tags: string[];
 *     aliases: string[];
 *     updated: string | null;
 *     confidence: string | null;
 *     unknownFields: string[];
 *   };
 *   ignoredFrontmatterFields: string[];
 *   body: string;
 * }}
 */
export function parseImportFrontmatter(raw) {
	const normalized = normalizeLineEndings(raw);
	const empty = {
		title: null,
		tags: /** @type {string[]} */ ([]),
		aliases: /** @type {string[]} */ ([]),
		updated: null,
		confidence: null,
		unknownFields: /** @type {string[]} */ ([])
	};

	if (!normalized.startsWith('---\n')) {
		return { frontmatter: empty, ignoredFrontmatterFields: [], body: normalized };
	}

	const closing = normalized.indexOf('\n---', 4);
	if (closing === -1) {
		return { frontmatter: empty, ignoredFrontmatterFields: [], body: normalized };
	}

	const afterClosing = normalized.slice(closing + 4);
	if (afterClosing.length > 0 && !afterClosing.startsWith('\n')) {
		return { frontmatter: empty, ignoredFrontmatterFields: [], body: normalized };
	}

	const block = normalized.slice(4, closing);
	const body = afterClosing.replace(/^\n+/, '');

	/** @type {Map<string, string | string[]>} */
	const fields = new Map();
	/** @type {string | null} */
	let listKey = null;

	for (const line of block.split('\n')) {
		const dashItem = line.match(/^\s+-\s+(.*)$/);
		if (dashItem && listKey) {
			const current = fields.get(listKey);
			if (Array.isArray(current)) {
				const item = unquote(dashItem[1]);
				if (item.length > 0) current.push(item);
			}
			continue;
		}
		const pair = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
		if (!pair) {
			listKey = null;
			continue;
		}
		const key = pair[1].toLowerCase();
		const value = pair[2];
		if (value === '') {
			fields.set(key, []);
			listKey = key;
		} else if (value.startsWith('[') && value.endsWith(']')) {
			const items = value
				.slice(1, -1)
				.split(',')
				.map(unquote)
				.filter((item) => item.length > 0);
			fields.set(key, items);
			listKey = null;
		} else {
			fields.set(key, unquote(value));
			listKey = null;
		}
	}

	/** @param {string} key */
	const scalar = (key) => {
		const val = fields.get(key);
		return typeof val === 'string' && val.length > 0 ? val : null;
	};
	/** @param {string} key */
	const list = (key) => {
		const val = fields.get(key);
		if (Array.isArray(val)) return val;
		return typeof val === 'string' && val.length > 0 ? [val] : [];
	};

	/** @type {string[]} */
	const unknownFields = [];
	/** @type {string[]} */
	const ignoredFrontmatterFields = [];

	for (const key of fields.keys()) {
		if (!KNOWN_FRONTMATTER_KEYS.has(key)) {
			unknownFields.push(key);
			ignoredFrontmatterFields.push(key);
		} else if (key === 'confidence') {
			ignoredFrontmatterFields.push('confidence');
		}
	}

	unknownFields.sort();
	ignoredFrontmatterFields.sort();

	return {
		frontmatter: {
			title: scalar('title'),
			tags: list('tags'),
			aliases: list('aliases'),
			updated: scalar('updated'),
			confidence: scalar('confidence'),
			unknownFields
		},
		ignoredFrontmatterFields,
		body
	};
}

/**
 * Checks whether `candidate` (canonicalized) stays inside `root` (canonicalized).
 *
 * @param {string} root
 * @param {string} candidate
 * @returns {boolean}
 */
export function isWithinImportRoot(root, candidate) {
	const norm = (/** @type {string} */ value) =>
		process.platform === 'win32' ? value.toLowerCase() : value;
	const relative = path.relative(norm(root), norm(candidate));
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Computes normalized POSIX relative path.
 *
 * @param {string} root
 * @param {string} target
 * @returns {string}
 */
export function toPosixRelativePath(root, target) {
	return path.relative(root, target).split(path.sep).join('/');
}

/**
 * Bytewise comparator for deterministic relative-path ordering.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareBytewise(a, b) {
	return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Enumerates Markdown files under `root` in stable normalized relative-path order.
 * Never follows symlinks (even in-root symlinks); records every symlink, unsupported
 * entry, unreadable file, and bound violation in `skipped` with a pending disposition.
 *
 * @param {string} root
 * @param {{
 *   maxFiles?: number;
 *   maxFileBytes?: number;
 *   maxTotalBytes?: number;
 *   maxDepth?: number;
 * }} [options]
 * @returns {Promise<{
 *   realRoot: string;
 *   files: Array<{
 *     sourceKey: string;
 *     sourceSha256: string;
 *     modifiedOn: string;
 *     byteSize: number;
 *     rawText: string;
 *   }>;
 *   skipped: Array<{
 *     relativePath: string;
 *     reason: string;
 *     disposition: string;
 *   }>;
 *   bytesTotal: number;
 * }>}
 */
export async function scanKnowledgeImportRoot(root, options = {}) {
	const maxFiles = options.maxFiles ?? IMPORT_MAX_FILES;
	const maxFileBytes = options.maxFileBytes ?? IMPORT_MAX_FILE_BYTES;
	const maxTotalBytes = options.maxTotalBytes ?? IMPORT_MAX_TOTAL_BYTES;
	const maxDepth = options.maxDepth ?? IMPORT_MAX_DEPTH;

	const realRoot = await fs.realpath(root);
	const rootStat = await fs.stat(realRoot);
	if (!rootStat.isDirectory()) {
		throw new Error(`Import root is not a directory: ${root}`);
	}

	/** @type {Array<{ sourceKey: string; sourceSha256: string; modifiedOn: string; byteSize: number; rawText: string }>} */
	const files = [];
	/** @type {Array<{ relativePath: string; reason: string; disposition: string }>} */
	const skipped = [];
	let bytesTotal = 0;

	/**
	 * @param {string} dir
	 * @param {number} depth
	 */
	async function walk(dir, depth) {
		/** @type {import('node:fs').Dirent[]} */
		let entries;
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch {
			skipped.push({
				relativePath: toPosixRelativePath(realRoot, dir) || '.',
				reason: 'unreadable',
				disposition: 'pending'
			});
			return;
		}

		entries.sort((a, b) => compareBytewise(a.name, b.name));

		for (const entry of entries) {
			const fullPath = path.join(dir, entry.name);
			const relPath = toPosixRelativePath(realRoot, fullPath);

			if (entry.isSymbolicLink()) {
				skipped.push({
					relativePath: relPath,
					reason: 'symlink',
					disposition: 'pending'
				});
				continue;
			}

			if (entry.isDirectory()) {
				if (depth >= maxDepth) {
					skipped.push({
						relativePath: relPath,
						reason: 'exceeds_depth_limit',
						disposition: 'pending'
					});
					continue;
				}
				await walk(fullPath, depth + 1);
				continue;
			}

			if (!entry.isFile()) {
				skipped.push({
					relativePath: relPath,
					reason: 'unsupported_entry',
					disposition: 'pending'
				});
				continue;
			}

			if (!entry.name.toLowerCase().endsWith('.md')) {
				skipped.push({
					relativePath: relPath,
					reason: 'unsupported_entry',
					disposition: 'pending'
				});
				continue;
			}

			try {
				const realFile = await fs.realpath(fullPath);
				if (!isWithinImportRoot(realRoot, realFile)) {
					skipped.push({
						relativePath: relPath,
						reason: 'outside_root',
						disposition: 'pending'
					});
					continue;
				}

				const stat = await fs.stat(realFile);
				if (stat.size > maxFileBytes) {
					skipped.push({
						relativePath: relPath,
						reason: 'exceeds_file_byte_limit',
						disposition: 'pending'
					});
					continue;
				}

				if (files.length >= maxFiles) {
					skipped.push({
						relativePath: relPath,
						reason: 'exceeds_file_count_limit',
						disposition: 'pending'
					});
					continue;
				}

				if (bytesTotal + stat.size > maxTotalBytes) {
					skipped.push({
						relativePath: relPath,
						reason: 'exceeds_total_byte_limit',
						disposition: 'pending'
					});
					continue;
				}

				const buffer = await fs.readFile(realFile);
				const sourceSha256 = createHash('sha256').update(buffer).digest('hex');
				const rawText = buffer.toString('utf8');

				files.push({
					sourceKey: relPath,
					sourceSha256,
					modifiedOn: stat.mtime.toISOString().slice(0, 10),
					byteSize: buffer.byteLength,
					rawText
				});
				bytesTotal += buffer.byteLength;
			} catch {
				skipped.push({
					relativePath: relPath,
					reason: 'unreadable',
					disposition: 'pending'
				});
			}
		}
	}

	await walk(realRoot, 0);

	files.sort((a, b) => compareBytewise(a.sourceKey, b.sourceKey));
	skipped.sort((a, b) => compareBytewise(a.relativePath, b.relativePath));

	return { realRoot, files, skipped, bytesTotal };
}

/**
 * Generates normalized Markdown heading anchor slugs for matching legacy `#anchor` links.
 *
 * @param {string} heading
 * @returns {string[]}
 */
export function headingAnchorCandidates(heading) {
	const folded = heading
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase();

	const gfm = folded
		.replace(/[^a-z0-9\s-]/g, '')
		.trim()
		.replace(/\s+/g, '-');
	const collapsed = folded.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

	return [...new Set([gfm, collapsed].filter((s) => s.length > 0))];
}

/**
 * Splits a Markdown document into code (fenced or inline) and non-code segments
 * so link rewriting never alters code blocks or inline code spans.
 *
 * @param {string} markdown
 * @returns {Array<{ isCode: boolean; text: string }>}
 */
function splitCodeAwareSegments(markdown) {
	/** @type {Array<{ isCode: boolean; text: string }>} */
	const segments = [];
	const lines = markdown.split('\n');
	/** @type {string[]} */
	let textBuffer = [];
	/** @type {string[]} */
	let codeBuffer = [];
	/** @type {string | null} */
	let fenceChar = null;
	let fenceLen = 0;

	const flushText = () => {
		if (textBuffer.length === 0) return;
		const chunk = textBuffer.join('');
		// Split inline backtick spans inside plain text segments.
		let i = 0;
		let plainStart = 0;
		while (i < chunk.length) {
			if (chunk[i] === '`') {
				let tickCount = 0;
				while (i + tickCount < chunk.length && chunk[i + tickCount] === '`') tickCount++;
				const close = chunk.indexOf('`'.repeat(tickCount), i + tickCount);
				if (close !== -1) {
					if (i > plainStart) {
						segments.push({ isCode: false, text: chunk.slice(plainStart, i) });
					}
					segments.push({ isCode: true, text: chunk.slice(i, close + tickCount) });
					i = close + tickCount;
					plainStart = i;
					continue;
				}
				i += tickCount;
				continue;
			}
			i++;
		}
		if (plainStart < chunk.length) {
			segments.push({ isCode: false, text: chunk.slice(plainStart) });
		}
		textBuffer = [];
	};

	const flushCode = () => {
		if (codeBuffer.length === 0) return;
		segments.push({ isCode: true, text: codeBuffer.join('') });
		codeBuffer = [];
	};

	for (let idx = 0; idx < lines.length; idx++) {
		const line = lines[idx];
		const suffix = idx < lines.length - 1 ? '\n' : '';
		const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);

		if (fenceChar === null) {
			if (fenceMatch) {
				flushText();
				fenceChar = fenceMatch[1][0];
				fenceLen = fenceMatch[1].length;
				codeBuffer.push(line + suffix);
			} else {
				textBuffer.push(line + suffix);
			}
		} else {
			codeBuffer.push(line + suffix);
			const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
			if (closeRe.test(line)) {
				flushCode();
				fenceChar = null;
				fenceLen = 0;
			}
		}
	}

	flushText();
	flushCode();

	return segments;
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
 * Normalizes a link destination for accounting between inline rewriting and
 * post-rewrite Marked destination inspection.
 *
 * @param {string} href
 * @returns {string}
 */
function normalizeHrefForAccounting(href) {
	return safeDecodeUri(href.trim());
}

/**
 * Checks whether the character at `index` is preceded by an odd number of backslashes.
 *
 * @param {string} text
 * @param {number} index
 * @returns {boolean}
 */
function isEscaped(text, index) {
	let slashes = 0;
	for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
		slashes++;
	}
	return slashes % 2 === 1;
}

/**
 * Scans an inline Markdown link destination starting at the opening `(` index,
 * supporting angle-bracketed destinations (`<guide (v2).md>`), balanced
 * parentheses (`guide (v2).md`), and optional link titles.
 *
 * @param {string} text
 * @param {number} openParenIdx
 * @returns {{ closeParenIdx: number; rawHref: string; titleSuffix: string } | null}
 */
function parseInlineLinkDestination(text, openParenIdx) {
	let i = openParenIdx + 1;
	while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
	if (i >= text.length || text[i] === '\n') return null;

	let rawHref = '';
	if (text[i] === '<') {
		i++;
		const start = i;
		while (i < text.length && text[i] !== '>' && text[i] !== '\n') {
			if (text[i] === '\\' && i + 1 < text.length) {
				i += 2;
				continue;
			}
			i++;
		}
		if (i >= text.length || text[i] !== '>') return null;
		rawHref = text.slice(start, i);
		i++;
	} else {
		const start = i;
		let parenDepth = 0;
		while (i < text.length) {
			const ch = text[i];
			if (ch === '\n' || ch === '\r') return null;
			if (ch === '\\' && i + 1 < text.length) {
				i += 2;
				continue;
			}
			if (ch === '(') {
				parenDepth++;
				i++;
				continue;
			}
			if (ch === ')') {
				if (parenDepth === 0) break;
				parenDepth--;
				i++;
				continue;
			}
			if (ch === ' ' || ch === '\t') {
				if (parenDepth === 0) break;
				// Spaces inside balanced parentheses (e.g. `guide (v2).md`)
			}
			i++;
		}
		rawHref = text.slice(start, i);
		// Handle unbracketed paths containing spaces before balanced parens, e.g. `guide (v2).md`
		if (
			(text[i] === ' ' || text[i] === '\t') &&
			!rawHref.toLowerCase().endsWith('.md') &&
			!rawHref.includes('#')
		) {
			const rest = text.slice(i);
			const parenMdMatch = rest.match(/^([^)\n]*\([^)\n]*\)[^)\n]*\.md(?:#[^\s)\n]*)?)(?=\s|\))/i);
			if (parenMdMatch) {
				rawHref += parenMdMatch[1];
				i += parenMdMatch[1].length;
			}
		}
	}

	const titleStart = i;
	// Parse optional whitespace + optional title until closing `)`.
	while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
	if (i < text.length && text[i] === ')') {
		return {
			closeParenIdx: i,
			rawHref: rawHref.trim(),
			titleSuffix: text.slice(titleStart, i)
		};
	}

	if (i < text.length && (text[i] === '"' || text[i] === "'" || text[i] === '(')) {
		const quoteEnd = text[i] === '(' ? ')' : text[i];
		i++;
		while (i < text.length && text[i] !== quoteEnd) {
			if (text[i] === '\n') return null;
			if (text[i] === '\\' && i + 1 < text.length) {
				i += 2;
				continue;
			}
			i++;
		}
		if (i >= text.length || text[i] !== quoteEnd) return null;
		i++;
		while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
		if (i < text.length && text[i] === ')') {
			return {
				closeParenIdx: i,
				rawHref: rawHref.trim(),
				titleSuffix: text.slice(titleStart, i)
			};
		}
	}

	return null;
}

/**
 * Rewrites inline Markdown links in a non-code text segment while supporting
 * nested brackets (such as image-wrapped links) and parenthesized destinations.
 *
 * @param {string} text
 * @param {(full: string, label: string, rawHref: string, titleSuffix: string) => string} replacer
 * @returns {string}
 */
function replaceInlineMarkdownLinks(text, replacer) {
	let out = '';
	let i = 0;

	while (i < text.length) {
		if (text[i] === '[' && !isEscaped(text, i)) {
			// Skip images `![alt](src)` — images are never rewritten to page links.
			if (i > 0 && text[i - 1] === '!' && !isEscaped(text, i - 1)) {
				out += text[i];
				i++;
				continue;
			}

			// Find matching `]` allowing nested brackets (e.g. `[![alt](img.png)](doc.md)`).
			let depth = 1;
			let j = i + 1;
			while (j < text.length && depth > 0) {
				if (text[j] === '\\' && j + 1 < text.length) {
					j += 2;
					continue;
				}
				if (text[j] === '\n' && text[j + 1] === '\n') {
					break;
				}
				if (text[j] === '[') depth++;
				else if (text[j] === ']') depth--;
				j++;
			}

			if (depth === 0 && text[j] === '(') {
				const closeBracketIdx = j - 1;
				const parsed = parseInlineLinkDestination(text, j);
				if (parsed) {
					const full = text.slice(i, parsed.closeParenIdx + 1);
					const label = text.slice(i + 1, closeBracketIdx);
					out += replacer(full, label, parsed.rawHref, parsed.titleSuffix);
					i = parsed.closeParenIdx + 1;
					continue;
				}
			}
		}

		out += text[i];
		i++;
	}

	return out;
}

/**
 * Collects all Markdown link, image, reference-definition, and raw HTML
 * destinations using Marked's GFM lexer.
 *
 * @param {string} markdown
 * @returns {Array<{ href: string; kind: 'link' | 'image' | 'reference_definition' | 'html' }>}
 */
function collectMarkedDestinations(markdown) {
	const lexer = new Lexer({ gfm: true });
	const tokens = lexer.lex(markdown);
	/** @type {Array<{ href: string; kind: 'link' | 'image' | 'reference_definition' | 'html' }>} */
	const destinations = [];
	/** @type {Set<string>} */
	const tokenHrefs = new Set();

	/** @param {Record<string, any>} token */
	const visit = (token) => {
		if (!token || typeof token !== 'object') return;
		if ((token.type === 'link' || token.type === 'image') && typeof token.href === 'string') {
			const href = token.href.trim();
			if (href.length > 0) {
				destinations.push({ href, kind: token.type });
				tokenHrefs.add(normalizeHrefForAccounting(href));
			}
		}
		if (token.type === 'html' && typeof token.text === 'string') {
			HTML_HREF_OR_SRC_RE.lastIndex = 0;
			let match;
			while ((match = HTML_HREF_OR_SRC_RE.exec(token.text)) !== null) {
				const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
				if (value.length > 0) {
					destinations.push({ href: value, kind: 'html' });
				}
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

	if (tokens.links && typeof tokens.links === 'object') {
		for (const def of Object.values(tokens.links)) {
			if (def && typeof def.href === 'string') {
				const href = def.href.trim();
				if (href.length > 0 && !tokenHrefs.has(normalizeHrefForAccounting(href))) {
					destinations.push({ href, kind: 'reference_definition' });
				}
			}
		}
	}

	return destinations;
}

/**
 * Rewrites resolvable local Markdown links (`.md` and `#anchor` references) into
 * canonical `/knowledge/<slug>` and `/knowledge/<slug>#kb-<section-uuid>` paths,
 * then inspects the rewritten document with Marked to report every remaining
 * unrewritten local destination.
 *
 * @param {string} bodyMarkdown
 * @param {string} sourceKey
 * @param {Map<string, { slug: string; sections: Array<{ id: string; heading: string | null }> }>} targetIndex
 * @returns {{
 *   bodyMarkdown: string;
 *   rewrittenLinks: Array<{ from: string; to: string }>;
 *   unresolvedLinks: Array<{ target: string; reason: string }>;
 *   ambiguousAnchors: Array<{ target: string; anchor: string }>;
 * }}
 */
export function rewriteLocalMarkdownLinks(bodyMarkdown, sourceKey, targetIndex) {
	/** @type {Array<{ from: string; to: string }>} */
	const rewrittenLinks = [];
	/** @type {Array<{ target: string; reason: string }>} */
	const unresolvedLinks = [];
	/** @type {Array<{ target: string; anchor: string }>} */
	const ambiguousAnchors = [];
	/** @type {Map<string, number>} */
	const accountedCounts = new Map();

	/** @param {string} href */
	const markAccounted = (href) => {
		const key = normalizeHrefForAccounting(href);
		accountedCounts.set(key, (accountedCounts.get(key) ?? 0) + 1);
	};

	const currentDir = path.posix.dirname(sourceKey);
	const segments = splitCodeAwareSegments(bodyMarkdown);

	const rewrittenText = segments
		.map((segment) => {
			if (segment.isCode) return segment.text;

			return replaceInlineMarkdownLinks(segment.text, (full, label, rawHref, titleSuffix) => {
				if (!rawHref || EXTERNAL_OR_SPECIAL_HREF_RE.test(rawHref)) {
					return full;
				}

				const hashIdx = rawHref.indexOf('#');
				const rawPathPart = hashIdx === -1 ? rawHref : rawHref.slice(0, hashIdx);
				const rawAnchor = hashIdx === -1 ? '' : rawHref.slice(hashIdx + 1);
				const cleanPathPart = rawPathPart.split('?')[0];

				// Leave local non-Markdown targets unchanged here; Marked pass reports them.
				if (cleanPathPart.length > 0 && !cleanPathPart.toLowerCase().endsWith('.md')) {
					return full;
				}

				const decodedPath = safeDecodeUri(cleanPathPart);
				const decodedAnchor = safeDecodeUri(rawAnchor);

				let resolvedKey;
				if (decodedPath.length === 0) {
					resolvedKey = sourceKey;
				} else if (decodedPath.startsWith('/')) {
					resolvedKey = path.posix.normalize(decodedPath.slice(1));
				} else {
					const base = currentDir === '.' ? '' : currentDir;
					resolvedKey = path.posix.normalize(base ? `${base}/${decodedPath}` : decodedPath);
				}

				if (resolvedKey.startsWith('..') || resolvedKey === '.') {
					unresolvedLinks.push({ target: rawHref, reason: 'escapes_root' });
					markAccounted(rawHref);
					return full;
				}

				const target = targetIndex.get(resolvedKey);
				if (!target) {
					unresolvedLinks.push({ target: rawHref, reason: 'missing_target' });
					markAccounted(rawHref);
					return full;
				}

				if (decodedAnchor.length === 0) {
					const canonical = knowledgePagePath(target.slug);
					rewrittenLinks.push({ from: rawHref, to: canonical });
					return `[${label}](${canonical}${titleSuffix})`;
				}

				const normalizedAnchor = decodedAnchor.trim().toLowerCase();
				const matchingSections = target.sections.filter((sec) => {
					if (!sec.heading) return false;
					return headingAnchorCandidates(sec.heading).includes(normalizedAnchor);
				});

				if (matchingSections.length === 1) {
					const canonical = knowledgeSectionPath(target.slug, matchingSections[0].id);
					rewrittenLinks.push({ from: rawHref, to: canonical });
					return `[${label}](${canonical}${titleSuffix})`;
				}

				if (matchingSections.length > 1) {
					ambiguousAnchors.push({ target: rawHref, anchor: decodedAnchor });
					markAccounted(rawHref);
					return full;
				}

				unresolvedLinks.push({ target: rawHref, reason: 'missing_anchor' });
				markAccounted(rawHref);
				return full;
			});
		})
		.join('');

	// Report every local destination (reference definitions, image links,
	// parenthesized targets, non-Markdown local targets) left unrewritten.
	const markedDestinations = collectMarkedDestinations(rewrittenText);
	for (const { href, kind } of markedDestinations) {
		if (EXTERNAL_OR_SPECIAL_HREF_RE.test(href)) continue;

		const key = normalizeHrefForAccounting(href);
		const remaining = accountedCounts.get(key) ?? 0;
		if (remaining > 0) {
			accountedCounts.set(key, remaining - 1);
			continue;
		}

		const cleanPath = href.split('#')[0].split('?')[0];
		let reason;
		if (kind === 'image') {
			reason = 'local_image_target';
		} else if (kind === 'reference_definition') {
			reason = 'unrewritten_reference_link';
		} else if (cleanPath.length > 0 && !cleanPath.toLowerCase().endsWith('.md')) {
			reason = 'non_markdown_target';
		} else {
			reason = 'unrewritten_local_link';
		}
		unresolvedLinks.push({ target: href, reason });
	}

	return {
		bodyMarkdown: rewrittenText,
		rewrittenLinks,
		unresolvedLinks,
		ambiguousAnchors
	};
}

/**
 * Pairs source sections with live database sections strictly by unique
 * normalized heading (or unique preamble). Unmatched or ambiguous sections are
 * never guessed by index or given fabricated UUIDs.
 *
 * @param {readonly { heading: string | null }[]} rawSections
 * @param {readonly { id: string; heading: string | null }[]} dbSections
 * @returns {{
 *   sectionIds: string[];
 *   targetSections: Array<{ id: string; heading: string | null }>;
 * }}
 */
function pairImportedSectionsByUniqueHeading(rawSections, dbSections) {
	/** @type {Map<string, number>} */
	const rawHeadingCounts = new Map();
	let rawPreambleCount = 0;

	for (const sec of rawSections) {
		if (sec.heading === null) {
			rawPreambleCount++;
			continue;
		}
		const key = normalizeKnowledgeSearchField(sec.heading);
		if (key.length > 0) {
			rawHeadingCounts.set(key, (rawHeadingCounts.get(key) ?? 0) + 1);
		}
	}

	/** @type {Map<string, Array<{ id: string; heading: string | null }>>} */
	const dbByHeading = new Map();
	/** @type {Array<{ id: string; heading: string | null }>} */
	const dbPreambles = [];

	for (const sec of dbSections) {
		if (sec.heading === null) {
			dbPreambles.push(sec);
			continue;
		}
		const key = normalizeKnowledgeSearchField(sec.heading);
		if (key.length > 0) {
			const list = dbByHeading.get(key) ?? [];
			list.push(sec);
			dbByHeading.set(key, list);
		}
	}

	/** @type {string[]} */
	const sectionIds = [];
	/** @type {Array<{ id: string; heading: string | null }>} */
	const targetSections = [];

	for (const rawSec of rawSections) {
		if (rawSec.heading === null) {
			if (rawPreambleCount === 1 && dbPreambles.length === 1) {
				sectionIds.push(dbPreambles[0].id);
				targetSections.push({ id: dbPreambles[0].id, heading: null });
			}
			continue;
		}
		const key = normalizeKnowledgeSearchField(rawSec.heading);
		if (!key) continue;
		if (rawHeadingCounts.get(key) !== 1) continue;
		const matches = dbByHeading.get(key);
		if (!matches || matches.length !== 1) continue;
		sectionIds.push(matches[0].id);
		targetSections.push({ id: matches[0].id, heading: rawSec.heading });
	}

	return { sectionIds, targetSections };
}

/**
 * Plans an import batch deterministically, reusing planned identities from an
 * existing manifest when unchanged, checking DB claims and import sources,
 * rewriting local Markdown links, and running shared validation and PHI lint.
 *
 * @param {{
 *   files: Array<{
 *     sourceKey: string;
 *     sourceSha256: string;
 *     modifiedOn: string;
 *     byteSize: number;
 *     rawText: string;
 *   }>;
 *   skipped: Array<{ relativePath: string; reason: string; disposition: string }>;
 *   existingManifest?: Record<string, any> | null;
 *   dbState?: {
 *     importSources: Array<{
 *       source_key: string;
 *       page_id: string;
 *       source_sha256: string;
 *       slug: string;
 *       sections?: Array<{ id: string; heading: string | null }>;
 *     }>;
 *     titleAliases: Map<string, string>;
 *     slugAliases: Map<string, string>;
 *   } | null;
 *   generateUuid?: () => string;
 * }} input
 */
export function planKnowledgeImport(input) {
	const generateUuid = input.generateUuid ?? (() => randomUUID());
	const existingManifest = input.existingManifest ?? null;
	const dbState = input.dbState ?? null;

	/** @type {Map<string, any>} */
	const prevEntriesByKey = new Map();
	/** @type {Map<string, any>} */
	const prevEntriesBySha = new Map();
	/** @type {Map<string, string>} */
	const prevSkipDispositions = new Map();

	if (existingManifest && Array.isArray(existingManifest.entries)) {
		for (const entry of existingManifest.entries) {
			if (entry && typeof entry.sourceKey === 'string') {
				prevEntriesByKey.set(entry.sourceKey, entry);
				if (typeof entry.sourceSha256 === 'string') {
					prevEntriesBySha.set(entry.sourceSha256, entry);
				}
			}
		}
	}
	if (existingManifest && Array.isArray(existingManifest.skipped)) {
		for (const item of existingManifest.skipped) {
			if (item && typeof item.relativePath === 'string' && typeof item.disposition === 'string') {
				prevSkipDispositions.set(item.relativePath, item.disposition);
			}
		}
	}

	const mergedSkipped = input.skipped.map((item) => ({
		...item,
		disposition: prevSkipDispositions.get(item.relativePath) ?? item.disposition
	}));

	/** @type {Map<string, { source_key: string; page_id: string; source_sha256: string; slug: string; sections?: Array<{ id: string; heading: string | null }> }>} */
	const dbBySourceKey = new Map();
	/** @type {Map<string, { source_key: string; page_id: string; source_sha256: string; slug: string }>} */
	const dbBySha = new Map();
	const dbTitleAliases = dbState?.titleAliases ?? new Map();
	const dbSlugAliases = dbState?.slugAliases ?? new Map();

	if (dbState) {
		for (const src of dbState.importSources) {
			dbBySourceKey.set(src.source_key, src);
			dbBySha.set(src.source_sha256, src);
		}
	}

	/** @type {Array<{ sourceKey: string; code: string; message: string }>} */
	const conflicts = [];
	/** @type {Set<string>} */
	const batchTitleKeys = new Set();
	/** @type {Map<string, string>} */
	const batchDigests = new Map();
	/** @type {Set<string>} */
	const takenSlugs = new Set([...KNOWLEDGE_RESERVED_SLUGS, ...dbSlugAliases.keys()]);
	/** @type {Map<string, { slug: string; sections: Array<{ id: string; heading: string | null }> }>} */
	const targetIndex = new Map();

	const scannedSourceKeys = new Set(input.files.map((f) => f.sourceKey));
	for (const prevKey of prevEntriesByKey.keys()) {
		if (!scannedSourceKeys.has(prevKey)) {
			conflicts.push({
				sourceKey: prevKey,
				code: 'manifest_missing_file',
				message: 'Manifest entry is missing from the import root.'
			});
		}
	}

	if (dbState) {
		for (const src of dbState.importSources) {
			targetIndex.set(src.source_key, {
				slug: src.slug,
				sections: src.sections ?? []
			});
		}
	}

	/** @type {Array<Record<string, any>>} */
	const draftEntries = [];

	// Pass 1: Parse frontmatter, resolve identities, allocate slugs & section IDs, check claims.
	for (const file of input.files) {
		const { frontmatter, ignoredFrontmatterFields, body } = parseImportFrontmatter(file.rawText);
		const filenameStem = path.posix.basename(file.sourceKey).replace(/\.md$/i, '');
		const rawTitle = frontmatter.title ?? filenameStem;

		const titleCheck = knowledgeTitleSchema.safeParse(rawTitle);
		const title = titleCheck.success ? titleCheck.data : rawTitle.trim();
		const titleKey = normalizeKnowledgeTitleKey(title);

		const { tags, rejected: rejectedTags } = parseAndNormalizeTags([
			...frontmatter.tags,
			...frontmatter.aliases
		]);

		const sourceUpdatedOn = isValidIsoCalendarDate(frontmatter.updated)
			? frontmatter.updated
			: isValidIsoCalendarDate(file.modifiedOn)
				? file.modifiedOn
				: null;

		/** @type {Array<{ field: string; message: string }>} */
		const validationErrors = [];
		if (!titleCheck.success) {
			validationErrors.push({
				field: 'title',
				message: titleCheck.error.issues[0]?.message ?? 'Invalid title'
			});
		}
		if (body.includes('\u0000')) {
			validationErrors.push({
				field: 'body_markdown',
				message: 'Body cannot contain NUL characters'
			});
		}
		if (body.trim().length === 0) {
			validationErrors.push({ field: 'body_markdown', message: 'Body cannot be blank' });
		}
		if (utf8ByteLength(body) > KNOWLEDGE_BODY_MAX_BYTES) {
			validationErrors.push({
				field: 'body_markdown',
				message: 'Body exceeds 256 KiB limit'
			});
		}

		const dbMatch = dbBySourceKey.get(file.sourceKey);
		const dbMoved = dbBySha.get(file.sourceSha256);
		const prevManifest = prevEntriesByKey.get(file.sourceKey);
		const prevMoved = prevEntriesBySha.get(file.sourceSha256);

		/** @type {'planned' | 'already_imported' | 'conflict' | 'invalid'} */
		let status = 'planned';
		let pageId = '';
		let slug = '';
		let operationId = '';
		/** @type {string[]} */
		let sectionIds = [];

		if (dbMatch) {
			if (dbMatch.source_sha256 === file.sourceSha256) {
				status = 'already_imported';
				pageId = dbMatch.page_id;
				slug = dbMatch.slug;
				operationId = prevManifest?.operationId ?? generateUuid();
				const rawSections = splitKnowledgeSections(body);
				const paired = pairImportedSectionsByUniqueHeading(rawSections, dbMatch.sections ?? []);
				sectionIds = paired.sectionIds;
				targetIndex.set(file.sourceKey, {
					slug,
					sections: paired.targetSections
				});
			} else {
				status = 'conflict';
				conflicts.push({
					sourceKey: file.sourceKey,
					code: 'digest_conflict',
					message: 'Source file digest changed after previous import at the same path.'
				});
			}
		} else if (dbMoved && dbMoved.source_key !== file.sourceKey) {
			status = 'conflict';
			conflicts.push({
				sourceKey: file.sourceKey,
				code: 'probable_move',
				message: `Source digest matches previously imported document at ${dbMoved.source_key}.`
			});
		} else {
			const batchDupKey = batchDigests.get(file.sourceSha256);
			if (batchDupKey) {
				status = 'conflict';
				conflicts.push({
					sourceKey: file.sourceKey,
					code: 'duplicate_digest',
					message: `Source digest duplicates another file in this batch (${batchDupKey}).`
				});
			} else {
				batchDigests.set(file.sourceSha256, file.sourceKey);
			}

			if (prevManifest && prevManifest.sourceSha256 !== file.sourceSha256) {
				status = 'conflict';
				conflicts.push({
					sourceKey: file.sourceKey,
					code: 'manifest_digest_mismatch',
					message: 'Source file digest differs from the saved manifest for this path.'
				});
			} else if (!prevManifest && prevMoved && prevMoved.sourceKey !== file.sourceKey) {
				status = 'conflict';
				conflicts.push({
					sourceKey: file.sourceKey,
					code: 'probable_move',
					message: `Source digest matches manifest entry ${prevMoved.sourceKey}.`
				});
			}

			// Check title collisions in batch and DB.
			if (titleKey.length > 0) {
				if (batchTitleKeys.has(titleKey)) {
					status = 'conflict';
					conflicts.push({
						sourceKey: file.sourceKey,
						code: 'title_collision',
						message: 'Duplicate normalized title within import batch.'
					});
				} else if (dbTitleAliases.has(titleKey)) {
					status = 'conflict';
					conflicts.push({
						sourceKey: file.sourceKey,
						code: 'title_reserved',
						message: 'Normalized title is already claimed in the Knowledge Base.'
					});
				} else {
					batchTitleKeys.add(titleKey);
				}
			}

			// Plan pageId, operationId, slug, and section IDs (reusing manifest if unchanged).
			const canReuseManifest =
				prevManifest &&
				prevManifest.sourceSha256 === file.sourceSha256 &&
				typeof prevManifest.pageId === 'string' &&
				typeof prevManifest.slug === 'string';

			pageId = canReuseManifest ? prevManifest.pageId : generateUuid();
			operationId =
				canReuseManifest && typeof prevManifest.operationId === 'string'
					? prevManifest.operationId
					: generateUuid();

			if (canReuseManifest) {
				if (KNOWLEDGE_RESERVED_SLUGS.has(prevManifest.slug) || takenSlugs.has(prevManifest.slug)) {
					status = 'conflict';
					conflicts.push({
						sourceKey: file.sourceKey,
						code: 'manifest_invalidated',
						message: 'Previously planned slug in manifest is now claimed.'
					});
					slug = prevManifest.slug;
				} else {
					slug = prevManifest.slug;
					takenSlugs.add(slug);
				}
			} else {
				const slugBase = generateKnowledgeSlugBase(title || filenameStem, pageId);
				slug = allocateKnowledgeSlug(slugBase, (candidate) => takenSlugs.has(candidate));
				takenSlugs.add(slug);
			}

			const rawSections = body.trim().length > 0 ? splitKnowledgeSections(body) : [];
			if (rawSections.length > KNOWLEDGE_MAX_SECTIONS) {
				validationErrors.push({
					field: 'body_markdown',
					message: `Body exceeds ${KNOWLEDGE_MAX_SECTIONS} sections`
				});
			}

			sectionIds = rawSections.map((_, idx) =>
				canReuseManifest && Array.isArray(prevManifest.sectionIds) && prevManifest.sectionIds[idx]
					? prevManifest.sectionIds[idx]
					: generateUuid()
			);

			targetIndex.set(file.sourceKey, {
				slug,
				sections: rawSections.map((sec, idx) => ({ id: sectionIds[idx], heading: sec.heading }))
			});
		}

		draftEntries.push({
			sourceKey: file.sourceKey,
			sourceSha256: file.sourceSha256,
			sourceUpdatedOn,
			pageId,
			operationId,
			title,
			titleKey,
			slug,
			tags,
			rejectedTags,
			ignoredFrontmatterFields,
			sectionIds,
			rawBody: body,
			validationErrors,
			status
		});
	}

	// Pass 2: Rewrite local Markdown links, prepare sections, and run PHI lint.
	/** @type {Array<Record<string, any>>} */
	const manifestEntries = [];
	/** @type {Map<string, { body_markdown: string; sections: ReturnType<typeof prepareKnowledgePageContent>['sections'] }>} */
	const preparedBySourceKey = new Map();

	for (const draft of draftEntries) {
		const linkResult = rewriteLocalMarkdownLinks(draft.rawBody, draft.sourceKey, targetIndex);
		const finalBody = linkResult.bodyMarkdown;
		const validationErrors = [...draft.validationErrors];

		if (utf8ByteLength(finalBody) > KNOWLEDGE_BODY_MAX_BYTES) {
			validationErrors.push({
				field: 'body_markdown',
				message: 'Body exceeds 256 KiB limit after link rewriting'
			});
		}

		/** @type {Array<{ field: string; rule: string }>} */
		let lintIssues = [];
		let sections = /** @type {ReturnType<typeof prepareKnowledgePageContent>['sections']} */ ([]);

		if (draft.status !== 'already_imported' && finalBody.trim().length > 0) {
			const restoredSectionManifest = draft.sectionIds.map(
				(/** @type {string} */ id, /** @type {number} */ ordinal) => ({
					id,
					ordinal,
					heading: null
				})
			);
			const prepared = prepareKnowledgePageContent({
				title: draft.title || 'Untitled',
				body_markdown: finalBody,
				tags: draft.tags,
				pageId: draft.pageId,
				restoredSectionManifest,
				generateUuid
			});
			lintIssues = prepared.lint.issues;
			for (const err of prepared.errors) {
				validationErrors.push(err);
			}
			sections = prepared.sections;
		}

		let status = draft.status;
		if (status === 'planned' && (validationErrors.length > 0 || lintIssues.length > 0)) {
			status = 'invalid';
		}

		if (status === 'planned') {
			preparedBySourceKey.set(draft.sourceKey, {
				body_markdown: finalBody,
				sections
			});
		}

		manifestEntries.push({
			sourceKey: draft.sourceKey,
			sourceSha256: draft.sourceSha256,
			sourceUpdatedOn: draft.sourceUpdatedOn,
			pageId: draft.pageId,
			operationId: draft.operationId,
			title: draft.title,
			titleKey: draft.titleKey,
			slug: draft.slug,
			path: draft.slug ? knowledgePagePath(draft.slug) : null,
			tags: draft.tags,
			sectionIds: sections.length > 0 ? sections.map((s) => s.id) : draft.sectionIds,
			rejectedTags: draft.rejectedTags,
			ignoredFrontmatterFields: draft.ignoredFrontmatterFields,
			rewrittenLinks: linkResult.rewrittenLinks,
			unresolvedLinks: linkResult.unresolvedLinks,
			ambiguousAnchors: linkResult.ambiguousAnchors,
			lintIssues,
			validationErrors,
			status
		});
	}

	const unresolvedSkips = mergedSkipped.filter((s) => s.disposition === 'pending').length;
	const summary = {
		totalFiles: manifestEntries.length,
		planned: manifestEntries.filter((e) => e.status === 'planned').length,
		alreadyImported: manifestEntries.filter((e) => e.status === 'already_imported').length,
		conflicts: conflicts.length,
		invalid: manifestEntries.filter((e) => e.status === 'invalid').length,
		skipped: mergedSkipped.length,
		unresolvedSkips,
		unresolvedLinks: manifestEntries.reduce((sum, e) => sum + e.unresolvedLinks.length, 0),
		ambiguousAnchors: manifestEntries.reduce((sum, e) => sum + e.ambiguousAnchors.length, 0),
		lintFailures: manifestEntries.filter((e) => e.lintIssues.length > 0).length
	};

	const manifest = {
		version: 1,
		generatedAt: new Date().toISOString(),
		entries: manifestEntries,
		skipped: mergedSkipped,
		conflicts,
		summary
	};

	return {
		manifest,
		preparedBySourceKey
	};
}
