import fs from 'node:fs/promises';
import path from 'node:path';
import { parseImportFrontmatter } from '../../../../scripts/knowledge-import-files.mjs';

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const SECTION_CONTENT_CAP = 4_000;
const COMBINED_CONTENT_CAP = 14_000;

interface ScannerSection {
	heading: string | null;
	content: string;
}

interface ScannerPage {
	relativePath: string;
	title: string;
	tags: string[];
	updated: string | null;
	confidence: string | null;
	modifiedAt: string;
	sections: ScannerSection[];
}

export interface LegacyScanHit {
	title: string;
	relative_path: string;
	heading: string | null;
	content: string;
}

function splitLegacySections(body: string): ScannerSection[] {
	const sections: ScannerSection[] = [];
	let heading: string | null = null;
	let buffer: string[] = [];

	const flush = () => {
		const content = buffer.join('\n').trim();
		if (content !== '') sections.push({ heading, content });
	};

	for (const line of body.split('\n')) {
		const match = line.match(HEADING_RE);
		if (match) {
			flush();
			heading = match[2];
			buffer = [line];
		} else {
			buffer.push(line);
		}
	}
	flush();
	return sections;
}

function tokenizeLegacy(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((token) => token.length >= 2);
}

function countOccurrences(haystack: string, token: string): number {
	let count = 0;
	let index = 0;
	while ((index = haystack.indexOf(token, index)) !== -1) {
		count++;
		index += token.length;
	}
	return count;
}

function scoreLegacySection(
	page: ScannerPage,
	section: ScannerSection,
	query: string,
	tokens: string[]
): number {
	const title = page.title.toLowerCase();
	const heading = (section.heading ?? '').toLowerCase();
	const tags = page.tags.map((tag) => tag.toLowerCase());
	const body = section.content.toLowerCase();
	const normalizedQuery = query.trim().toLowerCase();

	let score = 0;
	if (title !== '' && title === normalizedQuery) score += 100;
	if (title !== '' && tokens.every((token) => title.includes(token))) score += 50;

	for (const token of tokens) {
		if (title.includes(token)) score += 12;
		if (heading.includes(token)) score += 10;
		if (tags.some((tag) => tag === token || tag.includes(token))) score += 8;
		score += Math.min(countOccurrences(body, token), 5) * 2;
	}

	if (score === 0) return 0;

	if (page.confidence === 'high') score += 2;
	else if (page.confidence === 'medium') score += 1;

	const updatedRaw = page.updated ?? page.modifiedAt;
	if (updatedRaw) {
		const updated = new Date(`${updatedRaw}T00:00:00Z`).getTime();
		if (!Number.isNaN(updated) && Date.now() - updated < 180 * 24 * 60 * 60 * 1000) score += 1;
	}

	return score;
}

async function collectMarkdownFiles(root: string): Promise<string[]> {
	const results: string[] = [];
	async function walk(dir: string): Promise<void> {
		const entries = await fs.readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) await walk(full);
			else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) results.push(full);
		}
	}
	await walk(root);
	return results.sort();
}

/**
 * Frozen baseline lexical filesystem scanner matching the pre-cutover wiki
 * search algorithm for relevance comparison against Postgres search.
 */
export async function scanLegacyMarkdownCorpus(
	root: string,
	query: string,
	limit: number
): Promise<{ sections: LegacyScanHit[] }> {
	const realRoot = await fs.realpath(root);
	const files = await collectMarkdownFiles(realRoot);
	const pages: ScannerPage[] = [];

	for (const file of files) {
		const raw = await fs.readFile(file, 'utf8');
		const stat = await fs.stat(file);
		const { frontmatter, body } = parseImportFrontmatter(raw);
		const relativePath = path.relative(realRoot, file).split(path.sep).join('/');
		pages.push({
			relativePath,
			title: frontmatter.title ?? path.basename(relativePath).replace(/\.md$/i, ''),
			tags: [...frontmatter.tags, ...frontmatter.aliases],
			updated: frontmatter.updated,
			confidence: frontmatter.confidence,
			modifiedAt: stat.mtime.toISOString().slice(0, 10),
			sections: splitLegacySections(body)
		});
	}

	const tokens = tokenizeLegacy(query);
	const ranked = pages
		.flatMap((page) =>
			page.sections.map((section) => ({
				page,
				section,
				score: scoreLegacySection(page, section, query, tokens)
			}))
		)
		.filter((entry) => entry.score > 0)
		.sort((a, b) => {
			if (b.score !== a.score) return b.score - a.score;
			return (
				a.page.title.localeCompare(b.page.title) ||
				a.page.relativePath.localeCompare(b.page.relativePath)
			);
		});

	const sections: LegacyScanHit[] = [];
	let combinedChars = 0;
	for (const entry of ranked) {
		if (sections.length >= limit) break;
		const remaining = COMBINED_CONTENT_CAP - combinedChars;
		if (remaining < 200) break;
		const cap = Math.min(SECTION_CONTENT_CAP, remaining);
		const content =
			entry.section.content.length > cap
				? `${entry.section.content.slice(0, cap)}…[truncated]`
				: entry.section.content;
		combinedChars += content.length;
		sections.push({
			title: entry.page.title,
			relative_path: entry.page.relativePath,
			heading: entry.section.heading,
			content
		});
	}

	return { sections };
}
