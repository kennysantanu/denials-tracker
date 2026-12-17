import { describe, expect, it } from 'vitest';
import {
	buildTrackerUrl,
	hasActiveTrackerFilters,
	parseTrackerQuery,
	sanitizeReturnTo
} from './filters';

const TODAY = '2026-12-16';

describe('parseTrackerQuery', () => {
	it('returns default open view at page 1 with pageSize 25', () => {
		const res = parseTrackerQuery(new URLSearchParams(), TODAY);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.uiFilters).toEqual({
			search: '',
			patientId: null,
			facilityId: null,
			insuranceId: null,
			closed: 'open',
			status: null,
			progress: null,
			overdue: false,
			window: '',
			renewFrom: '',
			renewTo: '',
			page: 1,
			pageSize: 25
		});
		expect(res.sqlFilters).toEqual({
			search: null,
			patientId: null,
			facilityId: null,
			insuranceId: null,
			closed: 'open',
			status: null,
			progress: null,
			renewFrom: null,
			renewBefore: null,
			page: 1,
			pageSize: 25
		});
		expect(hasActiveTrackerFilters(res.uiFilters)).toBe(false);
	});

	it('converts inclusive renewTo into exclusive next-day renewBefore', () => {
		const res = parseTrackerQuery(
			new URLSearchParams('renewFrom=2026-12-01&renewTo=2026-12-31'),
			TODAY
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.uiFilters.window).toBe('custom');
		expect(res.uiFilters.renewFrom).toBe('2026-12-01');
		expect(res.uiFilters.renewTo).toBe('2026-12-31');
		expect(res.sqlFilters.renewFrom).toBe('2026-12-01');
		expect(res.sqlFilters.renewBefore).toBe('2027-01-01');
	});

	it('supports direct exclusive renewBefore parameter and derives inclusive renewTo', () => {
		const res = parseTrackerQuery(
			new URLSearchParams('renewFrom=2026-12-01&renewBefore=2027-01-01'),
			TODAY
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.uiFilters.renewTo).toBe('2026-12-31');
		expect(res.sqlFilters.renewBefore).toBe('2027-01-01');
	});

	it('maps overdue, this_month, and next_30_days windows into SQL bounds', () => {
		const overdueRes = parseTrackerQuery(new URLSearchParams('overdue=1'), TODAY);
		expect(overdueRes.ok).toBe(true);
		if (overdueRes.ok) {
			expect(overdueRes.uiFilters.overdue).toBe(true);
			expect(overdueRes.uiFilters.window).toBe('overdue');
			expect(overdueRes.sqlFilters.closed).toBe('open');
			expect(overdueRes.sqlFilters.renewFrom).toBeNull();
			expect(overdueRes.sqlFilters.renewBefore).toBe('2026-12-16');
		}

		const monthRes = parseTrackerQuery(new URLSearchParams('window=this_month'), TODAY);
		expect(monthRes.ok).toBe(true);
		if (monthRes.ok) {
			expect(monthRes.sqlFilters.renewFrom).toBe('2026-12-01');
			expect(monthRes.sqlFilters.renewBefore).toBe('2027-01-01');
		}

		const next30Res = parseTrackerQuery(new URLSearchParams('window=next_30_days'), TODAY);
		expect(next30Res.ok).toBe(true);
		if (next30Res.ok) {
			expect(next30Res.sqlFilters.renewFrom).toBe('2026-12-16');
			expect(next30Res.sqlFilters.renewBefore).toBe('2027-01-16');
		}
	});

	it('rejects reversed custom range, invalid dates, and out-of-range pagination', () => {
		expect(
			parseTrackerQuery(new URLSearchParams('renewFrom=2026-12-31&renewTo=2026-12-01'), TODAY).ok
		).toBe(false);
		expect(parseTrackerQuery(new URLSearchParams('renewFrom=2026-02-30'), TODAY).ok).toBe(false);
		expect(parseTrackerQuery(new URLSearchParams('pageSize=101'), TODAY).ok).toBe(false);
		expect(parseTrackerQuery(new URLSearchParams('facilityId=abc'), TODAY).ok).toBe(false);
		expect(parseTrackerQuery(new URLSearchParams('window=invalid'), TODAY).ok).toBe(false);
	});

	it('builds canonical tracker URLs preserving filters and omitting defaults', () => {
		const parsed = parseTrackerQuery(
			new URLSearchParams(
				'search=Smith&patientId=9&facilityId=4&insuranceId=7&closed=all&status=pending_approval&progress=requested&page=2&pageSize=50'
			),
			TODAY
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		expect(parsed.uiFilters.patientId).toBe(9);
		expect(
			hasActiveTrackerFilters({
				...parsed.uiFilters,
				search: '',
				facilityId: null,
				insuranceId: null,
				closed: 'open',
				status: null,
				progress: null
			})
		).toBe(true);
		expect(buildTrackerUrl(parsed.uiFilters)).toBe(
			'/authorizations?search=Smith&patientId=9&facilityId=4&insuranceId=7&closed=all&status=pending_approval&progress=requested&pageSize=50&page=2'
		);
		expect(buildTrackerUrl(parsed.uiFilters, { page: 1 })).not.toContain('page=');
		expect(buildTrackerUrl(parsed.uiFilters, { page: 1 })).toContain('patientId=9');
	});
});

describe('sanitizeReturnTo', () => {
	it('allows relative /authorizations paths and rejects external or unrelated targets', () => {
		expect(sanitizeReturnTo('/authorizations')).toBe('/authorizations');
		expect(sanitizeReturnTo('/authorizations?search=Doe&page=2')).toBe(
			'/authorizations?search=Doe&page=2'
		);
		expect(sanitizeReturnTo('/authorizations/42')).toBe('/authorizations/42');
		expect(sanitizeReturnTo('https://evil.example/authorizations')).toBe('/authorizations');
		expect(sanitizeReturnTo('//evil.example/authorizations')).toBe('/authorizations');
		expect(sanitizeReturnTo('/authorizations-evil')).toBe('/authorizations');
		expect(sanitizeReturnTo('/record')).toBe('/authorizations');
		expect(sanitizeReturnTo(null)).toBe('/authorizations');
	});
});
