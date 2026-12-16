import { describe, expect, it } from 'vitest';
import { CLINIC_TIME_ZONE, clinicToday } from './clinicDate';

describe('clinicToday', () => {
	it('uses America/Los_Angeles as the clinic timezone', () => {
		expect(CLINIC_TIME_ZONE).toBe('America/Los_Angeles');
	});

	it('resolves winter clinic midnight boundaries accurately (PST = UTC-8)', () => {
		// 2026-12-17T07:59:59Z is still 2026-12-16 23:59:59 PST
		expect(clinicToday(new Date('2026-12-17T07:59:59Z'))).toBe('2026-12-16');
		// 2026-12-17T08:00:00Z is 2026-12-17 00:00:00 PST
		expect(clinicToday(new Date('2026-12-17T08:00:00Z'))).toBe('2026-12-17');
	});

	it('resolves summer clinic midnight boundaries accurately (PDT = UTC-7)', () => {
		// 2026-07-02T06:59:59Z is 2026-07-01 23:59:59 PDT
		expect(clinicToday(new Date('2026-07-02T06:59:59Z'))).toBe('2026-07-01');
		// 2026-07-02T07:00:00Z is 2026-07-02 00:00:00 PDT
		expect(clinicToday(new Date('2026-07-02T07:00:00Z'))).toBe('2026-07-02');
	});

	it('handles spring-forward and fall-back DST transition days cleanly', () => {
		// Spring forward: 2026-03-08 02:00 PST -> 03:00 PDT (UTC-7 after 10:00Z)
		expect(clinicToday(new Date('2026-03-08T07:59:59Z'))).toBe('2026-03-07');
		expect(clinicToday(new Date('2026-03-08T08:00:00Z'))).toBe('2026-03-08');
		expect(clinicToday(new Date('2026-03-09T06:59:59Z'))).toBe('2026-03-08');
		expect(clinicToday(new Date('2026-03-09T07:00:00Z'))).toBe('2026-03-09');

		// Fall back: 2026-11-01 02:00 PDT -> 01:00 PST (UTC-8 after 09:00Z)
		expect(clinicToday(new Date('2026-11-01T06:59:59Z'))).toBe('2026-10-31');
		expect(clinicToday(new Date('2026-11-01T07:00:00Z'))).toBe('2026-11-01');
		expect(clinicToday(new Date('2026-11-02T07:59:59Z'))).toBe('2026-11-01');
		expect(clinicToday(new Date('2026-11-02T08:00:00Z'))).toBe('2026-11-02');
	});
});
