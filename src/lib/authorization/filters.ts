import {
	addCalendarDays,
	isValidIsoDate,
	monthBounds,
	yearMonthFromIsoDate
} from '$lib/authorization/dates';
import type {
	AuthorizationRenewalItem,
	AuthorizationSearchFilters,
	AuthorizationSortDirection,
	AuthorizationSortKey,
	AuthorizationStatus,
	ClosedFilter,
	RenewalPrintFilters,
	RenewalProgress,
	RenewalWorklistFilters
} from '$lib/authorization/types';
import { authorizationFiltersSchema, renewalMonthSchema } from '$lib/schemas/authorization';

export const RENEWAL_WINDOWS = ['overdue', 'this_month', 'next_30_days', 'custom'] as const;
export type RenewalWindow = (typeof RENEWAL_WINDOWS)[number];

export interface TrackerUiFilters {
	sort: AuthorizationSortKey | null;
	dir: AuthorizationSortDirection;
	search: string;
	patientId: number | null;
	facilityId: number | null;
	insuranceId: number | null;
	closed: ClosedFilter;
	status: AuthorizationStatus | null;
	progress: RenewalProgress | null;
	overdue: boolean;
	window: RenewalWindow | '';
	renewFrom: string;
	renewTo: string;
	page: number;
	pageSize: number;
}

export type ParseTrackerQueryResult =
	| {
			ok: true;
			uiFilters: TrackerUiFilters;
			sqlFilters: AuthorizationSearchFilters;
	  }
	| {
			ok: false;
			error: string;
	  };

function parseWindowParam(raw: string | null): RenewalWindow | '' | null {
	if (!raw || raw.trim() === '') return '';
	const trimmed = raw.trim();
	if ((RENEWAL_WINDOWS as readonly string[]).includes(trimmed)) {
		return trimmed as RenewalWindow;
	}
	return null;
}

function parseOverdueParam(raw: string | null): boolean | null {
	if (raw === null || raw.trim() === '') return false;
	const lower = raw.trim().toLowerCase();
	if (lower === 'true' || lower === '1') return true;
	if (lower === 'false' || lower === '0') return false;
	return null;
}

/**
 * Parses and validates GET query parameters for `/authorizations`.
 * Converts preset windows (`overdue`, `this_month`, `next_30_days`) and inclusive
 * custom end dates (`renewTo`) into inclusive lower (`renewFrom`) and exclusive
 * upper (`renewBefore`) bounds for SQL filtering.
 */
export function parseTrackerQuery(
	searchParams: URLSearchParams,
	today: string
): ParseTrackerQueryResult {
	const rawWindow = parseWindowParam(searchParams.get('window'));
	if (rawWindow === null) {
		return { ok: false, error: 'Invalid renewal date window.' };
	}

	const rawOverdue = parseOverdueParam(searchParams.get('overdue'));
	if (rawOverdue === null) {
		return { ok: false, error: 'Invalid overdue filter.' };
	}

	const rawRenewFrom = (searchParams.get('renewFrom') ?? '').trim();
	const rawRenewTo = (searchParams.get('renewTo') ?? '').trim();
	const rawRenewBefore = (searchParams.get('renewBefore') ?? '').trim();

	if (rawRenewFrom && !isValidIsoDate(rawRenewFrom)) {
		return { ok: false, error: 'Renew from must be a valid YYYY-MM-DD calendar date.' };
	}
	if (rawRenewTo && !isValidIsoDate(rawRenewTo)) {
		return { ok: false, error: 'Renew through must be a valid YYYY-MM-DD calendar date.' };
	}
	if (rawRenewBefore && !isValidIsoDate(rawRenewBefore)) {
		return { ok: false, error: 'Renew before must be a valid YYYY-MM-DD calendar date.' };
	}

	let effectiveWindow: RenewalWindow | '' = rawWindow;
	if (rawOverdue && !effectiveWindow) {
		effectiveWindow = 'overdue';
	} else if (!effectiveWindow && (rawRenewFrom || rawRenewTo || rawRenewBefore)) {
		effectiveWindow = 'custom';
	}

	const overdue = effectiveWindow === 'overdue' || rawOverdue;

	let sqlRenewFrom: string | null = null;
	let sqlRenewBefore: string | null = null;
	let uiRenewFrom = '';
	let uiRenewTo = '';

	if (effectiveWindow === 'overdue') {
		sqlRenewFrom = null;
		sqlRenewBefore = today;
	} else if (effectiveWindow === 'this_month') {
		const bounds = monthBounds(yearMonthFromIsoDate(today));
		sqlRenewFrom = bounds.start;
		sqlRenewBefore = bounds.nextStart;
	} else if (effectiveWindow === 'next_30_days') {
		sqlRenewFrom = today;
		sqlRenewBefore = addCalendarDays(today, 31);
	} else if (effectiveWindow === 'custom') {
		sqlRenewFrom = rawRenewFrom || null;
		uiRenewFrom = rawRenewFrom;

		if (rawRenewTo) {
			sqlRenewBefore = addCalendarDays(rawRenewTo, 1);
			uiRenewTo = rawRenewTo;
		} else if (rawRenewBefore) {
			sqlRenewBefore = rawRenewBefore;
			uiRenewTo = addCalendarDays(rawRenewBefore, -1);
		}
	}

	const closedInput =
		overdue && !searchParams.get('closed') ? 'open' : (searchParams.get('closed') ?? undefined);

	const parsed = authorizationFiltersSchema.safeParse({
		sort: searchParams.get('sort'),
		dir: searchParams.get('dir') ?? undefined,
		search: searchParams.get('search') ?? undefined,
		patientId: searchParams.get('patientId') ?? undefined,
		facilityId: searchParams.get('facilityId') ?? undefined,
		insuranceId: searchParams.get('insuranceId') ?? undefined,
		closed: closedInput,
		status: searchParams.get('status') ?? undefined,
		progress: searchParams.get('progress') ?? undefined,
		renewFrom: sqlRenewFrom,
		renewBefore: sqlRenewBefore,
		page: searchParams.get('page') ?? undefined,
		pageSize: searchParams.get('pageSize') ?? undefined
	});

	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return {
			ok: false,
			error: issue?.message ?? 'Invalid authorization filter parameters.'
		};
	}

	const data = parsed.data;
	const sqlFilters: AuthorizationSearchFilters = {
		sort: data.sort,
		dir: data.dir,
		search: data.search,
		patientId: data.patientId,
		facilityId: data.facilityId,
		insuranceId: data.insuranceId,
		closed: overdue ? 'open' : data.closed,
		status: data.status,
		progress: data.progress,
		renewFrom: data.renewFrom,
		renewBefore: data.renewBefore,
		page: data.page,
		pageSize: data.pageSize
	};

	const uiFilters: TrackerUiFilters = {
		sort: data.sort,
		dir: data.dir,
		search: data.search ?? '',
		patientId: data.patientId,
		facilityId: data.facilityId,
		insuranceId: data.insuranceId,
		closed: overdue ? 'open' : data.closed,
		status: data.status,
		progress: data.progress,
		overdue,
		window: effectiveWindow,
		renewFrom: uiRenewFrom,
		renewTo: uiRenewTo,
		page: data.page,
		pageSize: data.pageSize
	};

	return { ok: true, uiFilters, sqlFilters };
}

export function hasActiveTrackerFilters(filters: TrackerUiFilters): boolean {
	return (
		filters.search.trim().length > 0 ||
		filters.patientId !== null ||
		countAdvancedTrackerFilters(filters) > 0
	);
}

export function countAdvancedTrackerFilters(filters: TrackerUiFilters): number {
	return [
		filters.facilityId !== null,
		filters.insuranceId !== null,
		filters.closed !== 'open',
		filters.status !== null,
		filters.progress !== null,
		filters.overdue || filters.window !== '' || filters.renewFrom !== '' || filters.renewTo !== ''
	].filter(Boolean).length;
}

export function buildTrackerUrl(
	base: TrackerUiFilters,
	overrides: Partial<TrackerUiFilters> = {}
): string {
	const merged: TrackerUiFilters = { ...base, ...overrides };
	const params = new URLSearchParams();

	const trimmedSearch = merged.search.trim();
	if (trimmedSearch) params.set('search', trimmedSearch);
	if (merged.patientId !== null) params.set('patientId', String(merged.patientId));
	if (merged.facilityId !== null) params.set('facilityId', String(merged.facilityId));
	if (merged.insuranceId !== null) params.set('insuranceId', String(merged.insuranceId));
	if (merged.closed !== 'open') params.set('closed', merged.closed);
	if (merged.status !== null) params.set('status', merged.status);
	if (merged.progress !== null) params.set('progress', merged.progress);

	if (merged.window === 'overdue' || merged.overdue) {
		params.set('overdue', '1');
	} else if (merged.window === 'this_month' || merged.window === 'next_30_days') {
		params.set('window', merged.window);
	} else if (merged.window === 'custom' || merged.renewFrom || merged.renewTo) {
		if (merged.renewFrom) params.set('renewFrom', merged.renewFrom);
		if (merged.renewTo) params.set('renewTo', merged.renewTo);
	}

	if (merged.sort !== null) {
		params.set('sort', merged.sort);
		params.set('dir', merged.dir);
	}
	if (merged.pageSize !== 25) params.set('pageSize', String(merged.pageSize));
	if (merged.page > 1) params.set('page', String(merged.page));

	const qs = params.toString();
	return `/authorizations${qs ? `?${qs}` : ''}`;
}

/**
 * Validates an optional return URL so back-navigation stays within `/authorizations`.
 */
export function sanitizeReturnTo(raw: string | null | undefined): string {
	if (!raw) return '/authorizations';
	const trimmed = raw.trim();
	if (
		!trimmed.startsWith('/authorizations') ||
		trimmed.startsWith('//') ||
		trimmed.includes('\r') ||
		trimmed.includes('\n')
	) {
		return '/authorizations';
	}
	const nextChar = trimmed.charAt('/authorizations'.length);
	if (nextChar !== '' && nextChar !== '?' && nextChar !== '/') {
		return '/authorizations';
	}
	return trimmed;
}

export interface RenewalUiFilters {
	month: string;
	facilityId: number | null;
	insuranceId: number | null;
	progress: RenewalProgress | null;
	status: AuthorizationStatus | null;
	includeEarlier: boolean;
	page: number;
	pageSize: number;
}

export type ParseRenewalQueryResult =
	| {
			ok: true;
			uiFilters: RenewalUiFilters;
			sqlFilters: RenewalWorklistFilters;
			printFilters: RenewalPrintFilters;
			monthStart: string;
			nextMonthStart: string;
	  }
	| {
			ok: false;
			error: string;
	  };

/**
 * Parses and validates GET query parameters for `/authorizations/renewals`
 * and `/authorizations/renewals/print`. Defaults `month` to the current clinic
 * calendar month and `includeEarlier` to `true`.
 */
export function parseRenewalQuery(
	searchParams: URLSearchParams,
	today: string
): ParseRenewalQueryResult {
	const rawMonth = searchParams.get('month');
	const monthInput =
		rawMonth === null || rawMonth.trim() === '' ? yearMonthFromIsoDate(today) : rawMonth;

	const rawIncludeEarlier = searchParams.get('includeEarlier');
	const includeEarlierInput =
		rawIncludeEarlier !== null && rawIncludeEarlier.trim() !== ''
			? rawIncludeEarlier
			: searchParams.get('includeEarlierDefault') === 'false'
				? 'false'
				: undefined;

	const parsed = renewalMonthSchema.safeParse({
		month: monthInput,
		facilityId: searchParams.get('facilityId') ?? undefined,
		insuranceId: searchParams.get('insuranceId') ?? undefined,
		progress: searchParams.get('progress') ?? undefined,
		status: searchParams.get('status') ?? undefined,
		includeEarlier: includeEarlierInput,
		page: searchParams.get('page') ?? undefined,
		pageSize: searchParams.get('pageSize') ?? undefined
	});

	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return {
			ok: false,
			error: issue?.message ?? 'Invalid renewal filter parameters.'
		};
	}

	const data = parsed.data;
	const bounds = monthBounds(data.month);

	const uiFilters: RenewalUiFilters = {
		month: data.month,
		facilityId: data.facilityId,
		insuranceId: data.insuranceId,
		progress: data.progress,
		status: data.status,
		includeEarlier: data.includeEarlier,
		page: data.page,
		pageSize: data.pageSize
	};

	const printFilters: RenewalPrintFilters = {
		monthStart: bounds.start,
		nextMonthStart: bounds.nextStart,
		facilityId: data.facilityId,
		insuranceId: data.insuranceId,
		progress: data.progress,
		status: data.status,
		includeEarlier: data.includeEarlier
	};

	const sqlFilters: RenewalWorklistFilters = {
		...printFilters,
		page: data.page,
		pageSize: data.pageSize
	};

	return {
		ok: true,
		uiFilters,
		sqlFilters,
		printFilters,
		monthStart: bounds.start,
		nextMonthStart: bounds.nextStart
	};
}

export function hasActiveRenewalFilters(filters: RenewalUiFilters, currentMonth: string): boolean {
	return (
		filters.month !== currentMonth ||
		filters.facilityId !== null ||
		filters.insuranceId !== null ||
		filters.progress !== null ||
		filters.status !== null ||
		!filters.includeEarlier
	);
}

export function buildRenewalsUrl(
	base: RenewalUiFilters,
	overrides: Partial<RenewalUiFilters> & { receive?: number | null } = {},
	currentMonth?: string
): string {
	const merged: RenewalUiFilters = { ...base, ...overrides };
	const params = new URLSearchParams();

	if (!currentMonth || merged.month !== currentMonth) {
		params.set('month', merged.month);
	}
	if (merged.facilityId !== null) params.set('facilityId', String(merged.facilityId));
	if (merged.insuranceId !== null) params.set('insuranceId', String(merged.insuranceId));
	if (merged.progress !== null) params.set('progress', merged.progress);
	if (merged.status !== null) params.set('status', merged.status);
	if (!merged.includeEarlier) params.set('includeEarlier', 'false');
	if (merged.pageSize !== 25) params.set('pageSize', String(merged.pageSize));
	if (merged.page > 1) params.set('page', String(merged.page));
	if (overrides.receive !== undefined && overrides.receive !== null) {
		params.set('receive', String(overrides.receive));
	}

	const qs = params.toString();
	return `/authorizations/renewals${qs ? `?${qs}` : ''}`;
}

export function buildRenewalPrintUrl(filters: RenewalUiFilters): string {
	const params = new URLSearchParams();
	params.set('month', filters.month);
	if (filters.facilityId !== null) params.set('facilityId', String(filters.facilityId));
	if (filters.insuranceId !== null) params.set('insuranceId', String(filters.insuranceId));
	params.set('includeEarlier', filters.includeEarlier ? 'true' : 'false');
	if (filters.status !== null) params.set('status', filters.status);
	if (filters.progress !== null) params.set('progress', filters.progress);
	return `/authorizations/renewals/print?${params.toString()}`;
}

/**
 * Splits worklist rows into earlier outstanding (`renew_on < monthStart`)
 * and selected month (`monthStart <= renew_on < nextMonthStart`).
 * Every eligible row belongs to at most one group.
 */
export function splitRenewalGroups<T extends Pick<AuthorizationRenewalItem, 'renew_on'>>(
	rows: readonly T[],
	monthStart: string,
	nextMonthStart: string
): {
	earlier: T[];
	selectedMonth: T[];
} {
	const earlier: T[] = [];
	const selectedMonth: T[] = [];

	for (const row of rows) {
		if (!row.renew_on) continue;
		if (row.renew_on < monthStart) {
			earlier.push(row);
		} else if (row.renew_on < nextMonthStart) {
			selectedMonth.push(row);
		}
	}

	return { earlier, selectedMonth };
}
