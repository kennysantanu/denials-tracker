import { describe, expect, it } from 'vitest';
import { KNOWLEDGE_DIFF_MAX_EDITS, KNOWLEDGE_DIFF_MAX_LINES, compareText, diffLines } from './diff';
import { mergeLines, mergeTags, planKnowledgeMerge, resolveMergedBody } from './merge';

/** Rebuilds `b` from `a` and the reported ranges, proving the ranges are complete. */
function applyHunks(a: string[], b: string[]): string[] {
	const out: string[] = [];
	let position = 0;
	for (const hunk of diffLines(a, b) ?? []) {
		out.push(...a.slice(position, hunk.aStart), ...b.slice(hunk.bStart, hunk.bEnd));
		position = hunk.aEnd;
	}
	return [...out, ...a.slice(position)];
}

describe('diffLines and compareText', () => {
	it('reproduces the second text from the first for varied edits', () => {
		// Small deterministic generator: repeated lines make alignment ambiguous.
		let seed = 7;
		const next = (limit: number) => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return seed % limit;
		};
		for (let round = 0; round < 200; round++) {
			const a = Array.from({ length: next(12) }, () => 'abcd'[next(4)]);
			const b = Array.from({ length: next(12) }, () => 'abcd'[next(4)]);
			expect(applyHunks(a, b)).toEqual(b);
		}
	});

	it('labels changed lines and collapses unchanged runs', () => {
		const before = Array.from({ length: 20 }, (_, index) => `line ${index}`);
		const after = before.with(10, 'changed');
		const diff = compareText(before.join('\n'), after.join('\n'));
		expect(diff?.added).toBe(1);
		expect(diff?.removed).toBe(1);
		expect(diff?.rows[0]).toEqual({ type: 'gap', count: 7 });
		expect(diff?.rows).toContainEqual({ type: 'removed', text: 'line 10' });
		expect(diff?.rows).toContainEqual({ type: 'added', text: 'changed' });
		expect(diff?.rows.at(-1)).toEqual({ type: 'gap', count: 6 });
	});

	it('returns no rows for identical text and null beyond its limits', () => {
		expect(compareText('same', 'same')).toEqual({ rows: [], added: 0, removed: 0 });
		const lines = (prefix: string, count: number) =>
			Array.from({ length: count }, (_, index) => `${prefix}${index}`);
		expect(diffLines([], lines('a', KNOWLEDGE_DIFF_MAX_LINES + 1))).toBeNull();
		expect(
			diffLines(lines('a', KNOWLEDGE_DIFF_MAX_EDITS), lines('b', KNOWLEDGE_DIFF_MAX_EDITS))
		).toBeNull();
	});
});

describe('three-way merge', () => {
	const base = ['one', 'two', 'three', 'four', 'five'];
	const resolve = (chunks: ReturnType<typeof mergeLines>, choices = {}) =>
		resolveMergedBody(chunks ?? [], choices);

	it('combines separated edits and identical edits without a conflict', () => {
		const chunks = mergeLines(
			base,
			['ONE', 'two', 'three', 'four', 'five'],
			['one', 'two', 'three', 'four', 'FIVE', 'six']
		);
		expect(chunks?.every((chunk) => chunk.type === 'merged')).toBe(true);
		expect(resolve(chunks)).toBe('ONE\ntwo\nthree\nfour\nFIVE\nsix');

		const same = base.with(2, 'same edit');
		expect(resolve(mergeLines(base, same, same))).toBe(same.join('\n'));
	});

	it('keeps later text aligned after insertions and deletions on both sides', () => {
		const mine = ['zero', 'one', 'two', 'three', 'four', 'five'];
		const latest = ['one', 'three', 'four', 'five', 'end'];
		expect(resolve(mergeLines(base, mine, latest))).toBe('zero\none\nthree\nfour\nfive\nend');
	});

	it('requires a choice for overlapping and touching edits', () => {
		const overlap = mergeLines(base, base.with(2, 'mine'), base.with(2, 'latest'));
		expect(resolve(overlap)).toBeNull();
		const pick = (choice: object) => resolve(overlap, { 0: choice })?.split('\n').slice(2, -2);
		expect(pick({ kind: 'mine' })).toEqual(['mine']);
		expect(pick({ kind: 'latest' })).toEqual(['latest']);
		expect(pick({ kind: 'both' })).toEqual(['latest', 'mine']);
		expect(pick({ kind: 'manual', text: 'a\r\nb' })).toEqual(['a', 'b']);
		expect(pick({ kind: 'manual', text: '' })).toEqual([]);

		const touching = mergeLines(base, base.with(1, 'mine'), base.with(2, 'latest'));
		expect(touching?.some((chunk) => chunk.type === 'conflict')).toBe(true);
	});

	it('preserves trailing and blank lines exactly', () => {
		const plan = planKnowledgeMerge(
			{ title: 'T', tags: [], body_markdown: 'a\n\nb\n\nc\n' },
			{ title: 'T', tags: [], body_markdown: 'A\r\n\r\nb\r\n\r\nc\r\n' },
			{ title: 'T', tags: [], body_markdown: 'a\n\nb\n\nc\n\nd\n' }
		);
		expect(resolveMergedBody(plan.body ?? [], {})).toBe('A\n\nb\n\nc\n\nd\n');
	});

	it('merges tags as sets and reports an oversized result', () => {
		expect(mergeTags(['a', 'b'], ['a', 'c'], ['a', 'b', 'd'])).toEqual(['a', 'd', 'c']);
		const many = (prefix: string) => Array.from({ length: 7 }, (_, index) => `${prefix}${index}`);
		const version = (tags: string[]) => ({ title: 'T', body_markdown: 'x', tags });
		expect(
			planKnowledgeMerge(version([]), version(many('m')), version(many('l'))).tooManyTags
		).toBe(true);
	});

	it('takes the side that changed the title and flags competing titles', () => {
		const titled = (title: string) => ({ title, body_markdown: '', tags: [] });
		const title = (mine: string, latest: string) =>
			planKnowledgeMerge(titled('Base'), titled(mine), titled(latest)).title;
		expect(title('Mine', 'Base')).toBe('Mine');
		expect(title('Base', 'Latest')).toBe('Latest');
		expect(title('Same', 'Same')).toBe('Same');
		expect(title('Mine', 'Latest')).toBeNull();
	});
});
