import { describe, it, expect } from 'vitest';
import {
	KNOWLEDGE_BODY_MAX_BYTES,
	allocateKnowledgeSlug,
	generateKnowledgeSlugBase,
	knowledgeBodySchema,
	knowledgeDraftSchema,
	knowledgeTitleSchema,
	normalizeKnowledgeTag,
	normalizeKnowledgeTitleKey,
	opaqueUpdatedAtSchema,
	parseAndNormalizeTags,
	suggestKnowledgeInputSchema,
	versionedKnowledgeDraftSchema
} from './contracts.mjs';
import { opaqueUpdatedAtSchema as authOpaqueSchema } from '$lib/schemas/authorization';

describe('title and slug contracts', () => {
	it('normalizes title keys with Unicode NFKC, whitespace collapse, and lowercase', () => {
		expect(normalizeKnowledgeTitleKey('  Aetna   Appeals  ')).toBe('aetna appeals');
		expect(normalizeKnowledgeTitleKey('ＣＯ–１９７  Guide')).toBe('co–197 guide');
		expect(normalizeKnowledgeTitleKey('Aetna\tAppeals')).toBe('aetna appeals');
	});

	it('rejects control characters, line breaks, and knowledge-link delimiters in titles', () => {
		expect(knowledgeTitleSchema.safeParse('Aetna Appeals').success).toBe(true);
		expect(knowledgeTitleSchema.safeParse('').success).toBe(false);
		expect(knowledgeTitleSchema.safeParse('   ').success).toBe(false);
		expect(knowledgeTitleSchema.safeParse('A'.repeat(121)).success).toBe(false);
		expect(knowledgeTitleSchema.safeParse('Line\nBreak').success).toBe(false);
		expect(knowledgeTitleSchema.safeParse('Tab\tChar').success).toBe(false);
		expect(knowledgeTitleSchema.safeParse('Bad [[Link]]').success).toBe(false);
		expect(knowledgeTitleSchema.safeParse('Bad ]] Title').success).toBe(false);
		expect(knowledgeTitleSchema.safeParse('[Leading').success).toBe(false);
		expect(knowledgeTitleSchema.safeParse('Trailing]').success).toBe(false);
	});

	it('generates ASCII slugs folding Latin diacritics and falls back to page ID when non-ASCII', () => {
		expect(generateKnowledgeSlugBase('Café Résumé — Über')).toBe('cafe-resume-uber');
		expect(generateKnowledgeSlugBase('日本語ガイド', '12345678-1234-4123-8123-123456789abc')).toBe(
			'page-12345678-1234-4123-8123-123456789abc'
		);
	});

	it('avoids reserved slugs and allocates -2, -3 suffixes within 100 chars', () => {
		const taken = new Set(['aetna-appeals']);
		expect(allocateKnowledgeSlug('new', (s) => taken.has(s))).toBe('new-2');
		expect(allocateKnowledgeSlug('tags', (s) => taken.has(s))).toBe('tags-2');
		expect(allocateKnowledgeSlug('history', (s) => taken.has(s))).toBe('history-2');
		expect(allocateKnowledgeSlug('aetna-appeals', (s) => taken.has(s))).toBe('aetna-appeals-2');

		const longBase = 'a'.repeat(100);
		const allocated = allocateKnowledgeSlug(longBase, (s) => s === longBase);
		expect(allocated.length).toBeLessThanOrEqual(100);
		expect(allocated.endsWith('-2')).toBe(true);
	});
});

describe('tag normalization and draft schemas', () => {
	it('normalizes, deduplicates, sorts tags and reports rejected values', () => {
		expect(normalizeKnowledgeTag('  Prior_Auth / Aetna  ')).toBe('prior-auth-aetna');
		expect(normalizeKnowledgeTag('!!!')).toBeNull();
		expect(normalizeKnowledgeTag('a'.repeat(41))).toBeNull();

		const { tags, rejected } = parseAndNormalizeTags([
			'Appeals',
			'appeals',
			'CO-197',
			'!!!',
			'x'.repeat(45)
		]);
		expect(tags).toEqual(['appeals', 'co-197']);
		expect(rejected).toHaveLength(2);
	});

	it('shares opaqueUpdatedAtSchema with authorization schema', () => {
		expect(authOpaqueSchema).toBe(opaqueUpdatedAtSchema);
		expect(opaqueUpdatedAtSchema.safeParse('2026-12-30T15:00:00.123456Z').success).toBe(true);
		expect(opaqueUpdatedAtSchema.safeParse('   ').success).toBe(false);
		expect(opaqueUpdatedAtSchema.safeParse('x'.repeat(65)).success).toBe(false);
	});

	it('enforces body byte bounds, LF normalization, and strict draft fields', () => {
		const parsed = knowledgeDraftSchema.parse({
			title: '  Aetna Appeals  ',
			body_markdown: 'Line 1\r\nLine 2\rLine 3',
			tags: ['Appeals', 'aetna']
		});
		expect(parsed.title).toBe('Aetna Appeals');
		expect(parsed.body_markdown).toBe('Line 1\nLine 2\nLine 3');
		expect(parsed.tags).toEqual(['aetna', 'appeals']);

		expect(knowledgeBodySchema.safeParse('   \n\t ').success).toBe(false);
		expect(knowledgeBodySchema.safeParse('Contains\u0000NUL byte').success).toBe(false);
		expect(
			knowledgeDraftSchema.safeParse({
				title: 'Ok',
				body_markdown: 'Body with \u0000 NUL',
				tags: []
			}).success
		).toBe(false);
		expect(knowledgeBodySchema.safeParse('a'.repeat(KNOWLEDGE_BODY_MAX_BYTES + 1)).success).toBe(
			false
		);

		// Strict schema rejects unknown keys like actor or operation_id.
		expect(
			knowledgeDraftSchema.safeParse({
				title: 'Ok',
				body_markdown: 'Body',
				tags: [],
				actor_id: 'forged'
			}).success
		).toBe(false);

		expect(
			versionedKnowledgeDraftSchema.safeParse({
				title: 'Ok',
				body_markdown: 'Body',
				tags: [],
				expected_updated_at: '2026-12-30T12:00:00.000001Z'
			}).success
		).toBe(true);
	});

	it('enforces suggestion prefix bounds while allowing empty prefix', () => {
		expect(suggestKnowledgeInputSchema.safeParse({ kind: 'title', prefix: '' }).success).toBe(true);
		expect(
			suggestKnowledgeInputSchema.safeParse({ kind: 'title', prefix: 'a'.repeat(121) }).success
		).toBe(false);
		expect(
			suggestKnowledgeInputSchema.safeParse({ kind: 'tag', prefix: 'a'.repeat(41) }).success
		).toBe(false);
		expect(
			suggestKnowledgeInputSchema.safeParse({ kind: 'tag', prefix: 'a', limit: 11 }).success
		).toBe(false);
	});
});
