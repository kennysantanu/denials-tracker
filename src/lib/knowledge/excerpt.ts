import { Lexer, type Token } from 'marked';
import { normalizeLineEndings } from './contracts.mjs';

/** Characters of section Markdown considered for an excerpt (matches the database cap). */
export const KNOWLEDGE_EXCERPT_SOURCE_MAX = 1024;
export const KNOWLEDGE_EXCERPT_MAX_LENGTH = 180;

const ENTITIES: Record<string, string> = {
	'&amp;': '&',
	'&lt;': '<',
	'&gt;': '>',
	'&quot;': '"',
	'&#39;': "'",
	'&nbsp;': ' '
};

/**
 * Drops a trailing partial word and any inline construct whose closing delimiter
 * may lie beyond the sample, so destinations and code never surface as prose.
 */
function trimTruncatedMarkdown(source: string): string {
	const lastBreak = Math.max(source.lastIndexOf(' '), source.lastIndexOf('\n'));
	let text = lastBreak > 0 ? source.slice(0, lastBreak) : '';

	const blockStart = text.lastIndexOf('\n\n') + 1;
	const head = text.slice(0, blockStart);
	let tail = text.slice(blockStart);
	tail = tail
		.replace(/!?\[[^\]]*\]\([^)]*$/, '')
		.replace(/!?\[[^\]]*$/, '')
		.replace(/<[^>]*$/, '');

	const backtickRuns = [...tail.matchAll(/`+/g)];
	const isFence = /(^|\n) {0,3}(```|~~~)/.test(tail);
	if (!isFence && backtickRuns.length % 2 === 1) {
		tail = tail.slice(0, backtickRuns[backtickRuns.length - 1].index);
	}
	text = head + tail;
	return text;
}

function inlineText(tokens: Token[] | undefined): string {
	let out = '';
	for (const token of tokens ?? []) {
		switch (token.type) {
			case 'codespan':
			case 'html':
			case 'image':
				out += ' ';
				break;
			case 'br':
				out += ' ';
				break;
			case 'link':
				// Autolinks have no label of their own; their text is the destination.
				if (token.text !== token.href && `mailto:${token.text}` !== token.href) {
					out += inlineText(token.tokens);
				}
				break;
			default:
				if ('tokens' in token && token.tokens) out += inlineText(token.tokens);
				else if ('text' in token) out += token.text;
		}
	}
	return out;
}

function collectProse(tokens: Token[], parts: string[]): void {
	for (const token of tokens) {
		switch (token.type) {
			case 'paragraph':
			case 'text':
				parts.push(token.tokens ? inlineText(token.tokens) : token.text);
				break;
			case 'blockquote':
				collectProse(token.tokens ?? [], parts);
				break;
			case 'list':
				for (const item of token.items) collectProse(item.tokens, parts);
				break;
			// Headings are shown separately; code, raw HTML, tables, and rules are not prose.
		}
	}
}

/**
 * Returns a short plain-text excerpt of the first ordinary prose in a Markdown
 * sample, or null when the bounded sample has none. The result is plain text and
 * must be rendered as text.
 */
export function knowledgeExcerpt(
	markdown: string,
	maxLength = KNOWLEDGE_EXCERPT_MAX_LENGTH
): string | null {
	const truncated = markdown.length >= KNOWLEDGE_EXCERPT_SOURCE_MAX;
	let source = normalizeLineEndings(markdown.slice(0, KNOWLEDGE_EXCERPT_SOURCE_MAX));
	if (truncated) source = trimTruncatedMarkdown(source);

	const parts: string[] = [];
	collectProse(new Lexer({ gfm: true }).lex(source), parts);

	const text = parts
		.join(' ')
		.replace(/\[\[([^\]\r\n]+)\]\]/g, '$1')
		.replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (entity) => ENTITIES[entity])
		.replace(/\s+/g, ' ')
		.trim();
	if (!/[\p{L}\p{N}]/u.test(text)) return null;

	const chars = [...text];
	if (chars.length <= maxLength) return text;

	const clipped = chars.slice(0, maxLength - 1).join('');
	const lastSpace = clipped.lastIndexOf(' ');
	return `${(lastSpace > maxLength / 2 ? clipped.slice(0, lastSpace) : clipped).trimEnd()}…`;
}
