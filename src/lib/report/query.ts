import { isValidIsoDate } from '$lib/authorization/dates';
import {
	BUILT_IN_REPORT_DEFAULT_VIEW,
	canonicalizeReportColumns,
	deriveReportColumnPreset,
	normalizeBilledAmount,
	normalizeReportDefaultView,
	parseBilledAmountString,
	resolveEffectiveReportSortKey,
	resolveReportDatePreset,
	resolveReportDateRange,
	type ReportDefaultView
} from '$lib/report/defaultView';
import {
	REPORT_COLUMN_KEYS,
	REPORT_COLUMN_PRESETS,
	REPORT_FOLLOW_UP_URGENCIES,
	REPORT_PRESETS,
	type ReportColKey,
	type ReportColumnPreset,
	type ReportDateMode,
	type ReportFollowUpUrgency,
	type ReportSortDirection,
	type ReportStatusFilter
} from '$lib/report/types';

export const REPORT_QUERY_KEYS: ReadonlySet<string> = new Set([
	'startDate',
	'endDate',
	'all',
	'includeClosed',
	'dateMode',
	'sortKey',
	'sortDir',
	'preset',
	'cols',
	'pf',
	'nf',
	'ins',
	'lbl',
	'sf',
	'fuu',
	'fus',
	'fue',
	'sds',
	'sde',
	'bmin',
	'bmax',
	'lns',
	'lne',
	'st'
]);

export interface AppliedReportScopeQuery {
	all: string | null;
	startDate: string | null;
	endDate: string | null;
	includeClosed: string | null;
	dateMode: string | null;
}

export interface ReportClientQueryState {
	sortKey: ReportColKey;
	sortDir: ReportSortDirection;
	visibleCols: readonly ReportColKey[];
	patientFilter: string;
	noteFilter: string;
	insuranceIds: readonly number[];
	labelIds: readonly number[];
	showFilters: boolean;
	followUpUrgency: ReportFollowUpUrgency;
	followUpStart: string;
	followUpEnd: string;
	serviceDateStart: string;
	serviceDateEnd: string;
	billedMin: number | null;
	billedMax: number | null;
	noteStart: string;
	noteEnd: string;
	statusFilter: ReportStatusFilter;
}

export interface ParsedReportQuery extends ReportClientQueryState {
	showAll: boolean;
	startDate: string;
	endDate: string;
	includeClosed: boolean;
	dateMode: ReportDateMode;
	activePreset: ReportColumnPreset | null;
	appliedScopeQuery: AppliedReportScopeQuery;
}

export interface CompleteReportQueryState extends ReportClientQueryState {
	showAll: boolean;
	startDate: string;
	endDate: string;
	includeClosed: boolean;
	dateMode: ReportDateMode;
}

export function hasRecognizedReportQuery(searchParams: URLSearchParams): boolean {
	for (const key of searchParams.keys()) {
		if (REPORT_QUERY_KEYS.has(key)) return true;
	}
	return false;
}

export function extractAppliedReportScopeQuery(
	searchParams: URLSearchParams
): AppliedReportScopeQuery {
	return {
		all: searchParams.get('all'),
		startDate: searchParams.get('startDate'),
		endDate: searchParams.get('endDate'),
		includeClosed: searchParams.get('includeClosed'),
		dateMode: searchParams.get('dateMode')
	};
}

function parsePositiveIdCsv(raw: string | null): number[] {
	if (!raw) return [];
	const ids = new Set<number>();
	for (const token of raw.split(',')) {
		const trimmed = token.trim();
		if (!/^\d+$/.test(trimmed)) continue;
		const num = Number(trimmed);
		if (Number.isSafeInteger(num) && num > 0) {
			ids.add(num);
		}
	}
	return Array.from(ids).sort((a, b) => a - b);
}

function parseOptionalDateRange(
	rawFrom: string | null,
	rawThrough: string | null
): { from: string; through: string } {
	const fromTrim = rawFrom?.trim() ?? '';
	const throughTrim = rawThrough?.trim() ?? '';
	const from = isValidIsoDate(fromTrim) ? fromTrim : '';
	const through = isValidIsoDate(throughTrim) ? throughTrim : '';
	if (from && through && from > through) {
		return { from: '', through: '' };
	}
	return { from, through };
}

function parseOptionalBilledRange(
	rawMin: string | null,
	rawMax: string | null
): { min: number | null; max: number | null } {
	const min = rawMin !== null ? parseBilledAmountString(rawMin) : null;
	const max = rawMax !== null ? parseBilledAmountString(rawMax) : null;
	if (min !== null && max !== null && min > max) {
		return { min: null, max: null };
	}
	return { min, max };
}

function parseColsParam(raw: string | null): ReportColKey[] | null {
	if (raw === null) return null;
	const trimmed = raw.trim();
	if (trimmed === '') return null;
	const tokens = trimmed.split(',').map((part) => part.trim());
	if (
		tokens.some(
			(token) => token === '' || !(REPORT_COLUMN_KEYS as readonly string[]).includes(token)
		)
	) {
		return null;
	}
	const canonical = canonicalizeReportColumns(tokens as ReportColKey[]);
	return canonical.length > 0 ? canonical : null;
}

function parsePresetParam(raw: string | null): ReportColumnPreset | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if ((REPORT_COLUMN_PRESETS as readonly string[]).includes(trimmed)) {
		return trimmed as ReportColumnPreset;
	}
	return null;
}

/**
 * Forgiving parser for explicit `/report` requests (at least one recognized key).
 * Omitted, malformed, or out-of-order range fields fall back to built-in values
 * computed from the clinic calendar date `today`.
 */
export function parseExplicitReportQuery(
	searchParams: URLSearchParams,
	today: string
): ParsedReportQuery {
	const builtInDates = resolveReportDatePreset('last_30', today);

	const showAll = searchParams.get('all') === '1';
	let startDate = '';
	let endDate = '';
	if (!showAll) {
		const rawStart = searchParams.get('startDate')?.trim() ?? '';
		const rawEnd = searchParams.get('endDate')?.trim() ?? '';
		const candidateStart = isValidIsoDate(rawStart) ? rawStart : builtInDates.from;
		const candidateEnd = isValidIsoDate(rawEnd) ? rawEnd : builtInDates.through;
		if (candidateStart > candidateEnd) {
			startDate = builtInDates.from;
			endDate = builtInDates.through;
		} else {
			startDate = candidateStart;
			endDate = candidateEnd;
		}
	}

	const includeClosed = searchParams.get('includeClosed') === 'true';
	const dateMode: ReportDateMode =
		searchParams.get('dateMode') === 'service' ? 'service' : 'lastNote';

	const rawSortKey = searchParams.get('sortKey')?.trim() ?? '';
	const sortKey: ReportColKey = (REPORT_COLUMN_KEYS as readonly string[]).includes(rawSortKey)
		? (rawSortKey as ReportColKey)
		: resolveEffectiveReportSortKey(BUILT_IN_REPORT_DEFAULT_VIEW.sort.key, dateMode);

	const rawSortDir = searchParams.get('sortDir')?.trim() ?? '';
	const sortDir: ReportSortDirection =
		rawSortDir === 'asc'
			? 'asc'
			: rawSortDir === 'desc'
				? 'desc'
				: BUILT_IN_REPORT_DEFAULT_VIEW.sort.dir;

	const parsedCols = parseColsParam(searchParams.get('cols'));
	const parsedPreset = parsePresetParam(searchParams.get('preset'));

	let visibleCols: ReportColKey[];
	let activePreset: ReportColumnPreset | null;
	if (parsedCols !== null) {
		visibleCols = parsedCols;
		activePreset = deriveReportColumnPreset(parsedCols);
	} else if (parsedPreset !== null) {
		visibleCols = [...REPORT_PRESETS[parsedPreset].cols];
		activePreset = parsedPreset;
	} else {
		visibleCols = [...BUILT_IN_REPORT_DEFAULT_VIEW.columns.visible];
		activePreset = BUILT_IN_REPORT_DEFAULT_VIEW.columns.preset;
	}

	const rawStatus = searchParams.get('st')?.trim() ?? '';
	const statusFilter: ReportStatusFilter =
		rawStatus === 'open' ? 'open' : rawStatus === 'closed' ? 'closed' : 'all';

	const rawUrgency = searchParams.get('fuu')?.trim() ?? '';
	const followUpUrgency: ReportFollowUpUrgency = (
		REPORT_FOLLOW_UP_URGENCIES as readonly string[]
	).includes(rawUrgency)
		? (rawUrgency as ReportFollowUpUrgency)
		: 'all';

	const followUpDates = parseOptionalDateRange(searchParams.get('fus'), searchParams.get('fue'));
	const serviceDates = parseOptionalDateRange(searchParams.get('sds'), searchParams.get('sde'));
	const noteDates = parseOptionalDateRange(searchParams.get('lns'), searchParams.get('lne'));
	const billed = parseOptionalBilledRange(searchParams.get('bmin'), searchParams.get('bmax'));

	return {
		showAll,
		startDate,
		endDate,
		includeClosed,
		dateMode,
		sortKey,
		sortDir,
		visibleCols,
		activePreset,
		patientFilter: searchParams.get('pf') ?? '',
		noteFilter: searchParams.get('nf') ?? '',
		insuranceIds: parsePositiveIdCsv(searchParams.get('ins')),
		labelIds: parsePositiveIdCsv(searchParams.get('lbl')),
		showFilters: searchParams.get('sf') === '1',
		followUpUrgency,
		followUpStart: followUpDates.from,
		followUpEnd: followUpDates.through,
		serviceDateStart: serviceDates.from,
		serviceDateEnd: serviceDates.through,
		billedMin: billed.min,
		billedMax: billed.max,
		noteStart: noteDates.from,
		noteEnd: noteDates.through,
		statusFilter,
		appliedScopeQuery: extractAppliedReportScopeQuery(searchParams)
	};
}

function formatBilledQueryParam(value: number | null): string | null {
	if (value === null || Number.isNaN(value)) return null;
	const normalized = normalizeBilledAmount(value);
	if (normalized === null) return null;
	return String(normalized);
}

function writeColumnsToParams(sp: URLSearchParams, visibleCols: readonly ReportColKey[]) {
	const canonical = canonicalizeReportColumns(visibleCols);
	const effective =
		canonical.length > 0 ? canonical : [...BUILT_IN_REPORT_DEFAULT_VIEW.columns.visible];
	const preset = deriveReportColumnPreset(effective);
	if (preset !== null) {
		sp.set('preset', preset);
		sp.delete('cols');
	} else {
		sp.delete('preset');
		sp.set('cols', effective.join(','));
	}
}

function writeClientStateToParams(sp: URLSearchParams, state: ReportClientQueryState) {
	sp.set('sortKey', state.sortKey);
	sp.set('sortDir', state.sortDir);
	writeColumnsToParams(sp, state.visibleCols);

	const pf = state.patientFilter.trim();
	if (pf) sp.set('pf', pf);
	else sp.delete('pf');

	const nf = state.noteFilter.trim();
	if (nf) sp.set('nf', nf);
	else sp.delete('nf');

	const ins = Array.from(new Set(state.insuranceIds))
		.filter((n) => Number.isSafeInteger(n) && n > 0)
		.sort((a, b) => a - b);
	if (ins.length > 0) sp.set('ins', ins.join(','));
	else sp.delete('ins');

	const lbl = Array.from(new Set(state.labelIds))
		.filter((n) => Number.isSafeInteger(n) && n > 0)
		.sort((a, b) => a - b);
	if (lbl.length > 0) sp.set('lbl', lbl.join(','));
	else sp.delete('lbl');

	if (state.showFilters) sp.set('sf', '1');
	else sp.delete('sf');

	if (state.followUpUrgency !== 'all') sp.set('fuu', state.followUpUrgency);
	else sp.delete('fuu');

	if (state.followUpStart) sp.set('fus', state.followUpStart);
	else sp.delete('fus');

	if (state.followUpEnd) sp.set('fue', state.followUpEnd);
	else sp.delete('fue');

	if (state.serviceDateStart) sp.set('sds', state.serviceDateStart);
	else sp.delete('sds');

	if (state.serviceDateEnd) sp.set('sde', state.serviceDateEnd);
	else sp.delete('sde');

	const bmin = formatBilledQueryParam(state.billedMin);
	if (bmin !== null) sp.set('bmin', bmin);
	else sp.delete('bmin');

	const bmax = formatBilledQueryParam(state.billedMax);
	if (bmax !== null) sp.set('bmax', bmax);
	else sp.delete('bmax');

	if (state.noteStart) sp.set('lns', state.noteStart);
	else sp.delete('lns');

	if (state.noteEnd) sp.set('lne', state.noteEnd);
	else sp.delete('lne');

	if (state.statusFilter !== 'all') sp.set('st', state.statusFilter);
	else sp.delete('st');
}

/**
 * Projects a validated Report default view onto a complete explicit `/report?...` URL
 * for bare landing redirects. Always emits scope (`all=1` or both dates, `includeClosed`,
 * `dateMode`), effective sort (`sortKey`, `sortDir`), and columns (`preset` or `cols`).
 * Never emits URL-only transient keys (`pf`, `nf`, `sf`).
 */
export function projectReportDefaultViewToUrl(view: ReportDefaultView, today: string): string {
	const normalized = normalizeReportDefaultView(view);
	const resolvedDates = resolveReportDateRange(normalized.dateRange, today);
	const sp = new URLSearchParams();

	if (resolvedDates.all) {
		sp.set('all', '1');
	} else {
		sp.set('startDate', resolvedDates.startDate);
		sp.set('endDate', resolvedDates.endDate);
	}
	sp.set('includeClosed', String(normalized.includeClosed));
	sp.set('dateMode', normalized.dateMode);
	sp.set('sortKey', resolveEffectiveReportSortKey(normalized.sort.key, normalized.dateMode));
	sp.set('sortDir', normalized.sort.dir);
	writeColumnsToParams(sp, normalized.columns.visible);

	if (normalized.status !== 'all') sp.set('st', normalized.status);
	if (normalized.insuranceIds.length > 0) sp.set('ins', normalized.insuranceIds.join(','));
	if (normalized.labelIds.length > 0) sp.set('lbl', normalized.labelIds.join(','));
	if (normalized.followUpUrgency !== 'all') sp.set('fuu', normalized.followUpUrgency);
	if (normalized.followUpDateRange.from) sp.set('fus', normalized.followUpDateRange.from);
	if (normalized.followUpDateRange.through) sp.set('fue', normalized.followUpDateRange.through);
	if (normalized.serviceDateRange.from) sp.set('sds', normalized.serviceDateRange.from);
	if (normalized.serviceDateRange.through) sp.set('sde', normalized.serviceDateRange.through);

	const bmin = formatBilledQueryParam(normalized.billed.min);
	if (bmin !== null) sp.set('bmin', bmin);
	const bmax = formatBilledQueryParam(normalized.billed.max);
	if (bmax !== null) sp.set('bmax', bmax);

	if (normalized.noteDateRange.from) sp.set('lns', normalized.noteDateRange.from);
	if (normalized.noteDateRange.through) sp.set('lne', normalized.noteDateRange.through);

	return `/report?${sp.toString()}`;
}

/**
 * Updates a Report URL for shallow client edits (`replaceState`), preserving
 * the applied server scope params (including leaving omitted scope keys omitted
 * on incoming partial explicit URLs) and always emitting explicit client view keys.
 */
export function buildReportShallowEditUrl(
	currentUrl: URL,
	appliedScope: AppliedReportScopeQuery,
	clientState: ReportClientQueryState
): URL {
	const next = new URL(currentUrl);
	const sp = next.searchParams;

	for (const key of ['all', 'startDate', 'endDate', 'includeClosed', 'dateMode'] as const) {
		const value = appliedScope[key];
		if (value !== null) {
			sp.set(key, value);
		} else {
			sp.delete(key);
		}
	}

	writeClientStateToParams(sp, clientState);
	return next;
}

/**
 * Builds a complete explicit `/report?...` URL for Generate Report (`goto`),
 * combining submitted Generate drafts with current client view and filter state.
 */
export function buildCompleteReportUrl(
	base: URL | string,
	state: CompleteReportQueryState,
	today: string
): URL {
	const url = new URL('/report', base);
	const sp = url.searchParams;

	if (state.showAll) {
		sp.set('all', '1');
	} else {
		const fallback = resolveReportDatePreset('last_30', today);
		const start = state.startDate.trim() || fallback.from;
		const end = state.endDate.trim() || fallback.through;
		sp.set('startDate', start);
		sp.set('endDate', end);
	}

	sp.set('includeClosed', String(state.includeClosed));
	sp.set('dateMode', state.dateMode);
	writeClientStateToParams(sp, state);
	return url;
}
