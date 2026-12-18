import { describe, expect, it } from 'vitest';
import {
	addCalendarDays,
	formatYearMonthLabel,
	isValidIsoDate,
	isValidYearMonth,
	monthBounds,
	yearMonthFromIsoDate
} from './dates';

describe('isValidIsoDate', () => {
	it('accepts valid calendar dates including leap days and years 0000-0099', () => {
		expect(isValidIsoDate('2026-12-16')).toBe(true);
		expect(isValidIsoDate('2024-02-29')).toBe(true);
		expect(isValidIsoDate('2000-02-29')).toBe(true);
		expect(isValidIsoDate('2026-01-01')).toBe(true);
		expect(isValidIsoDate('0000-02-29')).toBe(true);
		expect(isValidIsoDate('0004-02-29')).toBe(true);
		expect(isValidIsoDate('0050-06-15')).toBe(true);
		expect(isValidIsoDate('0099-12-31')).toBe(true);
	});

	it('rejects impossible calendar dates and malformed strings', () => {
		for (const bad of [
			'',
			'2026-12-1',
			'12/16/2026',
			'2025-02-29',
			'2026-02-29',
			'0001-02-29',
			'0099-02-29',
			'2026-04-31',
			'2026-13-01',
			'2026-00-10',
			'2026-01-00',
			'2026-12-16T00:00:00Z'
		]) {
			expect(isValidIsoDate(bad), `expected ${bad} to be invalid`).toBe(false);
		}
	});
});

describe('isValidYearMonth', () => {
	it('validates strict YYYY-MM strings', () => {
		expect(isValidYearMonth('2026-01')).toBe(true);
		expect(isValidYearMonth('2026-12')).toBe(true);
		expect(isValidYearMonth('2026-00')).toBe(false);
		expect(isValidYearMonth('2026-13')).toBe(false);
		expect(isValidYearMonth('2026-1')).toBe(false);
		expect(isValidYearMonth('2026-12-01')).toBe(false);
	});
});

describe('monthBounds', () => {
	it('computes start and exclusive next-month start for ordinary months', () => {
		expect(monthBounds('2026-01')).toEqual({
			start: '2026-01-01',
			nextStart: '2026-02-01'
		});
		expect(monthBounds('2024-02')).toEqual({
			start: '2024-02-01',
			nextStart: '2024-03-01'
		});
	});

	it('rolls December over into January of the following year', () => {
		expect(monthBounds('2026-12')).toEqual({
			start: '2026-12-01',
			nextStart: '2027-01-01'
		});
	});

	it('throws RangeError for invalid months', () => {
		expect(() => monthBounds('2026-13')).toThrow(RangeError);
		expect(() => monthBounds('2026-00')).toThrow(RangeError);
		expect(() => monthBounds('2026-12-01')).toThrow(RangeError);
	});
});

describe('addCalendarDays', () => {
	it('handles positive, zero, and negative offsets across month, year, and leap boundaries', () => {
		expect(addCalendarDays('2026-12-16', 0)).toBe('2026-12-16');
		expect(addCalendarDays('2026-12-16', 30)).toBe('2027-01-15');
		expect(addCalendarDays('2026-12-16', 31)).toBe('2027-01-16');
		expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
		expect(addCalendarDays('2027-01-01', -1)).toBe('2026-12-31');
		expect(addCalendarDays('2024-02-28', 1)).toBe('2024-02-29');
		expect(addCalendarDays('2024-02-29', 1)).toBe('2024-03-01');
		expect(addCalendarDays('2025-02-28', 1)).toBe('2025-03-01');
	});

	it('is unaffected by US DST transition dates', () => {
		// Spring forward (2026-03-08) and fall back (2026-11-01)
		expect(addCalendarDays('2026-03-07', 1)).toBe('2026-03-08');
		expect(addCalendarDays('2026-03-08', 1)).toBe('2026-03-09');
		expect(addCalendarDays('2026-10-31', 1)).toBe('2026-11-01');
		expect(addCalendarDays('2026-11-01', 1)).toBe('2026-11-02');
	});

	it('handles years 0000-0099 without 1900-offset coercion', () => {
		expect(addCalendarDays('0004-02-28', 1)).toBe('0004-02-29');
		expect(addCalendarDays('0004-02-29', 1)).toBe('0004-03-01');
		expect(addCalendarDays('0050-06-15', 10)).toBe('0050-06-25');
		expect(addCalendarDays('0099-12-31', 1)).toBe('0100-01-01');
		expect(addCalendarDays('0001-01-01', -1)).toBe('0000-12-31');
	});

	it('throws RangeError for invalid dates or non-integer day offsets', () => {
		expect(() => addCalendarDays('2026-02-29', 1)).toThrow(RangeError);
		expect(() => addCalendarDays('2026-12-16', 1.5)).toThrow(RangeError);
		expect(() => addCalendarDays('2026-12-16', Number.NaN)).toThrow(RangeError);
	});
});

describe('yearMonthFromIsoDate', () => {
	it('extracts YYYY-MM from valid ISO dates and rejects invalid dates', () => {
		expect(yearMonthFromIsoDate('2026-12-16')).toBe('2026-12');
		expect(() => yearMonthFromIsoDate('2026-02-29')).toThrow(RangeError);
	});
});

describe('formatYearMonthLabel', () => {
	it('formats calendar months without timezone shift and rejects invalid values', () => {
		expect(formatYearMonthLabel('2026-01')).toBe('January 2026');
		expect(formatYearMonthLabel('2026-12')).toBe('December 2026');
		expect(formatYearMonthLabel('2027-02')).toBe('February 2027');
		expect(() => formatYearMonthLabel('2026-13')).toThrow(RangeError);
		expect(() => formatYearMonthLabel('2026-12-01')).toThrow(RangeError);
	});
});
