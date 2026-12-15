import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';

const allowedSchemes = ['http', 'https', 'mailto'];

export function renderNoteMarkdown(markdown: string): string {
	const raw = marked.parse(markdown, { async: false, breaks: true });
	return sanitizeHtml(raw, {
		allowedTags: [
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
		],
		allowedAttributes: {
			a: ['href', 'rel']
		},
		allowedSchemes,
		allowedSchemesByTag: {
			a: allowedSchemes
		},
		allowProtocolRelative: false,
		disallowedTagsMode: 'discard',
		transformTags: {
			a: (_tagName, attribs) => ({
				tagName: 'a',
				attribs: {
					...attribs,
					rel: 'noopener noreferrer'
				}
			})
		}
	});
}
