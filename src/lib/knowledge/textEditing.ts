/** Replacement of one text range, plus the selection to leave behind. */
export interface TextEdit {
	from: number;
	to: number;
	text: string;
	selectionStart: number;
	selectionEnd: number;
}

export type LineStyle = 'heading' | 'bullet' | 'numbered';

const INDENT = '  ';
const LIST_PREFIX_RE = /^(?:[-*+]|\d+[.)])\s+/;
const HEADING_PREFIX_RE = /^#{1,6}\s+/;

function lineRange(value: string, start: number, end: number): { from: number; to: number } {
	// A selection ending at the start of a line does not include that line.
	const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
	const next = value.indexOf('\n', last);
	return {
		from: value.lastIndexOf('\n', start - 1) + 1,
		to: next === -1 ? value.length : next
	};
}

/** Rewrites whole lines, keeping a caret in place and a selection over its lines. */
function editLines(
	value: string,
	start: number,
	end: number,
	rewrite: (line: string) => string
): TextEdit {
	const { from, to } = lineRange(value, start, end);
	const lines = value.slice(from, to).split('\n');
	const next = lines.map(rewrite);
	const text = next.join('\n');
	if (start === end) {
		const caret = Math.max(from, start + next[0].length - lines[0].length);
		return { from, to, text, selectionStart: caret, selectionEnd: caret };
	}
	return { from, to, text, selectionStart: from, selectionEnd: from + text.length };
}

/** Adds or removes an inline marker such as `**` around the selection. */
export function toggleInline(
	value: string,
	start: number,
	end: number,
	marker: string,
	placeholder: string
): TextEdit {
	const size = marker.length;
	const selected = value.slice(start, end);

	// A longer run of the marker character is a different style: `**` is not `*`.
	const isMarkerAt = (from: number) =>
		from >= 0 &&
		value.slice(from, from + size) === marker &&
		value[from - 1] !== marker[0] &&
		value[from + size] !== marker[0];
	if (selected && isMarkerAt(start - size) && isMarkerAt(end)) {
		return {
			from: start - size,
			to: end + size,
			text: selected,
			selectionStart: start - size,
			selectionEnd: end - size
		};
	}

	const inner = selected || placeholder;
	return {
		from: start,
		to: end,
		text: `${marker}${inner}${marker}`,
		selectionStart: start + size,
		selectionEnd: start + size + inner.length
	};
}

/** Adds or removes a heading or list prefix on every selected line. */
export function toggleLineStyle(
	value: string,
	start: number,
	end: number,
	style: LineStyle
): TextEdit {
	const { from, to } = lineRange(value, start, end);
	const lines = value.slice(from, to).split('\n');
	const matcher =
		style === 'heading' ? /^##\s+/ : style === 'bullet' ? /^\s*[-*+]\s+/ : /^\s*\d+[.)]\s+/;
	const filled = lines.filter((line) => line.trim() !== '');
	const remove = filled.length > 0 && filled.every((line) => matcher.test(line));
	let number = 0;

	return editLines(value, start, end, (line) => {
		if (line.trim() === '' && lines.length > 1) return line;
		const indent = style === 'heading' ? '' : (/^\s*/.exec(line)?.[0] ?? '');
		const content = line
			.trimStart()
			.replace(style === 'heading' ? HEADING_PREFIX_RE : LIST_PREFIX_RE, '');
		if (remove) return indent + content;
		if (style === 'heading') return `## ${content}`;
		return indent + (style === 'bullet' ? '- ' : `${++number}. `) + content;
	});
}

/** Inserts `[label](url)` and selects the part that still needs typing. */
export function insertLink(value: string, start: number, end: number): TextEdit {
	const label = value.slice(start, end).replace(/\s*\n\s*/g, ' ');
	const url = 'https://';
	const text = `[${label || 'link text'}](${url})`;
	const from = label ? start + label.length + 3 : start + 1;
	return {
		from: start,
		to: end,
		text,
		selectionStart: from,
		selectionEnd: from + (label ? url.length : 'link text'.length)
	};
}

/** Inserts `[[…]]`; with nothing selected the caret sits inside, ready for suggestions. */
export function insertPageLink(value: string, start: number, end: number): TextEdit {
	const title = value.slice(start, end).replace(/\s*\n\s*/g, ' ');
	const caret = title ? start + title.length + 4 : start + 2;
	return {
		from: start,
		to: end,
		text: `[[${title}]]`,
		selectionStart: caret,
		selectionEnd: caret
	};
}

/** Formats a selection within a line as inline code and several lines as a block. */
export function insertCode(value: string, start: number, end: number): TextEdit {
	const selected = value.slice(start, end);
	if (!selected.includes('\n')) return toggleInline(value, start, end, '`', 'code');

	const before = start === 0 || value[start - 1] === '\n' ? '' : '\n';
	const after = end === value.length || value[end] === '\n' ? '' : '\n';
	const inner = selected.endsWith('\n') ? selected.slice(0, -1) : selected;
	const contentStart = start + before.length + 4;
	return {
		from: start,
		to: end,
		text: `${before}\`\`\`\n${inner}\n\`\`\`${selected.endsWith('\n') ? '\n' : after}`,
		selectionStart: contentStart,
		selectionEnd: contentStart + inner.length
	};
}

export function indentText(value: string, start: number, end: number): TextEdit {
	if (!value.slice(start, end).includes('\n')) {
		const caret = start + INDENT.length;
		return { from: start, to: end, text: INDENT, selectionStart: caret, selectionEnd: caret };
	}
	return editLines(value, start, end, (line) => (line ? INDENT + line : line));
}

export function unindentText(value: string, start: number, end: number): TextEdit {
	return editLines(value, start, end, (line) => line.replace(/^(?:\t| {1,2})/, ''));
}

/**
 * Applies an edit through the browser's editing command so it joins the native
 * undo history, falling back to a direct replacement where that is unavailable.
 */
export function applyTextEdit(node: HTMLTextAreaElement, edit: TextEdit): void {
	node.focus();
	if (node.value.slice(edit.from, edit.to) !== edit.text) {
		node.setSelectionRange(edit.from, edit.to);
		const applied = edit.text
			? document.execCommand('insertText', false, edit.text)
			: document.execCommand('delete');
		if (!applied) {
			node.setRangeText(edit.text, edit.from, edit.to, 'end');
			node.dispatchEvent(new Event('input', { bubbles: true }));
		}
	}
	node.setSelectionRange(edit.selectionStart, edit.selectionEnd);
}
