import {
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	normalizeAuthorizationsDefaultView,
	type AuthorizationsDefaultView
} from '$lib/authorization/defaultView';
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
	RenewalStatus,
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

export const BUILT_IN_TRACKER_DEFAULTS: TrackerUiFilters = {
	sort: null,
	dir: 'asc',
	search: '',
	patientId: null,
	facilityId: null,
	insuranceId: null,
	closed: 'all',
	status: null,
	progress: null,
	overdue: false,
	window: '',
	renewFrom: '',
	renewTo: '',
	page: 1,
	pageSize: 25
};

export const TRACKER_QUERY_KEYS: ReadonlySet<string> = new Set([
	'sort',
	'dir',
	'search',
	'patientId',
	'facilityId',
	'insuranceId',
	'closed',
	'status',
	'progress',
	'overdue',
	'window',
	'renewFrom',
	'renewTo',
	'renewBefore',
	'page',
	'pageSize'
]);

export function hasRecognizedTrackerQuery(searchParams: URLSearchParams): boolean {
	for (const key of searchParams.keys()) {
		if (TRACKER_QUERY_KEYS.has(key)) return true;
	}
	return false;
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

function resolveLandingView(
	rawView: AuthorizationsDefaultView,
	today: string
): { uiFilters: TrackerUiFilters; sqlFilters: AuthorizationSearchFilters } {
	const view = normalizeAuthorizationsDefaultView(rawView);

	let effectiveWindow: RenewalWindow | '' = '';
	let overdue = false;
	let sqlRenewFrom: string | null = null;
	let sqlRenewBefore: string | null = null;
	let uiRenewFrom = '';
	let uiRenewTo = '';

	if (view.renewalWindow.kind === 'overdue') {
		effectiveWindow = 'overdue';
		overdue = true;
		sqlRenewBefore = today;
	} else if (view.renewalWindow.kind === 'this_month') {
		effectiveWindow = 'this_month';
		const bounds = monthBounds(yearMonthFromIsoDate(today));
		sqlRenewFrom = bounds.start;
		sqlRenewBefore = bounds.nextStart;
	} else if (view.renewalWindow.kind === 'next_30_days') {
		effectiveWindow = 'next_30_days';
		sqlRenewFrom = today;
		sqlRenewBefore = addCalendarDays(today, 31);
	} else if (view.renewalWindow.kind === 'custom') {
		effectiveWindow = 'custom';
		sqlRenewFrom = view.renewalWindow.from;
		uiRenewFrom = view.renewalWindow.from ?? '';
		if (view.renewalWindow.through) {
			sqlRenewBefore = addCalendarDays(view.renewalWindow.through, 1);
			uiRenewTo = view.renewalWindow.through;
		}
	}

	const sort = view.sort?.key ?? null;
	const dir: AuthorizationSortDirection = view.sort?.dir ?? 'asc';
	const closed: ClosedFilter = overdue ? 'open' : view.closed;

	const sqlFilters: AuthorizationSearchFilters = {
		sort,
		dir,
		search: null,
		patientId: null,
		facilityId: view.facilityId,
		insuranceId: view.insuranceId,
		closed,
		status: view.status,
		progress: view.progress,
		renewFrom: sqlRenewFrom,
		renewBefore: sqlRenewBefore,
		page: 1,
		pageSize: view.pageSize
	};

	const uiFilters: TrackerUiFilters = {
		sort,
		dir,
		search: '',
		patientId: null,
		facilityId: view.facilityId,
		insuranceId: view.insuranceId,
		closed,
		status: view.status,
		progress: view.progress,
		overdue,
		window: effectiveWindow,
		renewFrom: uiRenewFrom,
		renewTo: uiRenewTo,
		page: 1,
		pageSize: view.pageSize
	};

	return { uiFilters, sqlFilters };
}

/**
 * Parses and validates GET query parameters for `/authorizations`.
 * Applies an optional validated landing view only when zero recognized tracker
 * keys are present in `searchParams`.
 */
export function parseTrackerQuery(
	searchParams: URLSearchParams,
	today: string,
	landingView?: AuthorizationsDefaultView | null
): ParseTrackerQueryResult {
	if (!hasRecognizedTrackerQuery(searchParams)) {
		return {
			ok: true,
			...resolveLandingView(landingView ?? BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW, today)
		};
	}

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
	const hasOverdue = filters.overdue || filters.window === 'overdue';
	const hasRenewalWindow =
		hasOverdue || filters.window !== '' || filters.renewFrom !== '' || filters.renewTo !== '';
	return [
		filters.facilityId !== null,
		filters.insuranceId !== null,
		filters.closed !== 'all' && !(hasOverdue && filters.closed === 'open'),
		filters.status !== null,
		filters.progress !== null,
		hasRenewalWindow
	].filter(Boolean).length;
}

export function buildTrackerUrl(
	base: TrackerUiFilters,
	overrides: Partial<TrackerUiFilters> = {}
): string {
	const merged: TrackerUiFilters = { ...base, ...overrides };
	const isOverdue = merged.window === 'overdue' || merged.overdue;
	const effectiveClosed: ClosedFilter = isOverdue ? 'open' : merged.closed;
	const params = new URLSearchParams();

	const trimmedSearch = merged.search.trim();
	if (trimmedSearch) params.set('search', trimmedSearch);
	if (merged.patientId !== null) params.set('patientId', String(merged.patientId));
	if (merged.facilityId !== null) params.set('facilityId', String(merged.facilityId));
	if (merged.insuranceId !== null) params.set('insuranceId', String(merged.insuranceId));
	if (effectiveClosed !== 'all' && !isOverdue) params.set('closed', effectiveClosed);
	if (merged.status !== null) params.set('status', merged.status);
	if (merged.progress !== null) params.set('progress', merged.progress);

	if (isOverdue) {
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

	if ([...params.keys()].length === 0) {
		params.set('closed', 'all');
	}

	return `/authorizations?${params.toString()}`;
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
	renewalStatus: RenewalStatus | null;
	includeEarlier: boolean;
	page: number;
	noDatePage: number;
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
	if (searchParams.getAll('status').some((status) => status !== '')) {
		return { ok: false, error: 'Use renewalStatus to filter renewals.' };
	}

	const progress = searchParams.get('progress');
	const canonicalStatuses = searchParams.getAll('renewalStatus');
	if (progress !== null && canonicalStatuses.length > 0) {
		return { ok: false, error: 'Use only one renewal status filter.' };
	}
	if (
		searchParams.getAll('progress').length > 1 ||
		canonicalStatuses.length > 1 ||
		(progress !== null && !['not_requested', 'requested', 'received'].includes(progress))
	) {
		return { ok: false, error: 'Invalid renewal status filter.' };
	}
	const renewalStatus = progress === 'received' ? 'renewed' : (progress ?? canonicalStatuses[0]);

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
		renewalStatus,
		includeEarlier: includeEarlierInput,
		page: searchParams.get('page') ?? undefined,
		noDatePage: searchParams.get('noDatePage') ?? undefined,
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
		renewalStatus: data.renewalStatus,
		includeEarlier: data.includeEarlier,
		page: data.page,
		noDatePage: data.noDatePage,
		pageSize: data.pageSize
	};

	const printFilters: RenewalPrintFilters = {
		monthStart: bounds.start,
		nextMonthStart: bounds.nextStart,
		facilityId: data.facilityId,
		insuranceId: data.insuranceId,
		renewalStatus: data.renewalStatus,
		includeEarlier: data.includeEarlier
	};

	const sqlFilters: RenewalWorklistFilters = {
		...printFilters,
		page: data.page,
		noDatePage: data.noDatePage,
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

export function hasRenewalMembershipFilters(filters: RenewalUiFilters): boolean {
	return (
		filters.facilityId !== null || filters.insuranceId !== null || filters.renewalStatus !== null
	);
}

export function hasActiveRenewalFilters(filters: RenewalUiFilters, currentMonth: string): boolean {
	return (
		filters.month !== currentMonth ||
		hasRenewalMembershipFilters(filters) ||
		!filters.includeEarlier
	);
}

function buildRenewalUrl(
	path: string,
	base: RenewalUiFilters,
	overrides: Partial<RenewalUiFilters> & { receive?: number | null } = {},
	currentMonth?: string
): string {
	const merged: RenewalUiFilters = { ...base, ...overrides };
	const resetBoth =
		merged.facilityId !== base.facilityId ||
		merged.insuranceId !== base.insuranceId ||
		merged.renewalStatus !== base.renewalStatus ||
		merged.pageSize !== base.pageSize;
	const resetDated =
		resetBoth || merged.month !== base.month || merged.includeEarlier !== base.includeEarlier;
	const page = overrides.page ?? (resetDated ? 1 : base.page);
	const noDatePage = overrides.noDatePage ?? (resetBoth ? 1 : base.noDatePage);

	const params = new URLSearchParams();

	if (!currentMonth || merged.month !== currentMonth) {
		params.set('month', merged.month);
	}
	if (merged.facilityId !== null) params.set('facilityId', String(merged.facilityId));
	if (merged.insuranceId !== null) params.set('insuranceId', String(merged.insuranceId));
	if (merged.renewalStatus !== null) params.set('renewalStatus', merged.renewalStatus);
	if (!merged.includeEarlier) params.set('includeEarlier', 'false');
	if (merged.pageSize !== 25) params.set('pageSize', String(merged.pageSize));
	if (page > 1) params.set('page', String(page));
	if (noDatePage > 1) params.set('noDatePage', String(noDatePage));
	if (overrides.receive !== undefined && overrides.receive !== null) {
		params.set('receive', String(overrides.receive));
	}

	const qs = params.toString();
	return `${path}${qs ? `?${qs}` : ''}`;
}

export function buildRenewalsUrl(
	base: RenewalUiFilters,
	overrides: Partial<RenewalUiFilters> & { receive?: number | null } = {},
	currentMonth?: string
): string {
	return buildRenewalUrl('/authorizations/renewals', base, overrides, currentMonth);
}

export function buildRenewalPrintUrl(filters: RenewalUiFilters): string {
	return buildRenewalUrl('/authorizations/renewals/print', filters);
}

export function splitRenewalGroups<T extends Pick<AuthorizationRenewalItem, 'renew_on'>>(
	rows: readonly T[],
	monthStart: string,
	nextMonthStart: string
): {
	earlier: T[];
	selectedMonth: T[];
	noRenewalDate: T[];
} {
	const earlier: T[] = [];
	const selectedMonth: T[] = [];
	const noRenewalDate: T[] = [];

	for (const row of rows) {
		if (row.renew_on === null) {
			noRenewalDate.push(row);
		} else if (row.renew_on < monthStart) {
			earlier.push(row);
		} else if (row.renew_on < nextMonthStart) {
			selectedMonth.push(row);
		}
	}

	return { earlier, selectedMonth, noRenewalDate };
}
