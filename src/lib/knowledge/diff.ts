/** Combined changed-region lines above which a comparison is not attempted. */
export const KNOWLEDGE_DIFF_MAX_LINES = 8000;
/** Added plus removed lines above which a comparison is abandoned. */
export const KNOWLEDGE_DIFF_MAX_EDITS = 1000;

/** Half-open line ranges that differ between `a` and `b`. */
export interface DiffHunk {
	aStart: number;
	aEnd: number;
	bStart: number;
	bEnd: number;
}

export type DiffRow =
	| { type: 'same' | 'removed' | 'added'; text: string }
	| { type: 'gap'; count: number };

export interface TextDiff {
	rows: DiffRow[];
	added: number;
	removed: number;
}

/**
 * Compares two line lists and returns their changed ranges in order, or null when
 * the comparison exceeds its work limits.
 */
export function diffLines(a: readonly string[], b: readonly string[]): DiffHunk[] | null {
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}

	const n = endA - start;
	const m = endB - start;
	if (n + m === 0) return [];
	if (n + m > KNOWLEDGE_DIFF_MAX_LINES) return null;
	if (n === 0 || m === 0) return [{ aStart: start, aEnd: endA, bStart: start, bEnd: endB }];

	// Greedy shortest-edit search. `trace[d]` keeps the frontier reached before step
	// d, for diagonals -d-1 to d+1, so the chosen path can be walked back.
	const maxEdits = Math.min(n + m, KNOWLEDGE_DIFF_MAX_EDITS);
	const offset = maxEdits + 1;
	const frontier = new Int32Array(2 * maxEdits + 3);
	const trace: Int32Array[] = [];
	let editCount = -1;

	search: for (let d = 0; d <= maxEdits; d++) {
		trace.push(frontier.slice(offset - d - 1, offset + d + 2));
		for (let k = -d; k <= d; k += 2) {
			const down = k === -d || (k !== d && frontier[offset + k - 1] < frontier[offset + k + 1]);
			let x = down ? frontier[offset + k + 1] : frontier[offset + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[start + x] === b[start + y]) {
				x++;
				y++;
			}
			frontier[offset + k] = x;
			if (x >= n && y >= m) {
				editCount = d;
				break search;
			}
		}
	}
	if (editCount < 0) return null;

	const edits: DiffHunk[] = [];
	let x = n;
	let y = m;
	for (let d = editCount; d > 0; d--) {
		const before = trace[d];
		const base = d + 1;
		const k = x - y;
		const down = k === -d || (k !== d && before[base + k - 1] < before[base + k + 1]);
		const fromX = before[base + (down ? k + 1 : k - 1)];
		const fromY = fromX - (down ? k + 1 : k - 1);
		edits.push({
			aStart: start + fromX,
			aEnd: start + fromX + (down ? 0 : 1),
			bStart: start + fromY,
			bEnd: start + fromY + (down ? 1 : 0)
		});
		x = fromX;
		y = fromY;
	}

	const hunks: DiffHunk[] = [];
	for (const edit of edits.reverse()) {
		const last = hunks.at(-1);
		if (last && last.aEnd === edit.aStart && last.bEnd === edit.bStart) {
			last.aEnd = edit.aEnd;
			last.bEnd = edit.bEnd;
		} else {
			hunks.push(edit);
		}
	}
	return hunks;
}

/**
 * Builds plain-text rows for a line comparison, collapsing long unchanged runs.
 * Returns null when the texts are too large or too different to compare.
 */
export function compareText(before: string, after: string, context = 3): TextDiff | null {
	const a = before.split('\n');
	const b = after.split('\n');
	const hunks = diffLines(a, b);
	if (!hunks) return null;

	const rows: DiffRow[] = [];
	let added = 0;
	let removed = 0;
	let position = 0;

	const pushSame = (from: number, to: number) => {
		for (let i = from; i < to; i++) rows.push({ type: 'same', text: a[i] });
	};
	const pushUnchanged = (to: number, keepHead: number, keepTail: number) => {
		const hidden = to - position - keepHead - keepTail;
		if (hidden > 1) {
			pushSame(position, position + keepHead);
			rows.push({ type: 'gap', count: hidden });
			pushSame(to - keepTail, to);
		} else {
			pushSame(position, to);
		}
		position = to;
	};

	hunks.forEach((hunk, index) => {
		pushUnchanged(hunk.aStart, index === 0 ? 0 : context, context);
		for (let i = hunk.aStart; i < hunk.aEnd; i++) rows.push({ type: 'removed', text: a[i] });
		for (let i = hunk.bStart; i < hunk.bEnd; i++) rows.push({ type: 'added', text: b[i] });
		removed += hunk.aEnd - hunk.aStart;
		added += hunk.bEnd - hunk.bStart;
		position = hunk.aEnd;
	});
	if (hunks.length > 0) pushUnchanged(a.length, context, 0);

	return { rows, added, removed };
}
