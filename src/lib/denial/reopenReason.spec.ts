import { describe, expect, it } from 'vitest';
import { REOPEN_REASON_MAX_LENGTH, parseReopenReason } from './reopenReason';

describe('parseReopenReason', () => {
	it('rejects a non-string reason', () => {
		expect(parseReopenReason(null)).toEqual({ ok: false, error: 'Invalid reason.' });
		expect(parseReopenReason(new File(['x'], 'reason.txt'))).toEqual({
			ok: false,
			error: 'Invalid reason.'
		});
	});

	it('requires a non-empty reason after trim', () => {
		for (const raw of ['', '   ', '\n\t  ']) {
			expect(parseReopenReason(raw)).toEqual({ ok: false, error: 'A reason is required.' });
		}
	});

	it('rejects a trimmed reason longer than 2000 characters', () => {
		expect(parseReopenReason('a'.repeat(REOPEN_REASON_MAX_LENGTH + 1))).toEqual({
			ok: false,
			error: 'Reason must be 2000 characters or fewer.'
		});
		expect(parseReopenReason(`  ${'a'.repeat(REOPEN_REASON_MAX_LENGTH + 1)}  `)).toEqual({
			ok: false,
			error: 'Reason must be 2000 characters or fewer.'
		});
	});

	it('returns the trimmed reason when it is within the limit', () => {
		expect(parseReopenReason('  Appeal paid late  ')).toEqual({
			ok: true,
			reason: 'Appeal paid late'
		});
		expect(parseReopenReason('a'.repeat(REOPEN_REASON_MAX_LENGTH))).toEqual({
			ok: true,
			reason: 'a'.repeat(REOPEN_REASON_MAX_LENGTH)
		});
		expect(parseReopenReason(`  ${'a'.repeat(REOPEN_REASON_MAX_LENGTH)}  `)).toEqual({
			ok: true,
			reason: 'a'.repeat(REOPEN_REASON_MAX_LENGTH)
		});
	});
});
