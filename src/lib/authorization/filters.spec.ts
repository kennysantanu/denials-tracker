import { describe, expect, it } from 'vitest';
import type { AuthorizationsDefaultView } from './defaultView';
import {
	BUILT_IN_TRACKER_DEFAULTS,
	buildRenewalPrintUrl,
	buildRenewalsUrl,
	buildTrackerUrl,
	countAdvancedTrackerFilters,
	hasActiveRenewalFilters,
	hasActiveTrackerFilters,
	hasRecognizedTrackerQuery,
	parseRenewalQuery,
	parseTrackerQuery,
	sanitizeReturnTo,
	splitRenewalGroups
} from './filters';

const TODAY = '2026-12-16';

const PERSONAL_DEFAULT: AuthorizationsDefaultView = {
	version: 1,
	facilityId: 4,
	insuranceId: null,
	closed: 'open',
	status: 'active',
	progress: null,
	renewalWindow: { kind: 'this_month' },
	sort: { key: 'qty', dir: 'desc' },
	pageSize: 50
};

describe('parseTrackerQuery', () => {
	it('returns built-in all-records view at page 1 with pageSize 25 and explicit fallback URL', () => {
		const res = parseTrackerQuery(new URLSearchParams(), TODAY);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.uiFilters).toEqual(BUILT_IN_TRACKER_DEFAULTS);
		expect(res.sqlFilters).toEqual({
			sort: null,
			dir: 'asc',
			search: null,
			patientId: null,
			facilityId: null,
			insuranceId: null,
			closed: 'all',
			status: null,
			progress: null,
			renewFrom: null,
			renewBefore: null,
			page: 1,
			pageSize: 25
		});
		expect(hasActiveTrackerFilters(res.uiFilters)).toBe(false);
		expect(countAdvancedTrackerFilters(res.uiFilters)).toBe(0);
		expect(buildTrackerUrl(res.uiFilters)).toBe('/authorizations?closed=all');
	});

	it('applies landing view only when zero recognized tracker keys are present', () => {
		const bare = parseTrackerQuery(new URLSearchParams(), TODAY, PERSONAL_DEFAULT);
		expect(bare.ok).toBe(true);
		if (bare.ok) {
			expect(bare.uiFilters).toMatchObject({
				facilityId: 4,
				closed: 'open',
				status: 'active',
				window: 'this_month',
				sort: 'qty',
				dir: 'desc',
				page: 1,
				pageSize: 50
			});
			expect(bare.sqlFilters).toMatchObject({
				facilityId: 4,
				closed: 'open',
				status: 'active',
				renewFrom: '2026-12-01',
				renewBefore: '2027-01-01',
				sort: 'qty',
				dir: 'desc',
				page: 1,
				pageSize: 50
			});
		}

		// Ignores unrelated and named-action keys
		const actionAndUtm = parseTrackerQuery(
			new URLSearchParams('/saveDefault=&utm_source=bookmark'),
			TODAY,
			PERSONAL_DEFAULT
		);
		expect(
			hasRecognizedTrackerQuery(new URLSearchParams('/saveDefault=&utm_source=bookmark'))
		).toBe(false);
		expect(actionAndUtm.ok).toBe(true);
		if (actionAndUtm.ok) {
			expect(actionAndUtm.uiFilters.facilityId).toBe(4);
			expect(actionAndUtm.uiFilters.pageSize).toBe(50);
		}

		// Explicit recognized keys ignore the landing view and use built-in defaults for omitted fields
		const page2 = parseTrackerQuery(new URLSearchParams('page=2'), TODAY, PERSONAL_DEFAULT);
		expect(page2.ok).toBe(true);
		if (page2.ok) {
			expect(page2.uiFilters).toMatchObject({
				facilityId: null,
				closed: 'all',
				status: null,
				window: '',
				sort: null,
				page: 2,
				pageSize: 25
			});
		}

		const facilityOnly = parseTrackerQuery(
			new URLSearchParams('facilityId=1'),
			TODAY,
			PERSONAL_DEFAULT
		);
		expect(facilityOnly.ok).toBe(true);
		if (facilityOnly.ok) {
			expect(facilityOnly.uiFilters).toMatchObject({
				facilityId: 1,
				closed: 'all',
				status: null,
				window: '',
				sort: null,
				page: 1,
				pageSize: 25
			});
		}

		const explicitAll = parseTrackerQuery(
			new URLSearchParams('closed=all'),
			TODAY,
			PERSONAL_DEFAULT
		);
		expect(explicitAll.ok).toBe(true);
		if (explicitAll.ok) {
			expect(explicitAll.uiFilters).toEqual(BUILT_IN_TRACKER_DEFAULTS);
		}

		// Empty recognized key still counts as an explicit URL
		const emptySearch = parseTrackerQuery(new URLSearchParams('search='), TODAY, PERSONAL_DEFAULT);
		expect(emptySearch.ok).toBe(true);
		if (emptySearch.ok) {
			expect(emptySearch.uiFilters).toEqual(BUILT_IN_TRACKER_DEFAULTS);
		}
	});

	it('resolves relative and custom renewal windows on a landing view using clinic today', () => {
		const next30 = parseTrackerQuery(new URLSearchParams(), '2027-01-10', {
			...PERSONAL_DEFAULT,
			closed: 'closed',
			renewalWindow: { kind: 'next_30_days' }
		});
		expect(next30.ok).toBe(true);
		if (next30.ok) {
			expect(next30.sqlFilters.closed).toBe('closed');
			expect(next30.sqlFilters.renewFrom).toBe('2027-01-10');
			expect(next30.sqlFilters.renewBefore).toBe('2027-02-10');
		}

		const custom = parseTrackerQuery(new URLSearchParams(), TODAY, {
			...PERSONAL_DEFAULT,
			closed: 'all',
			renewalWindow: { kind: 'custom', from: '2026-12-01', through: '2026-12-31' }
		});
		expect(custom.ok).toBe(true);
		if (custom.ok) {
			expect(custom.uiFilters.renewFrom).toBe('2026-12-01');
			expect(custom.uiFilters.renewTo).toBe('2026-12-31');
			expect(custom.sqlFilters.renewFrom).toBe('2026-12-01');
			expect(custom.sqlFilters.renewBefore).toBe('2027-01-01');
		}

		const overdue = parseTrackerQuery(new URLSearchParams(), TODAY, {
			...PERSONAL_DEFAULT,
			closed: 'closed',
			renewalWindow: { kind: 'overdue' }
		});
		expect(overdue.ok).toBe(true);
		if (overdue.ok) {
			expect(overdue.uiFilters.closed).toBe('open');
			expect(overdue.sqlFilters.closed).toBe('open');
			expect(overdue.sqlFilters.renewBefore).toBe(TODAY);
		}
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
		expect(parseTrackerQuery(new URLSearchParams(query), TODAY, PERSONAL_DEFAULT)).toMatchObject({
			ok: false
		});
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
		expect(buildTrackerUrl(parsed.uiFilters, { sort: null, dir: 'asc', page: 1 })).toBe(
			'/authorizations?facilityId=4&pageSize=50'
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

	it('preserves legacy renewBefore and overdue constraints across URL round-trip', () => {
		const res = parseTrackerQuery(
			new URLSearchParams('renewFrom=2026-12-01&renewBefore=2027-01-01'),
			TODAY
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		expect(res.uiFilters.renewTo).toBe('2026-12-31');
		expect(res.sqlFilters.renewBefore).toBe('2027-01-01');

		const serializedCustom = buildTrackerUrl(res.uiFilters);
		const reparsedCustom = parseTrackerQuery(
			new URL(serializedCustom, 'http://localhost').searchParams,
			TODAY,
			PERSONAL_DEFAULT
		);
		expect(reparsedCustom.ok).toBe(true);
		if (reparsedCustom.ok) {
			expect(reparsedCustom.sqlFilters).toEqual(res.sqlFilters);
		}

		const overdueClosed = parseTrackerQuery(
			new URLSearchParams('overdue=1&closed=closed'),
			TODAY,
			PERSONAL_DEFAULT
		);
		expect(overdueClosed.ok).toBe(true);
		if (!overdueClosed.ok) return;

		expect(overdueClosed.uiFilters.overdue).toBe(true);
		expect(overdueClosed.uiFilters.closed).toBe('open');
		expect(overdueClosed.sqlFilters.closed).toBe('open');
		expect(overdueClosed.sqlFilters.renewBefore).toBe(TODAY);

		const serializedOverdue = buildTrackerUrl(overdueClosed.uiFilters);
		expect(serializedOverdue).toBe('/authorizations?overdue=1');
		const reparsedOverdue = parseTrackerQuery(
			new URL(serializedOverdue, 'http://localhost').searchParams,
			TODAY,
			PERSONAL_DEFAULT
		);
		expect(reparsedOverdue.ok).toBe(true);
		if (reparsedOverdue.ok) {
			expect(reparsedOverdue.sqlFilters).toEqual(overdueClosed.sqlFilters);
		}
	});

	it('counts open-only and closed-only as active advanced filters and counts Overdue once', () => {
		expect(countAdvancedTrackerFilters({ ...BUILT_IN_TRACKER_DEFAULTS, closed: 'open' })).toBe(1);
		expect(countAdvancedTrackerFilters({ ...BUILT_IN_TRACKER_DEFAULTS, closed: 'closed' })).toBe(1);
		expect(
			countAdvancedTrackerFilters({
				...BUILT_IN_TRACKER_DEFAULTS,
				closed: 'open',
				overdue: true,
				window: 'overdue'
			})
		).toBe(1);
		expect(
			countAdvancedTrackerFilters({
				...BUILT_IN_TRACKER_DEFAULTS,
				closed: 'open',
				window: 'this_month'
			})
		).toBe(2);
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
			expect(monthRes.sqlFilters.closed).toBe('all');
			expect(monthRes.sqlFilters.renewFrom).toBe('2026-12-01');
			expect(monthRes.sqlFilters.renewBefore).toBe('2027-01-01');
		}

		const next30Res = parseTrackerQuery(new URLSearchParams('window=next_30_days'), TODAY);
		expect(next30Res.ok).toBe(true);
		if (next30Res.ok) {
			expect(next30Res.sqlFilters.closed).toBe('all');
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

	it.each(['pending_approval', 'renewal_due', 'expiring_soon'])(
		'rejects the retired authorization status %s in explicit queries',
		(status) => {
			expect(parseTrackerQuery(new URLSearchParams({ status }), TODAY).ok).toBe(false);
		}
	);

	it('builds canonical tracker URLs preserving filters and omitting built-in defaults', () => {
		const parsed = parseTrackerQuery(
			new URLSearchParams(
				'search=Smith&patientId=9&facilityId=4&insuranceId=7&closed=open&status=expired&progress=requested&page=2&pageSize=50'
			),
			TODAY
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		expect(parsed.uiFilters.patientId).toBe(9);
		expect(
			hasActiveTrackerFilters({
				...BUILT_IN_TRACKER_DEFAULTS,
				patientId: 9
			})
		).toBe(true);
		expect(buildTrackerUrl(parsed.uiFilters)).toBe(
			'/authorizations?search=Smith&patientId=9&facilityId=4&insuranceId=7&closed=open&status=expired&progress=requested&pageSize=50&page=2'
		);
		expect(buildTrackerUrl(parsed.uiFilters, { page: 1 })).not.toContain('page=');
		expect(buildTrackerUrl(parsed.uiFilters, { page: 1 })).toContain('patientId=9');
		expect(buildTrackerUrl(BUILT_IN_TRACKER_DEFAULTS, { sort: 'qty', dir: 'desc' })).toBe(
			'/authorizations?sort=qty&dir=desc'
		);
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
			renewalStatus: null,
			includeEarlier: true,
			page: 1,
			noDatePage: 1,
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
				'month=2027-01&facilityId=12&insuranceId=7&renewalStatus=requested&includeEarlier=false&page=2&noDatePage=4&pageSize=50'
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
			'/authorizations/renewals?month=2027-01&facilityId=12&insuranceId=7&renewalStatus=requested&includeEarlier=false&pageSize=50&page=2&noDatePage=4'
		);
		expect(buildRenewalPrintUrl(res.uiFilters)).toBe(
			'/authorizations/renewals/print?month=2027-01&facilityId=12&insuranceId=7&renewalStatus=requested&includeEarlier=false&pageSize=50&page=2&noDatePage=4'
		);
	});

	it('maps legacy progress URLs to the canonical workflow filter and rejects mixed or invalid inputs', () => {
		const parsed = parseRenewalQuery(new URLSearchParams('progress=received'), TODAY);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		expect(parsed.sqlFilters.renewalStatus).toBe('renewed');
		expect(parsed.printFilters.renewalStatus).toBe('renewed');
		expect(buildRenewalsUrl(parsed.uiFilters, {}, '2026-12')).toBe(
			'/authorizations/renewals?renewalStatus=renewed'
		);
		expect(buildRenewalPrintUrl(parsed.uiFilters)).toBe(
			'/authorizations/renewals/print?month=2026-12&renewalStatus=renewed'
		);

		for (const invalid of [
			'status=active',
			'status=renewal_due',
			'progress=renewed',
			'renewalStatus=received',
			'progress=requested&renewalStatus=requested',
			'progress=requested&renewalStatus=',
			'noDatePage=0'
		]) {
			expect(parseRenewalQuery(new URLSearchParams(invalid), TODAY).ok, invalid).toBe(false);
		}
	});

	it('preserves the other page and resets only the pages affected by filter changes', () => {
		const parsed = parseRenewalQuery(
			new URLSearchParams('page=3&noDatePage=4&facilityId=8&renewalStatus=requested'),
			TODAY
		);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		const filters = parsed.uiFilters;
		const params = (overrides: Parameters<typeof buildRenewalsUrl>[1]) =>
			new URL(buildRenewalsUrl(filters, overrides, '2026-12'), 'http://localhost').searchParams;
		expect(params({ page: 2 }).get('noDatePage')).toBe('4');
		expect(params({ noDatePage: 2 }).get('page')).toBe('3');
		expect(params({ month: '2027-01' }).get('page')).toBeNull();
		expect(params({ month: '2027-01' }).get('noDatePage')).toBe('4');
		expect(params({ includeEarlier: false }).get('page')).toBeNull();
		expect(params({ includeEarlier: false }).get('noDatePage')).toBe('4');
		for (const overrides of [
			{ facilityId: 9 },
			{ insuranceId: 9 },
			{ renewalStatus: 'renewed' as const },
			{ pageSize: 50 }
		]) {
			const next = params(overrides);
			expect(next.get('page')).toBeNull();
			expect(next.get('noDatePage')).toBeNull();
		}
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

	it('splits rows cleanly into earlier outstanding, selected month, and no renewal date without duplicates', () => {
		const groups = splitRenewalGroups(
			[
				{ id: 1, renew_on: '2026-11-30' },
				{ id: 2, renew_on: '2026-12-01' },
				{ id: 3, renew_on: '2026-12-31' },
				{ id: 4, renew_on: '2027-01-01' },
				{ id: 5, renew_on: null }
			],
			'2026-12-01',
			'2027-01-01'
		);

		expect(groups.earlier.map((r) => r.id)).toEqual([1]);
		expect(groups.selectedMonth.map((r) => r.id)).toEqual([2, 3]);
		expect(groups.noRenewalDate.map((r) => r.id)).toEqual([5]);
	});
});
