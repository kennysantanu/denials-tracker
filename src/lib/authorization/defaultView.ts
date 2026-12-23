import { z } from 'zod';
import { isValidIsoDate } from '$lib/authorization/dates';
import {
	AUTHORIZATION_SORT_COLUMNS,
	AUTHORIZATION_SORT_DIRECTIONS,
	AUTHORIZATION_STATUSES,
	CLOSED_FILTERS,
	RENEWAL_PROGRESSES,
	type AuthorizationSortDirection,
	type AuthorizationSortKey,
	type AuthorizationStatus,
	type ClosedFilter,
	type RenewalProgress
} from '$lib/authorization/types';

export const AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME = 'authorizations_default_view';
export const AUTHORIZATIONS_DEFAULT_VIEW_VERSION = 1 as const;

export const DEFAULT_VIEW_RENEWAL_KINDS = [
	'none',
	'overdue',
	'this_month',
	'next_30_days',
	'custom'
] as const;
export type DefaultViewRenewalKind = (typeof DEFAULT_VIEW_RENEWAL_KINDS)[number];

export type DefaultViewRenewalWindow =
	| { kind: 'none' }
	| { kind: 'overdue' }
	| { kind: 'this_month' }
	| { kind: 'next_30_days' }
	| { kind: 'custom'; from: string | null; through: string | null };

export interface DefaultViewSort {
	key: AuthorizationSortKey;
	dir: AuthorizationSortDirection;
}

export interface AuthorizationsDefaultView {
	version: typeof AUTHORIZATIONS_DEFAULT_VIEW_VERSION;
	facilityId: number | null;
	insuranceId: number | null;
	closed: ClosedFilter;
	status: AuthorizationStatus | null;
	progress: RenewalProgress | null;
	renewalWindow: DefaultViewRenewalWindow;
	sort: DefaultViewSort | null;
	pageSize: number;
}

export type DefaultViewSource = 'personal' | 'system' | 'builtin';

export type DefaultViewInvalidReason = 'legacy_status';

export type DefaultViewParseResult<T> =
	| { ok: true; value: T }
	| { ok: false; reason?: DefaultViewInvalidReason; error: string };

export interface ResolvedSavedDefaultView<T> {
	effectiveView: T;
	effectiveSource: DefaultViewSource;
	hasPersonalOverride: boolean;
	personalView: T | null;
	personalInvalid: boolean;
	systemView: T | null;
	systemInvalid: boolean;
	personalInvalidReason?: DefaultViewInvalidReason;
	systemInvalidReason?: DefaultViewInvalidReason;
}

export type ResolvedDefaultView = ResolvedSavedDefaultView<AuthorizationsDefaultView>;

export const BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW: AuthorizationsDefaultView = {
	version: AUTHORIZATIONS_DEFAULT_VIEW_VERSION,
	facilityId: null,
	insuranceId: null,
	closed: 'all',
	status: null,
	progress: null,
	renewalWindow: { kind: 'none' },
	sort: null,
	pageSize: 25
};

const SORT_KEY_VALUES = AUTHORIZATION_SORT_COLUMNS.map(({ key }) => key) as [
	AuthorizationSortKey,
	...AuthorizationSortKey[]
];

const strictPositiveSafeInt = (label: string) =>
	z
		.number({ message: `${label} must be a positive whole number` })
		.int(`${label} must be a positive whole number`)
		.positive(`${label} must be greater than zero`)
		.refine((n) => Number.isSafeInteger(n), `${label} is out of safe range`);

const strictIsoDate = (label: string) =>
	z
		.string({ message: `${label} must be a YYYY-MM-DD calendar date` })
		.refine((v) => isValidIsoDate(v), `${label} must be a valid YYYY-MM-DD calendar date`);

const defaultViewRenewalWindowSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('none') }).strict(),
	z.object({ kind: z.literal('overdue') }).strict(),
	z.object({ kind: z.literal('this_month') }).strict(),
	z.object({ kind: z.literal('next_30_days') }).strict(),
	z
		.object({
			kind: z.literal('custom'),
			from: strictIsoDate('Renew from').nullable(),
			through: strictIsoDate('Renew through').nullable()
		})
		.strict()
		.superRefine((data, ctx) => {
			if (data.from === null && data.through === null) {
				ctx.addIssue({
					code: 'custom',
					path: ['from'],
					message: 'Custom renewal range requires at least one date.'
				});
				return;
			}
			if (data.from !== null && data.through !== null && data.from > data.through) {
				ctx.addIssue({
					code: 'custom',
					path: ['through'],
					message: 'Renew through date must be on or after renew from date.'
				});
			}
		})
]);

const defaultViewSortSchema = z
	.object({
		key: z.enum(SORT_KEY_VALUES, { message: 'Invalid sort column.' }),
		dir: z.enum(AUTHORIZATION_SORT_DIRECTIONS, { message: 'Invalid sort direction.' })
	})
	.strict();

export const authorizationsDefaultViewSchema = z
	.object({
		version: z.literal(AUTHORIZATIONS_DEFAULT_VIEW_VERSION, {
			message: 'Unsupported default view version.'
		}),
		facilityId: strictPositiveSafeInt('Facility').nullable(),
		insuranceId: strictPositiveSafeInt('Insurance').nullable(),
		closed: z.enum(CLOSED_FILTERS, { message: 'Invalid record closure filter.' }),
		status: z.enum(AUTHORIZATION_STATUSES, { message: 'Invalid status filter.' }).nullable(),
		progress: z
			.enum(RENEWAL_PROGRESSES, { message: 'Invalid renewal progress filter.' })
			.nullable(),
		renewalWindow: defaultViewRenewalWindowSchema,
		sort: defaultViewSortSchema.nullable(),
		pageSize: z
			.number({ message: 'Page size must be a whole number between 1 and 100.' })
			.int('Page size must be a whole number between 1 and 100.')
			.min(1, 'Page size must be between 1 and 100.')
			.max(100, 'Page size must be between 1 and 100.')
	})
	.strict()
	.transform((data): AuthorizationsDefaultView => normalizeAuthorizationsDefaultView(data));

export function normalizeAuthorizationsDefaultView(
	view: AuthorizationsDefaultView
): AuthorizationsDefaultView {
	const renewalWindow: DefaultViewRenewalWindow =
		view.renewalWindow.kind === 'custom'
			? {
					kind: 'custom',
					from: view.renewalWindow.from,
					through: view.renewalWindow.through
				}
			: { kind: view.renewalWindow.kind };

	return {
		version: AUTHORIZATIONS_DEFAULT_VIEW_VERSION,
		facilityId: view.facilityId,
		insuranceId: view.insuranceId,
		closed: renewalWindow.kind === 'overdue' ? 'open' : view.closed,
		status: view.status,
		progress: view.progress,
		renewalWindow,
		sort: view.sort ? { key: view.sort.key, dir: view.sort.dir } : null,
		pageSize: view.pageSize
	};
}

export type ParseDefaultViewResult = DefaultViewParseResult<AuthorizationsDefaultView>;

export function validateAuthorizationsDefaultView(candidate: unknown): ParseDefaultViewResult {
	const parsed = authorizationsDefaultViewSchema.safeParse(candidate);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return {
			ok: false,
			error: issue?.message ?? 'Invalid authorizations default view.'
		};
	}

	return { ok: true, value: parsed.data };
}

export function parseAuthorizationsDefaultViewJson(raw: string | null): ParseDefaultViewResult {
	if (raw === null || raw.trim() === '') {
		return { ok: false, error: 'Default view JSON is empty.' };
	}

	let decoded: unknown;
	try {
		decoded = JSON.parse(raw);
	} catch {
		return { ok: false, error: 'Default view must be valid JSON.' };
	}

	if (
		decoded !== null &&
		typeof decoded === 'object' &&
		'status' in decoded &&
		(decoded.status === 'pending_approval' ||
			decoded.status === 'renewal_due' ||
			decoded.status === 'expiring_soon')
	) {
		return {
			ok: false,
			reason: 'legacy_status',
			error: 'This default view uses a removed authorization status.'
		};
	}

	return validateAuthorizationsDefaultView(decoded);
}

export function encodeAuthorizationsDefaultView(view: AuthorizationsDefaultView): string {
	return JSON.stringify(normalizeAuthorizationsDefaultView(view));
}

export function resolveSavedDefaultView<T>(
	{
		builtIn,
		parseJson
	}: { builtIn: T; parseJson: (raw: string | null) => DefaultViewParseResult<T> },
	input: { personalRow: { user_value: string | null } | null; systemRaw: string | null }
): ResolvedSavedDefaultView<T> {
	const personal = input.personalRow === null ? null : parseJson(input.personalRow.user_value);
	const system = input.systemRaw?.trim() ? parseJson(input.systemRaw) : null;
	const personalInvalidReason = personal?.ok === false ? personal.reason : undefined;
	const systemInvalidReason = system?.ok === false ? system.reason : undefined;
	const personalView = personal?.ok ? personal.value : null;
	const systemView = system?.ok ? system.value : null;
	const inheritedView = personalInvalidReason === 'legacy_status' ? null : systemView;

	return {
		effectiveView: personalView ?? inheritedView ?? builtIn,
		effectiveSource:
			personalView !== null ? 'personal' : inheritedView !== null ? 'system' : 'builtin',
		hasPersonalOverride: input.personalRow !== null,
		personalView,
		personalInvalid: personal?.ok === false,
		systemView,
		systemInvalid: system?.ok === false,
		...(personalInvalidReason && { personalInvalidReason }),
		...(systemInvalidReason && { systemInvalidReason })
	};
}

export function resolveAuthorizationsDefaultView(input: {
	personalRow: { user_value: string | null } | null;
	systemRaw: string | null;
}): ResolvedDefaultView {
	return resolveSavedDefaultView(
		{
			builtIn: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			parseJson: parseAuthorizationsDefaultViewJson
		},
		input
	);
}

export interface TrackerFilterProjectionSource {
	facilityId: number | null;
	insuranceId: number | null;
	closed: ClosedFilter;
	status: AuthorizationStatus | null;
	progress: RenewalProgress | null;
	overdue: boolean;
	window: '' | 'overdue' | 'this_month' | 'next_30_days' | 'custom';
	renewFrom: string;
	renewTo: string;
	sort: AuthorizationSortKey | null;
	dir: AuthorizationSortDirection;
	pageSize: number;
}

export function projectTrackerFiltersToDefaultView(
	filters: TrackerFilterProjectionSource
): AuthorizationsDefaultView {
	let renewalWindow: DefaultViewRenewalWindow;
	if (filters.overdue || filters.window === 'overdue') {
		renewalWindow = { kind: 'overdue' };
	} else if (filters.window === 'this_month') {
		renewalWindow = { kind: 'this_month' };
	} else if (filters.window === 'next_30_days') {
		renewalWindow = { kind: 'next_30_days' };
	} else if (
		(filters.window === 'custom' || filters.renewFrom !== '' || filters.renewTo !== '') &&
		(filters.renewFrom !== '' || filters.renewTo !== '')
	) {
		renewalWindow = {
			kind: 'custom',
			from: filters.renewFrom || null,
			through: filters.renewTo || null
		};
	} else {
		renewalWindow = { kind: 'none' };
	}

	return normalizeAuthorizationsDefaultView({
		version: AUTHORIZATIONS_DEFAULT_VIEW_VERSION,
		facilityId: filters.facilityId,
		insuranceId: filters.insuranceId,
		closed: filters.closed,
		status: filters.status,
		progress: filters.progress,
		renewalWindow,
		sort: filters.sort !== null ? { key: filters.sort, dir: filters.dir } : null,
		pageSize: filters.pageSize
	});
}

export function areDefaultViewsEqual(
	a: AuthorizationsDefaultView | null,
	b: AuthorizationsDefaultView | null
): boolean {
	if (a === null || b === null) return false;
	return encodeAuthorizationsDefaultView(a) === encodeAuthorizationsDefaultView(b);
}

function parseOptionalPositiveIdFormValue(
	raw: FormDataEntryValue | null,
	label: string
):
	| {
			ok: true;
			value: number | null;
	  }
	| {
			ok: false;
			error: string;
	  } {
	if (raw === null) return { ok: true, value: null };
	if (typeof raw !== 'string')
		return { ok: false, error: `${label} must be a positive whole number` };
	const trimmed = raw.trim();
	if (trimmed === '') return { ok: true, value: null };
	if (!/^\d+$/.test(trimmed))
		return { ok: false, error: `${label} must be a positive whole number` };
	const num = Number(trimmed);
	if (!Number.isSafeInteger(num) || num <= 0) {
		return { ok: false, error: `${label} must be a positive whole number` };
	}
	return { ok: true, value: num };
}

export function parseAuthorizationsDefaultViewFormData(formData: FormData): ParseDefaultViewResult {
	const facilityRes = parseOptionalPositiveIdFormValue(formData.get('facilityId'), 'Facility');
	if (!facilityRes.ok) return facilityRes;

	const insuranceRes = parseOptionalPositiveIdFormValue(formData.get('insuranceId'), 'Insurance');
	if (!insuranceRes.ok) return insuranceRes;

	const rawClosed = String(formData.get('closed') ?? 'all').trim();
	const rawStatus = String(formData.get('status') ?? '').trim();
	const rawProgress = String(formData.get('progress') ?? '').trim();
	const rawWindowKind = String(formData.get('renewalWindowKind') ?? 'none').trim();
	const rawRenewFrom = String(formData.get('renewFrom') ?? '').trim();
	const rawRenewTo = String(formData.get('renewTo') ?? '').trim();
	const rawSortKey = String(formData.get('sortKey') ?? '').trim();
	const rawSortDir = String(formData.get('sortDir') ?? 'asc').trim();
	const rawPageSize = String(formData.get('pageSize') ?? '25').trim();

	if (!/^\d+$/.test(rawPageSize)) {
		return { ok: false, error: 'Page size must be a whole number between 1 and 100.' };
	}
	const pageSize = Number(rawPageSize);

	const renewalWindow =
		rawWindowKind === 'custom'
			? {
					kind: 'custom' as const,
					from: rawRenewFrom || null,
					through: rawRenewTo || null
				}
			: { kind: rawWindowKind };

	const sort = rawSortKey ? { key: rawSortKey, dir: rawSortDir || 'asc' } : null;

	const candidate = {
		version: AUTHORIZATIONS_DEFAULT_VIEW_VERSION,
		facilityId: facilityRes.value,
		insuranceId: insuranceRes.value,
		closed: rawWindowKind === 'overdue' ? 'open' : rawClosed,
		status: rawStatus || null,
		progress: rawProgress || null,
		renewalWindow,
		sort,
		pageSize
	};

	return validateAuthorizationsDefaultView(candidate);
}
