import { marked } from 'marked';

export function renderNoteMarkdown(markdown: string): string {
	const raw = marked.parse(markdown, { async: false });
	return raw.replace(/(href|src)="(javascript:|data:)[^"]*"/gi, '$1="#"');
}
