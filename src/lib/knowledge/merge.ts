import { KNOWLEDGE_TAG_MAX_COUNT, normalizeLineEndings } from './contracts.mjs';
import { diffLines, type DiffHunk } from './diff';

export interface KnowledgeVersion {
	title: string;
	body_markdown: string;
	tags: string[];
}

export type MergeChunk =
	| { type: 'merged'; lines: string[] }
	| { type: 'conflict'; id: number; base: string[]; mine: string[]; latest: string[] };

export type MergeChoice =
	| { kind: 'mine' }
	| { kind: 'latest' }
	| { kind: 'both' }
	| { kind: 'manual'; text: string };

export interface MergePlan {
	/** Null when both sides chose a different new title. */
	title: string | null;
	tags: string[];
	/** True when combining both tag lists exceeds the page limit. */
	tooManyTags: boolean;
	/** Null when the bodies are too large or too different to compare. */
	body: MergeChunk[] | null;
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((line, index) => line === b[index]);
}

/**
 * Combines two edits of the same base. Edits that overlap or touch become explicit
 * conflicts; identical edits and edits separated by unchanged lines are merged.
 */
export function mergeLines(
	base: readonly string[],
	mine: readonly string[],
	latest: readonly string[]
): MergeChunk[] | null {
	const mineHunks = diffLines(base, mine);
	const latestHunks = diffLines(base, latest);
	if (!mineHunks || !latestHunks) return null;

	const chunks: MergeChunk[] = [];
	const pushMerged = (lines: readonly string[]) => {
		if (lines.length === 0) return;
		const last = chunks.at(-1);
		if (last?.type === 'merged') last.lines.push(...lines);
		else chunks.push({ type: 'merged', lines: [...lines] });
	};

	let position = 0;
	let mineIndex = 0;
	let latestIndex = 0;
	let mineShift = 0;
	let latestShift = 0;
	let conflictId = 0;

	while (mineIndex < mineHunks.length || latestIndex < latestHunks.length) {
		const start = Math.min(
			mineHunks[mineIndex]?.aStart ?? Infinity,
			latestHunks[latestIndex]?.aStart ?? Infinity
		);
		let end = start;
		const mineStart = start + mineShift;
		const latestStart = start + latestShift;
		let usesMine = false;
		let usesLatest = false;

		const touches = (hunk: DiffHunk | undefined) => hunk !== undefined && hunk.aStart <= end;
		while (touches(mineHunks[mineIndex]) || touches(latestHunks[latestIndex])) {
			if (touches(mineHunks[mineIndex])) {
				const hunk = mineHunks[mineIndex++];
				end = Math.max(end, hunk.aEnd);
				mineShift = hunk.bEnd - hunk.aEnd;
				usesMine = true;
			} else {
				const hunk = latestHunks[latestIndex++];
				end = Math.max(end, hunk.aEnd);
				latestShift = hunk.bEnd - hunk.aEnd;
				usesLatest = true;
			}
		}

		pushMerged(base.slice(position, start));
		const mineLines = mine.slice(mineStart, end + mineShift);
		const latestLines = latest.slice(latestStart, end + latestShift);
		if (!usesLatest) pushMerged(mineLines);
		else if (!usesMine || sameLines(mineLines, latestLines)) pushMerged(latestLines);
		else {
			chunks.push({
				type: 'conflict',
				id: conflictId++,
				base: base.slice(start, end),
				mine: mineLines,
				latest: latestLines
			});
		}
		position = end;
	}

	pushMerged(base.slice(position));
	return chunks;
}

/** Applies my tag additions and removals to the latest tag list. */
export function mergeTags(
	base: readonly string[],
	mine: readonly string[],
	latest: readonly string[]
): string[] {
	const kept = latest.filter((tag) => mine.includes(tag) || !base.includes(tag));
	const added = mine.filter((tag) => !base.includes(tag) && !latest.includes(tag));
	return [...kept, ...added];
}

export function planKnowledgeMerge(
	base: KnowledgeVersion,
	mine: KnowledgeVersion,
	latest: KnowledgeVersion
): MergePlan {
	const lines = (version: KnowledgeVersion) =>
		normalizeLineEndings(version.body_markdown).split('\n');

	let title: string | null = null;
	if (mine.title === base.title || mine.title === latest.title) title = latest.title;
	else if (latest.title === base.title) title = mine.title;

	const tags = mergeTags(base.tags, mine.tags, latest.tags);
	return {
		title,
		tags,
		tooManyTags: tags.length > KNOWLEDGE_TAG_MAX_COUNT,
		body: mergeLines(lines(base), lines(mine), lines(latest))
	};
}

/** Builds the merged body, or returns null while any overlap has no choice. */
export function resolveMergedBody(
	chunks: readonly MergeChunk[],
	choices: Readonly<Record<number, MergeChoice | undefined>>
): string | null {
	const lines: string[] = [];
	for (const chunk of chunks) {
		if (chunk.type === 'merged') {
			lines.push(...chunk.lines);
			continue;
		}
		const choice = choices[chunk.id];
		if (!choice) return null;
		if (choice.kind === 'mine') lines.push(...chunk.mine);
		else if (choice.kind === 'latest') lines.push(...chunk.latest);
		else if (choice.kind === 'both') lines.push(...chunk.latest, ...chunk.mine);
		else if (choice.text !== '') lines.push(...normalizeLineEndings(choice.text).split('\n'));
	}
	return lines.join('\n');
}
