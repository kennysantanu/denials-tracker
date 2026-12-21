import { z } from 'zod';
import { addCalendarDays, isValidIsoDate } from '$lib/authorization/dates';
import {
	REPORT_COLUMN_KEYS,
	REPORT_COLUMN_PRESETS,
	REPORT_DATE_MODES,
	REPORT_FOLLOW_UP_URGENCIES,
	REPORT_PRESETS,
	REPORT_SORT_DIRECTIONS,
	REPORT_STATUS_FILTERS,
	type ReportColKey,
	type ReportColumnPreset,
	type ReportDateMode,
	type ReportDatePresetKey,
	type ReportFollowUpUrgency,
	type ReportSortDirection,
	type ReportStatusFilter
} from '$lib/report/types';

export const REPORT_DEFAULT_VIEW_PREFERENCE_NAME = 'report_default_view';
export const REPORT_DEFAULT_VIEW_VERSION = 1 as const;

export type ReportDateRange =
	| { kind: 'all' }
	| { kind: 'today' }
	| { kind: 'last_30' }
	| { kind: 'last_90' }
	| { kind: 'this_year' }
	| { kind: 'last_year' }
	| { kind: 'custom'; from: string; through: string };

export interface ReportOpenDateRange {
	from: string | null;
	through: string | null;
}

export interface ReportBilledRange {
	min: number | null;
	max: number | null;
}

export interface ReportSort {
	key: ReportColKey | null;
	dir: ReportSortDirection;
}

export interface ReportColumnsConfig {
	preset: ReportColumnPreset | null;
	visible: ReportColKey[];
}

export interface ReportDefaultView {
	version: typeof REPORT_DEFAULT_VIEW_VERSION;
	dateMode: ReportDateMode;
	dateRange: ReportDateRange;
	includeClosed: boolean;
	status: ReportStatusFilter;
	insuranceIds: number[];
	labelIds: number[];
	followUpUrgency: ReportFollowUpUrgency;
	followUpDateRange: ReportOpenDateRange;
	serviceDateRange: ReportOpenDateRange;
	billed: ReportBilledRange;
	noteDateRange: ReportOpenDateRange;
	sort: ReportSort;
	columns: ReportColumnsConfig;
}

export const BUILT_IN_REPORT_DEFAULT_VIEW: ReportDefaultView = {
	version: REPORT_DEFAULT_VIEW_VERSION,
	dateMode: 'lastNote',
	dateRange: { kind: 'last_30' },
	includeClosed: false,
	status: 'all',
	insuranceIds: [],
	labelIds: [],
	followUpUrgency: 'all',
	followUpDateRange: { from: null, through: null },
	serviceDateRange: { from: null, through: null },
	billed: { min: null, max: null },
	noteDateRange: { from: null, through: null },
	sort: { key: null, dir: 'desc' },
	columns: {
		preset: 'all',
		visible: [
			'patient',
			'service_date',
			'follow_up_date',
			'billed',
			'insurances',
			'labels',
			'last_note'
		]
	}
};

export const REPORT_DEFAULT_VIEW_EXAMPLE_JSON = JSON.stringify(
	BUILT_IN_REPORT_DEFAULT_VIEW,
	null,
	2
);

export function canonicalizeReportColumns(cols: readonly ReportColKey[]): ReportColKey[] {
	const selected = new Set<ReportColKey>(cols);
	return REPORT_COLUMN_KEYS.filter((key) => selected.has(key));
}

export function deriveReportColumnPreset(cols: readonly ReportColKey[]): ReportColumnPreset | null {
	const canonical = canonicalizeReportColumns(cols);
	for (const preset of REPORT_COLUMN_PRESETS) {
		const presetCols = REPORT_PRESETS[preset].cols;
		if (
			presetCols.length === canonical.length &&
			presetCols.every((key, index) => canonical[index] === key)
		) {
			return preset;
		}
	}
	return null;
}

export function resolveReportDatePreset(
	preset: ReportDatePresetKey,
	today: string
): { from: string; through: string } {
	if (!isValidIsoDate(today)) {
		throw new RangeError(`Invalid clinic calendar date: "${today}"`);
	}

	switch (preset) {
		case 'today':
			return { from: today, through: today };
		case 'last_30':
			return { from: addCalendarDays(today, -29), through: today };
		case 'last_90':
			return { from: addCalendarDays(today, -89), through: today };
		case 'this_year': {
			const year = today.slice(0, 4);
			return { from: `${year}-01-01`, through: `${year}-12-31` };
		}
		case 'last_year': {
			const prevYear = String(Number(today.slice(0, 4)) - 1).padStart(4, '0');
			return { from: `${prevYear}-01-01`, through: `${prevYear}-12-31` };
		}
	}
}

export function resolveReportDateRange(
	range: ReportDateRange,
	today: string
): { all: boolean; startDate: string; endDate: string } {
	if (range.kind === 'all') {
		return { all: true, startDate: '', endDate: '' };
	}
	if (range.kind === 'custom') {
		return { all: false, startDate: range.from, endDate: range.through };
	}
	const { from, through } = resolveReportDatePreset(range.kind, today);
	return { all: false, startDate: from, endDate: through };
}

export function resolveEffectiveReportSortKey(
	sortKey: ReportColKey | null,
	dateMode: ReportDateMode
): ReportColKey {
	return sortKey ?? (dateMode === 'lastNote' ? 'last_note' : 'service_date');
}

export function normalizeBilledAmount(value: number): number | null {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
		return null;
	}
	const scaled = value * 100;
	if (!Number.isFinite(scaled) || scaled > Number.MAX_SAFE_INTEGER) {
		return null;
	}
	const cents = Math.round(scaled);
	if (!Number.isSafeInteger(cents) || cents < 0) {
		return null;
	}
	const dollars = Math.floor(cents / 100);
	const rem = cents % 100;
	const canonical = Number(`${dollars}.${String(rem).padStart(2, '0')}`);
	if (canonical !== value || Math.round(canonical * 100) !== cents) {
		return null;
	}
	return canonical === 0 ? 0 : canonical;
}

const BILLED_DECIMAL_RE = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;

export function parseBilledAmountString(raw: string): number | null {
	const trimmed = raw.trim();
	if (!BILLED_DECIMAL_RE.test(trimmed)) return null;
	return normalizeBilledAmount(Number(trimmed));
}

const strictPositiveSafeInt = (label: string) =>
	z
		.number({ message: `${label} must be a positive whole number.` })
		.int(`${label} must be a positive whole number.`)
		.positive(`${label} must be greater than zero.`)
		.refine((n) => Number.isSafeInteger(n), `${label} is out of safe range.`);

const strictIsoDate = (label: string) =>
	z
		.string({ message: `${label} must be a valid YYYY-MM-DD calendar date.` })
		.refine((v) => isValidIsoDate(v), `${label} must be a valid YYYY-MM-DD calendar date.`);

const reportDateRangeSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('all') }).strict(),
	z.object({ kind: z.literal('today') }).strict(),
	z.object({ kind: z.literal('last_30') }).strict(),
	z.object({ kind: z.literal('last_90') }).strict(),
	z.object({ kind: z.literal('this_year') }).strict(),
	z.object({ kind: z.literal('last_year') }).strict(),
	z
		.object({
			kind: z.literal('custom'),
			from: strictIsoDate('Start date'),
			through: strictIsoDate('End date')
		})
		.strict()
		.superRefine((data, ctx) => {
			if (data.from > data.through) {
				ctx.addIssue({
					code: 'custom',
					path: ['through'],
					message: 'End date must be on or after start date.'
				});
			}
		})
]);

function openDateRangeSchema(label: string) {
	return z
		.object({
			from: strictIsoDate(`${label} from`).nullable(),
			through: strictIsoDate(`${label} through`).nullable()
		})
		.strict()
		.superRefine((data, ctx) => {
			if (data.from !== null && data.through !== null && data.from > data.through) {
				ctx.addIssue({
					code: 'custom',
					path: ['through'],
					message: `${label} through date must be on or after from date.`
				});
			}
		});
}

const strictBilledAmount = (label: string) =>
	z
		.number({ message: `${label} must be a nonnegative dollar amount with up to two decimals.` })
		.refine(
			(value) => normalizeBilledAmount(value) !== null,
			`${label} must be a nonnegative dollar amount with up to two decimals.`
		);

const reportBilledRangeSchema = z
	.object({
		min: strictBilledAmount('Billed min').nullable(),
		max: strictBilledAmount('Billed max').nullable()
	})
	.strict()
	.superRefine((data, ctx) => {
		if (data.min !== null && data.max !== null && data.min > data.max) {
			ctx.addIssue({
				code: 'custom',
				path: ['max'],
				message: 'Billed max must be greater than or equal to billed min.'
			});
		}
	});

const reportSortSchema = z
	.object({
		key: z.enum(REPORT_COLUMN_KEYS, { message: 'Invalid sort column.' }).nullable(),
		dir: z.enum(REPORT_SORT_DIRECTIONS, { message: 'Invalid sort direction.' })
	})
	.strict();

const reportColumnsSchema = z
	.object({
		preset: z.enum(REPORT_COLUMN_PRESETS, { message: 'Invalid column preset.' }).nullable(),
		visible: z
			.array(z.enum(REPORT_COLUMN_KEYS, { message: 'Invalid column key.' }), {
				message: 'Visible columns must be an array.'
			})
			.min(1, 'At least one column must be visible.')
	})
	.strict()
	.superRefine((data, ctx) => {
		if (new Set(data.visible).size !== data.visible.length) {
			ctx.addIssue({
				code: 'custom',
				path: ['visible'],
				message: 'Visible columns must not contain duplicates.'
			});
			return;
		}

		const derived = deriveReportColumnPreset(data.visible);
		if (data.preset !== derived) {
			ctx.addIssue({
				code: 'custom',
				path: ['preset'],
				message: 'Column preset does not match the selected columns.'
			});
		}
	});

export const reportDefaultViewSchema = z
	.object({
		version: z.literal(REPORT_DEFAULT_VIEW_VERSION, {
			message: 'Unsupported report default view version.'
		}),
		dateMode: z.enum(REPORT_DATE_MODES, { message: 'Invalid date mode.' }),
		dateRange: reportDateRangeSchema,
		includeClosed: z.boolean({ message: 'Include closed must be true or false.' }),
		status: z.enum(REPORT_STATUS_FILTERS, { message: 'Invalid status filter.' }),
		insuranceIds: z.array(strictPositiveSafeInt('Insurance ID'), {
			message: 'Insurance IDs must be an array of positive whole numbers.'
		}),
		labelIds: z.array(strictPositiveSafeInt('Label ID'), {
			message: 'Label IDs must be an array of positive whole numbers.'
		}),
		followUpUrgency: z.enum(REPORT_FOLLOW_UP_URGENCIES, {
			message: 'Invalid follow-up urgency filter.'
		}),
		followUpDateRange: openDateRangeSchema('Follow-up date'),
		serviceDateRange: openDateRangeSchema('Service date'),
		billed: reportBilledRangeSchema,
		noteDateRange: openDateRangeSchema('Note date'),
		sort: reportSortSchema,
		columns: reportColumnsSchema
	})
	.strict()
	.superRefine((data, ctx) => {
		if (data.status === 'closed' && !data.includeClosed) {
			ctx.addIssue({
				code: 'custom',
				path: ['status'],
				message: 'Status "Closed" requires "Include closed" to be enabled.'
			});
		}
	})
	.transform((data): ReportDefaultView => normalizeReportDefaultView(data));

function dedupeAndSortIds(ids: readonly number[]): number[] {
	return Array.from(new Set(ids)).sort((a, b) => a - b);
}

export function normalizeReportDefaultView(view: ReportDefaultView): ReportDefaultView {
	const visible = canonicalizeReportColumns(view.columns.visible);
	const preset = deriveReportColumnPreset(visible);
	const dateRange: ReportDateRange =
		view.dateRange.kind === 'custom'
			? { kind: 'custom', from: view.dateRange.from, through: view.dateRange.through }
			: { kind: view.dateRange.kind };

	return {
		version: REPORT_DEFAULT_VIEW_VERSION,
		dateMode: view.dateMode,
		dateRange,
		includeClosed: view.includeClosed,
		status: view.status,
		insuranceIds: dedupeAndSortIds(view.insuranceIds),
		labelIds: dedupeAndSortIds(view.labelIds),
		followUpUrgency: view.followUpUrgency,
		followUpDateRange: {
			from: view.followUpDateRange.from,
			through: view.followUpDateRange.through
		},
		serviceDateRange: {
			from: view.serviceDateRange.from,
			through: view.serviceDateRange.through
		},
		billed: {
			min: view.billed.min !== null ? (normalizeBilledAmount(view.billed.min) ?? 0) : null,
			max: view.billed.max !== null ? (normalizeBilledAmount(view.billed.max) ?? 0) : null
		},
		noteDateRange: {
			from: view.noteDateRange.from,
			through: view.noteDateRange.through
		},
		sort: {
			key: view.sort.key,
			dir: view.sort.dir
		},
		columns: {
			preset,
			visible
		}
	};
}

export type ParseReportDefaultViewResult =
	| { ok: true; value: ReportDefaultView }
	| { ok: false; error: string };

export function validateReportDefaultView(candidate: unknown): ParseReportDefaultViewResult {
	const parsed = reportDefaultViewSchema.safeParse(candidate);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return {
			ok: false,
			error: issue?.message ?? 'Invalid report default view.'
		};
	}

	return { ok: true, value: parsed.data };
}

export function parseReportDefaultViewJson(raw: string | null): ParseReportDefaultViewResult {
	if (raw === null || raw.trim() === '') {
		return { ok: false, error: 'Report default view JSON is empty.' };
	}

	let decoded: unknown;
	try {
		decoded = JSON.parse(raw);
	} catch {
		return { ok: false, error: 'Report default view must be valid JSON.' };
	}

	return validateReportDefaultView(decoded);
}

export function encodeReportDefaultView(view: ReportDefaultView): string {
	return JSON.stringify(normalizeReportDefaultView(view));
}

function parseFormIdList(
	entries: FormDataEntryValue[],
	label: string
): { ok: true; value: number[] } | { ok: false; error: string } {
	const ids: number[] = [];
	for (const entry of entries) {
		if (typeof entry !== 'string') {
			return { ok: false, error: `${label} must be a positive whole number.` };
		}
		const trimmed = entry.trim();
		if (trimmed === '') continue;
		if (!/^\d+$/.test(trimmed)) {
			return { ok: false, error: `${label} must be a positive whole number.` };
		}
		const num = Number(trimmed);
		if (!Number.isSafeInteger(num) || num <= 0) {
			return { ok: false, error: `${label} must be a positive whole number.` };
		}
		ids.push(num);
	}
	return { ok: true, value: dedupeAndSortIds(ids) };
}

function parseOptionalFormBilled(
	raw: FormDataEntryValue | null,
	label: string
): { ok: true; value: number | null } | { ok: false; error: string } {
	if (raw === null) return { ok: true, value: null };
	if (typeof raw !== 'string') {
		return {
			ok: false,
			error: `${label} must be a nonnegative dollar amount with up to two decimals.`
		};
	}
	const trimmed = raw.trim();
	if (trimmed === '') return { ok: true, value: null };
	const parsed = parseBilledAmountString(trimmed);
	if (parsed === null) {
		return {
			ok: false,
			error: `${label} must be a nonnegative dollar amount with up to two decimals.`
		};
	}
	return { ok: true, value: parsed };
}

function getTrimmedFormString(formData: FormData, key: string): string {
	const raw = formData.get(key);
	return typeof raw === 'string' ? raw.trim() : '';
}

export function parseReportDefaultViewFormData(formData: FormData): ParseReportDefaultViewResult {
	const insuranceIdsRes = parseFormIdList(formData.getAll('insuranceIds'), 'Insurance ID');
	if (!insuranceIdsRes.ok) return insuranceIdsRes;

	const labelIdsRes = parseFormIdList(formData.getAll('labelIds'), 'Label ID');
	if (!labelIdsRes.ok) return labelIdsRes;

	const billedMinRes = parseOptionalFormBilled(formData.get('billedMin'), 'Billed min');
	if (!billedMinRes.ok) return billedMinRes;

	const billedMaxRes = parseOptionalFormBilled(formData.get('billedMax'), 'Billed max');
	if (!billedMaxRes.ok) return billedMaxRes;

	const dateMode = getTrimmedFormString(formData, 'dateMode') || 'lastNote';
	const dateRangeKind = getTrimmedFormString(formData, 'dateRangeKind') || 'last_30';
	const dateRangeFrom = getTrimmedFormString(formData, 'dateRangeFrom');
	const dateRangeThrough = getTrimmedFormString(formData, 'dateRangeThrough');

	const includeClosedEntries = formData.getAll('includeClosed');
	const includeClosed = includeClosedEntries.some(
		(entry) => typeof entry === 'string' && (entry === 'true' || entry === 'on' || entry === '1')
	);

	const status = getTrimmedFormString(formData, 'status') || 'all';
	const followUpUrgency = getTrimmedFormString(formData, 'followUpUrgency') || 'all';

	const followUpFrom = getTrimmedFormString(formData, 'followUpFrom') || null;
	const followUpThrough = getTrimmedFormString(formData, 'followUpThrough') || null;
	const serviceDateFrom = getTrimmedFormString(formData, 'serviceDateFrom') || null;
	const serviceDateThrough = getTrimmedFormString(formData, 'serviceDateThrough') || null;
	const noteDateFrom = getTrimmedFormString(formData, 'noteDateFrom') || null;
	const noteDateThrough = getTrimmedFormString(formData, 'noteDateThrough') || null;

	const rawSortKey = getTrimmedFormString(formData, 'sortKey');
	const sortKey = rawSortKey === '' ? null : rawSortKey;
	const sortDir = getTrimmedFormString(formData, 'sortDir') || 'desc';

	const rawVisibleCols = formData.getAll('visibleCols');
	const visibleCols: string[] = [];
	const seenCols = new Set<string>();
	for (const entry of rawVisibleCols) {
		if (typeof entry !== 'string') {
			return { ok: false, error: 'Invalid column key.' };
		}
		const trimmed = entry.trim();
		if (trimmed === '') continue;
		if (!(REPORT_COLUMN_KEYS as readonly string[]).includes(trimmed)) {
			return { ok: false, error: 'Invalid column key.' };
		}
		if (!seenCols.has(trimmed)) {
			seenCols.add(trimmed);
			visibleCols.push(trimmed);
		}
	}

	if (visibleCols.length === 0) {
		return { ok: false, error: 'At least one column must be visible.' };
	}

	const canonicalVisible = canonicalizeReportColumns(visibleCols as ReportColKey[]);
	const derivedPreset = deriveReportColumnPreset(canonicalVisible);

	const dateRange =
		dateRangeKind === 'custom'
			? { kind: 'custom', from: dateRangeFrom, through: dateRangeThrough }
			: { kind: dateRangeKind };

	const candidate = {
		version: REPORT_DEFAULT_VIEW_VERSION,
		dateMode,
		dateRange,
		includeClosed,
		status,
		insuranceIds: insuranceIdsRes.value,
		labelIds: labelIdsRes.value,
		followUpUrgency,
		followUpDateRange: { from: followUpFrom, through: followUpThrough },
		serviceDateRange: { from: serviceDateFrom, through: serviceDateThrough },
		billed: { min: billedMinRes.value, max: billedMaxRes.value },
		noteDateRange: { from: noteDateFrom, through: noteDateThrough },
		sort: { key: sortKey, dir: sortDir },
		columns: { preset: derivedPreset, visible: canonicalVisible }
	};

	return validateReportDefaultView(candidate);
}
