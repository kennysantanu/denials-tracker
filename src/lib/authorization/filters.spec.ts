import { describe, expect, it } from 'vitest';
import {
	buildRenewalPrintUrl,
	buildRenewalsUrl,
	buildTrackerUrl,
	hasActiveRenewalFilters,
	hasActiveTrackerFilters,
	parseRenewalQuery,
	parseTrackerQuery,
	sanitizeReturnTo,
	splitRenewalGroups
} from './filters';

const TODAY = '2026-12-16';

describe('parseTrackerQuery', () => {
	it('returns default open view at page 1 with pageSize 25', () => {
		const res = parseTrackerQuery(new URLSearchParams(), TODAY);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.uiFilters).toEqual({
			sort: null,
			dir: 'asc',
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
			sort: null,
			dir: 'asc',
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
		expect(buildTrackerUrl(res.uiFilters)).toBe('/authorizations');
	});

	it.each([
		['sort=patient', 'patient', 'asc'],
		['sort=validity&dir=desc', 'validity', 'desc']
	])('parses %s for the UI and RPC', (query, sort, dir) => {
		expect(parseTrackerQuery(new URLSearchParams(query), TODAY)).toMatchObject({
			ok: true,
			uiFilters: { sort, dir },
			sqlFilters: { sort, dir }
		});
	});

	it.each(['sort=actions', 'sort=', 'sort=patient&dir=up', 'dir='])('rejects %s', (query) => {
		expect(parseTrackerQuery(new URLSearchParams(query), TODAY)).toMatchObject({ ok: false });
	});

	it('preserves filter and page-size state when changing the sort and resetting the page', () => {
		const parsed = parseTrackerQuery(
			new URLSearchParams('facilityId=4&sort=patient&dir=asc&page=2&pageSize=50'),
			TODAY
		);
		if (!parsed.ok) throw new Error(parsed.error);
		expect(buildTrackerUrl(parsed.uiFilters, { sort: 'qty', dir: 'desc', page: 1 })).toBe(
			'/authorizations?facilityId=4&sort=qty&dir=desc&pageSize=50'
		);
		expect(buildTrackerUrl(parsed.uiFilters, { facilityId: 7, page: 1 })).toBe(
			'/authorizations?facilityId=7&sort=patient&dir=asc&pageSize=50'
		);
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
		expect(sanitizeReturnTo('/authorizations/renewals?month=2026-12')).toBe(
			'/authorizations/renewals?month=2026-12'
		);
		expect(sanitizeReturnTo('https://evil.example/authorizations')).toBe('/authorizations');
		expect(sanitizeReturnTo('//evil.example/authorizations')).toBe('/authorizations');
		expect(sanitizeReturnTo('/authorizations-evil')).toBe('/authorizations');
		expect(sanitizeReturnTo('/record')).toBe('/authorizations');
		expect(sanitizeReturnTo(null)).toBe('/authorizations');
	});
});

describe('parseRenewalQuery and renewal URL builders', () => {
	it('defaults month to clinic calendar month and includeEarlier to true', () => {
		const res = parseRenewalQuery(new URLSearchParams(), TODAY);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.uiFilters).toEqual({
			month: '2026-12',
			facilityId: null,
			insuranceId: null,
			progress: null,
			status: null,
			includeEarlier: true,
			page: 1,
			pageSize: 25
		});
		expect(res.monthStart).toBe('2026-12-01');
		expect(res.nextMonthStart).toBe('2027-01-01');
		expect(res.printFilters.includeEarlier).toBe(true);
		expect(hasActiveRenewalFilters(res.uiFilters, '2026-12')).toBe(false);
	});

	it('parses explicit month, includeEarlier=false, and filter params and builds matching print URL', () => {
		const res = parseRenewalQuery(
			new URLSearchParams(
				'month=2027-01&facilityId=12&insuranceId=7&progress=requested&status=renewal_due&includeEarlier=false&page=2&pageSize=50'
			),
			TODAY
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.monthStart).toBe('2027-01-01');
		expect(res.nextMonthStart).toBe('2027-02-01');
		expect(res.uiFilters.includeEarlier).toBe(false);
		expect(hasActiveRenewalFilters(res.uiFilters, '2026-12')).toBe(true);
		expect(buildRenewalsUrl(res.uiFilters, {}, '2026-12')).toBe(
			'/authorizations/renewals?month=2027-01&facilityId=12&insuranceId=7&progress=requested&status=renewal_due&includeEarlier=false&pageSize=50&page=2'
		);
		expect(buildRenewalPrintUrl(res.uiFilters)).toBe(
			'/authorizations/renewals/print?month=2027-01&facilityId=12&insuranceId=7&includeEarlier=false&status=renewal_due&progress=requested'
		);
	});

	it('handles no-JS checkbox + hidden includeEarlierDefault fallback parameters cleanly', () => {
		const checkedRes = parseRenewalQuery(
			new URLSearchParams('month=2026-12&includeEarlier=true&includeEarlierDefault=false'),
			TODAY
		);
		expect(checkedRes.ok).toBe(true);
		if (checkedRes.ok) {
			expect(checkedRes.uiFilters.includeEarlier).toBe(true);
		}

		const uncheckedRes = parseRenewalQuery(
			new URLSearchParams('month=2026-12&includeEarlierDefault=false'),
			TODAY
		);
		expect(uncheckedRes.ok).toBe(true);
		if (uncheckedRes.ok) {
			expect(uncheckedRes.uiFilters.includeEarlier).toBe(false);
		}
	});

	it('rejects malformed month and invalid filter values', () => {
		expect(parseRenewalQuery(new URLSearchParams('month=2026-13'), TODAY).ok).toBe(false);
		expect(parseRenewalQuery(new URLSearchParams('facilityId=abc'), TODAY).ok).toBe(false);
		expect(parseRenewalQuery(new URLSearchParams('includeEarlier=maybe'), TODAY).ok).toBe(false);
	});

	it('splits rows cleanly into earlier outstanding and selected month without duplicates', () => {
		const groups = splitRenewalGroups(
			[
				{ id: 1, renew_on: '2026-11-30' },
				{ id: 2, renew_on: '2026-12-01' },
				{ id: 3, renew_on: '2026-12-31' },
				{ id: 4, renew_on: '2027-01-01' }
			],
			'2026-12-01',
			'2027-01-01'
		);

		expect(groups.earlier.map((r) => r.id)).toEqual([1]);
		expect(groups.selectedMonth.map((r) => r.id)).toEqual([2, 3]);
	});
});
