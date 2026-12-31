import { describe, it, expect } from 'vitest';
import {
	extractAdjacentCodePhrases,
	isAllDigitKnowledgeToken,
	normalizeKnowledgeSearchField,
	normalizeKnowledgeTagsSearchText,
	prepareKnowledgeSearchQuery,
	tokenizeKnowledgeSearch
} from './search.mjs';

describe('tokenizeKnowledgeSearch', () => {
	it('splits code punctuation, hyphens, slashes, quotes, and whitespace identically for docs and queries', () => {
		expect(tokenizeKnowledgeSearch('CO-197')).toEqual(['co', '197']);
		expect(tokenizeKnowledgeSearch('UB-04')).toEqual(['ub', '04']);
		expect(tokenizeKnowledgeSearch('EOB/ERA')).toEqual(['eob', 'era']);
		expect(tokenizeKnowledgeSearch('CMS-1500')).toEqual(['cms', '1500']);
		expect(tokenizeKnowledgeSearch('PR-204')).toEqual(['pr', '204']);
		expect(tokenizeKnowledgeSearch('modifier-25')).toEqual(['modifier', '25']);
	});

	it('normalizes fullwidth and Unicode NFKC variants and preserves leading zeroes', () => {
		expect(tokenizeKnowledgeSearch('ＣＯ–１９７')).toEqual(['co', '197']);
		expect(tokenizeKnowledgeSearch('UB-04 / 00123')).toEqual(['ub', '04', '00123']);
		expect(tokenizeKnowledgeSearch('Café—naïve')).toEqual(['café', 'naïve']);
	});

	it('keeps token order and repetitions for document fields and tokenizes tags individually', () => {
		expect(normalizeKnowledgeSearchField('Appeal Aetna appeals for CO-197')).toBe(
			'appeal aetna appeals for co 197'
		);
		expect(normalizeKnowledgeTagsSearchText(['co-197', 'eob-era', 'ub-04'])).toBe(
			'co 197 eob era ub 04'
		);
	});

	it('returns empty tokens for punctuation-only or blank inputs', () => {
		expect(tokenizeKnowledgeSearch('--- / ??? ""')).toEqual([]);
		expect(tokenizeKnowledgeSearch('   ')).toEqual([]);
		expect(tokenizeKnowledgeSearch('')).toEqual([]);
	});

	it('identifies all-digit tokens', () => {
		expect(isAllDigitKnowledgeToken('197')).toBe(true);
		expect(isAllDigitKnowledgeToken('04')).toBe(true);
		expect(isAllDigitKnowledgeToken('co')).toBe(false);
		expect(isAllDigitKnowledgeToken('qzxv123')).toBe(false);
	});
});

describe('extractAdjacentCodePhrases and prepareKnowledgeSearchQuery', () => {
	it('extracts adjacent code-token phrases for billing codes and fullwidth inputs', () => {
		expect(extractAdjacentCodePhrases('CO-45')).toEqual(['co 45']);
		expect(extractAdjacentCodePhrases('CO-197')).toEqual(['co 197']);
		expect(extractAdjacentCodePhrases('ＣＯ–１９７')).toEqual(['co 197']);
		expect(extractAdjacentCodePhrases('PR-204')).toEqual(['pr 204']);
		expect(extractAdjacentCodePhrases('CMS-1500')).toEqual(['cms 1500']);
		expect(extractAdjacentCodePhrases('UB-04')).toEqual(['ub 04']);
		expect(extractAdjacentCodePhrases('modifier-25')).toEqual(['modifier 25']);
		expect(extractAdjacentCodePhrases('CARC 197')).toEqual(['carc 197']);
	});

	it('does not treat plain prose queries or standalone tokens as code phrases', () => {
		expect(extractAdjacentCodePhrases('Aetna appeal deadline')).toEqual([]);
		expect(extractAdjacentCodePhrases('197')).toEqual([]);
		expect(extractAdjacentCodePhrases('ERA')).toEqual([]);
	});

	it('preserves full normalized query sequence and deduplicates candidate terms', () => {
		const prepared = prepareKnowledgeSearchQuery('CO-197 appeal co-197');
		expect(prepared.normalizedQuery).toBe('co 197 appeal co 197');
		expect(prepared.terms).toEqual(['co', '197', 'appeal']);
		expect(prepared.codePhrases).toEqual(['co 197']);
	});
});
