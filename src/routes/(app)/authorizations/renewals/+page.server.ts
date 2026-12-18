import { error, redirect } from '@sveltejs/kit';
import { formatYearMonthLabel, yearMonthFromIsoDate } from '$lib/authorization/dates';
import {
	buildRenewalsUrl,
	parseRenewalQuery,
	splitRenewalGroups
} from '$lib/authorization/filters';
import type { AuthorizationDetailItem } from '$lib/authorization/types';
import {
	handleReceiveRenewalAction,
	handleRequestRenewalAction,
	handleSetAuthorizationClosedAction,
	handleUndoRequestAction
} from '$lib/server/authorizationActions';
import { requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { logAuthorizationReadAudit } from '$lib/server/authorizationAudit';
import { clinicToday } from '$lib/server/clinicDate';
import {
	getAuthorization,
	listRenewals,
	mapAuthorizationRpcError
} from '$lib/server/db/authorizations';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
import type { Actions, PageServerLoad } from './$types';

function parseOptionalPositiveIntParam(raw: string | null): number | null {
	if (!raw || raw.trim() === '') return null;
	if (!/^\d+$/.test(raw.trim())) return null;
	const num = Number(raw.trim());
	if (!Number.isSafeInteger(num) || num <= 0) return null;
	return num;
}

export const load: PageServerLoad = async (event) => {
	const user = await requireAuthorizationAccess(event, 'read');
	const today = clinicToday();
	const currentMonth = yearMonthFromIsoDate(today);

	const parsed = parseRenewalQuery(event.url.searchParams, today);
	if (!parsed.ok) {
		error(400, parsed.error);
	}

	const receiveId = parseOptionalPositiveIntParam(event.url.searchParams.get('receive'));

	const [renewalsRes, facilitiesRes, insurancesRes, receiveDetailRes] = await Promise.all([
		listRenewals(event.locals.supabase, parsed.sqlFilters, today),
		getFacilities(event.locals.supabase),
		getInsurances(event.locals.supabase),
		receiveId !== null
			? getAuthorization(event.locals.supabase, receiveId, today)
			: Promise.resolve({ data: null, error: null })
	]);

	if (renewalsRes.error) {
		const mapped = mapAuthorizationRpcError(renewalsRes.error);
		console.error('[authorizations/renewals] Failed to list renewals', {
			code: renewalsRes.error.code
		});
		const status = mapped.status === 401 ? 403 : mapped.status;
		const message =
			status === 500
				? 'Unable to load the renewal worklist. Please refresh and try again.'
				: mapped.message;
		error(status, message);
	}

	if (facilitiesRes.error) {
		console.error('[authorizations/renewals] Failed to load facilities', {
			code: facilitiesRes.error.code
		});
	}
	if (insurancesRes.error) {
		console.error('[authorizations/renewals] Failed to load insurances', {
			code: insurancesRes.error.code
		});
	}

	const rows = renewalsRes.data?.rows ?? [];
	const total = renewalsRes.data?.total ?? 0;

	if (total > 0) {
		const totalPages = Math.ceil(total / parsed.uiFilters.pageSize);
		if (parsed.uiFilters.page > totalPages) {
			redirect(303, buildRenewalsUrl(parsed.uiFilters, { page: totalPages }, currentMonth));
		}
	}

	let receiveTarget: AuthorizationDetailItem | null = null;
	let receiveTargetError: string | null = null;

	if (receiveId !== null) {
		if (receiveDetailRes.error) {
			const mapped = mapAuthorizationRpcError(receiveDetailRes.error);
			receiveTargetError = mapped.message;
		} else if (!receiveDetailRes.data) {
			receiveTargetError = 'Selected authorization could not be found.';
		} else {
			const candidate = receiveDetailRes.data.authorization;
			if (candidate.is_closed || candidate.renewal_received_at !== null) {
				receiveTargetError = 'This authorization is no longer open for renewal receipt.';
			} else if (!candidate.patient_is_active) {
				receiveTargetError = 'Cannot receive a renewal for an archived patient.';
			} else if (
				candidate.auth_number === null ||
				candidate.qty === null ||
				candidate.start_date === null ||
				candidate.end_date === null ||
				candidate.renew_on === null
			) {
				receiveTargetError =
					'The authorization must have an authorization number, approved quantity, start date, end date, and renewal date before receiving a renewal.';
			} else {
				receiveTarget = candidate;
			}
		}
	}

	const { earlier: earlierRows, selectedMonth: selectedMonthRows } = splitRenewalGroups(
		rows,
		parsed.monthStart,
		parsed.nextMonthStart
	);

	void logAuthorizationReadAudit(event, user.id, {
		endpoint: '/authorizations/renewals',
		resultCount: rows.length
	}).catch((err) => {
		console.error('[authorization-audit] Unexpected renewals read audit failure', {
			message: err instanceof Error ? err.message : 'unknown error'
		});
	});

	const facilitiesLoadFailed = Boolean(facilitiesRes.error);
	const insurancesLoadFailed = Boolean(insurancesRes.error);

	return {
		rows,
		earlierRows,
		selectedMonthRows,
		total,
		filters: parsed.uiFilters,
		monthStart: parsed.monthStart,
		nextMonthStart: parsed.nextMonthStart,
		monthLabel: formatYearMonthLabel(parsed.uiFilters.month),
		currentMonth,
		today,
		facilities: facilitiesRes.data ?? [],
		insurances: (insurancesRes.data ?? []).map((ins) => ({ id: ins.id, name: ins.name })),
		facilitiesLoadFailed,
		insurancesLoadFailed,
		loadError:
			facilitiesLoadFailed || insurancesLoadFailed
				? 'Unable to load filter options. Please refresh and try again.'
				: null,
		receiveTarget,
		receiveTargetError
	};
};

export const actions: Actions = {
	request: (event) => handleRequestRenewalAction(event),
	undoRequest: (event) => handleUndoRequestAction(event),
	receive: (event) => handleReceiveRenewalAction(event, { redirectOnSuccess: false }),
	close: (event) => handleSetAuthorizationClosedAction(event, true)
};
