import { describe, expect, it } from 'vitest';
import {
	applyKnowledgeLinkSelection,
	findKnowledgeLinkTrigger
} from './knowledgeLinkAutocomplete';

describe('knowledgeLinkAutocomplete helpers', () => {
	it('finds active [[ triggers with empty or typed prefixes on the same line', () => {
		expect(findKnowledgeLinkTrigger('See [[', 6)).toEqual({
			start: 4,
			end: 6,
			prefix: ''
		});

		expect(findKnowledgeLinkTrigger('Line 1\nCheck [[Aetna App', 24)).toEqual({
			start: 13,
			end: 24,
			prefix: 'Aetna App'
		});
	});

	it('rejects closed tokens, multiline spans, triple brackets, and over-length prefixes', () => {
		expect(findKnowledgeLinkTrigger('See [[Aetna]] more', 18)).toBeNull();
		expect(findKnowledgeLinkTrigger('See [[Aetna\nnext', 16)).toBeNull();
		expect(findKnowledgeLinkTrigger('See [[[Aetna', 12)).toBeNull();
		expect(findKnowledgeLinkTrigger(`See [[${'a'.repeat(121)}`, 127)).toBeNull();
	});

	it('inserts the selected title at the caret and consumes an immediately trailing ]]', () => {
		const simple = applyKnowledgeLinkSelection(
			'Check [[Ae later',
			{ start: 6, end: 10 },
			'Aetna Appeals'
		);
		expect(simple).toEqual({
			value: 'Check [[Aetna Appeals]] later',
			caret: 23
		});

		const alreadyClosed = applyKnowledgeLinkSelection(
			'Check [[Ae]] later',
			{ start: 6, end: 10 },
			'Aetna Appeals'
		);
		expect(alreadyClosed).toEqual({
			value: 'Check [[Aetna Appeals]] later',
			caret: 23
		});
	});
});
