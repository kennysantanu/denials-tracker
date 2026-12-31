import { describe, expect, it } from 'vitest';
import {
	indentText,
	insertCode,
	insertLink,
	insertPageLink,
	toggleInline,
	toggleLineStyle,
	unindentText,
	type TextEdit
} from './textEditing';

/** Applies an edit, marking the resulting selection with `‹` and `›` (or `|` for a caret). */
function result(value: string, edit: TextEdit): string {
	const next = value.slice(0, edit.from) + edit.text + value.slice(edit.to);
	const selected = next.slice(edit.selectionStart, edit.selectionEnd);
	return (
		next.slice(0, edit.selectionStart) +
		(selected ? `‹${selected}›` : '|') +
		next.slice(edit.selectionEnd)
	);
}

describe('text editing commands', () => {
	it('wraps, unwraps, and inserts placeholders for inline styles', () => {
		expect(result('a word b', toggleInline('a word b', 2, 6, '**', 'text'))).toBe('a **‹word›** b');
		expect(result('a **word** b', toggleInline('a **word** b', 4, 8, '**', 'text'))).toBe(
			'a ‹word› b'
		);
		expect(result('', toggleInline('', 0, 0, '*', 'text'))).toBe('*‹text›*');
		// Italic inside bold adds a marker instead of breaking the bold one.
		expect(result('**word**', toggleInline('**word**', 2, 6, '*', 'text'))).toBe('***‹word›***');
	});

	it('toggles headings and lists across the selected lines', () => {
		expect(result('one', toggleLineStyle('one', 1, 1, 'heading'))).toBe('## o|ne');
		expect(result('# one', toggleLineStyle('# one', 5, 5, 'heading'))).toBe('## one|');
		expect(result('## one', toggleLineStyle('## one', 6, 6, 'heading'))).toBe('one|');
		expect(result('a\n\nb', toggleLineStyle('a\n\nb', 0, 4, 'numbered'))).toBe('‹1. a\n\n2. b›');
		expect(result('- a\n- b', toggleLineStyle('- a\n- b', 0, 7, 'bullet'))).toBe('‹a\nb›');
		expect(result('1. a', toggleLineStyle('1. a', 0, 4, 'bullet'))).toBe('‹- a›');
	});

	it('inserts links and code with the next edit selected', () => {
		expect(result('', insertLink('', 0, 0))).toBe('[‹link text›](https://)');
		expect(result('site', insertLink('site', 0, 4))).toBe('[site](‹https://›)');
		expect(result('', insertPageLink('', 0, 0))).toBe('[[|]]');
		expect(result('Guide', insertPageLink('Guide', 0, 5))).toBe('[[Guide]]|');
		expect(result('code', insertCode('code', 0, 4))).toBe('`‹code›`');
		expect(result('x\na\nb\ny', insertCode('x\na\nb\ny', 2, 5))).toBe('x\n```\n‹a\nb›\n```\ny');
	});

	it('indents at the caret or by line, and reverses it', () => {
		expect(result('ab', indentText('ab', 1, 1))).toBe('a  |b');
		expect(result('a\nb', indentText('a\nb', 0, 3))).toBe('‹  a\n  b›');
		expect(result('  a\n\tb', unindentText('  a\n\tb', 0, 6))).toBe('‹a\nb›');
		expect(result('  a', unindentText('  a', 3, 3))).toBe('a|');
		// A selection ending at the start of a line leaves that line alone.
		expect(result('a\nb', indentText('a\nb', 0, 2))).toBe('‹  a›\nb');
	});
});
