import { describe, expect, it } from 'vitest';
import { failedSecondaryQueries } from './recordPageLoad';

describe('failedSecondaryQueries', () => {
	it('ignores null errors', () => {
		expect(
			failedSecondaryQueries({
				denials: null,
				insurances: null,
				labels: null,
				files: null,
				notes: null
			})
		).toEqual([]);
	});

	it('returns names whose error is a non-null object, in query order', () => {
		expect(
			failedSecondaryQueries({
				files: { message: 'files' },
				denials: { message: 'denials' },
				labels: { message: 'labels' },
				notes: { message: 'notes' },
				insurances: { message: 'insurances' }
			})
		).toEqual(['denials', 'notes', 'insurances', 'labels', 'files']);
	});

	it('omits notes when the key is absent', () => {
		expect(failedSecondaryQueries({ denials: null })).toEqual([]);
		expect(failedSecondaryQueries({ denials: { message: 'denials' } })).toEqual(['denials']);
	});
});
