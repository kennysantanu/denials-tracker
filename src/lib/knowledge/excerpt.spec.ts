import { describe, expect, it } from 'vitest';
import {
	KNOWLEDGE_EXCERPT_MAX_LENGTH,
	KNOWLEDGE_EXCERPT_SOURCE_MAX,
	knowledgeExcerpt
} from './excerpt';

describe('knowledgeExcerpt', () => {
	it('keeps prose and visible link labels without markup or destinations', () => {
		expect(
			knowledgeExcerpt(
				'## Deadlines\n\nFile **within** 180 days via the [payer portal](https://portal.test/x). See [[Aetna Appeals]].'
			)
		).toBe('File within 180 days via the payer portal. See Aetna Appeals.');
		expect(knowledgeExcerpt('- First step\n- Second step')).toBe('First step Second step');
	});

	it('excludes code, raw HTML, tables, and bare addresses', () => {
		const excerpt = knowledgeExcerpt(
			[
				'```',
				'fenced secret',
				'```',
				'',
				'    indented secret',
				'',
				'<div>raw secret</div>',
				'',
				'| a | b |',
				'| - | - |',
				'| cell secret | x |',
				'',
				'Use `inline secret` at https://secret.test today.'
			].join('\n')
		);
		expect(excerpt).toBe('Use at today.');
	});

	it('returns null when the sample has no prose', () => {
		expect(knowledgeExcerpt('')).toBeNull();
		expect(knowledgeExcerpt('# Heading only')).toBeNull();
		expect(knowledgeExcerpt('```\ncode only\n```')).toBeNull();
		expect(knowledgeExcerpt('---\n\n***')).toBeNull();
	});

	it('caps its length on a word boundary', () => {
		const excerpt = knowledgeExcerpt('word '.repeat(100)) ?? '';
		expect([...excerpt].length).toBeLessThanOrEqual(KNOWLEDGE_EXCERPT_MAX_LENGTH);
		expect(excerpt).toMatch(/word…$/);
	});

	it('drops constructs cut off by the sample limit', () => {
		const cut = (tail: string) => {
			const lead = 'Intro prose. ';
			const filler = 'x'.repeat(KNOWLEDGE_EXCERPT_SOURCE_MAX);
			return knowledgeExcerpt(`${lead}${tail}${filler}`);
		};
		expect(cut('[label](https://secret.test/ ')).toBe('Intro prose.');
		expect(cut('`secret code ')).toBe('Intro prose.');
		expect(cut('<a href="https://secret.test" ')).toBe('Intro prose.');
	});
});
