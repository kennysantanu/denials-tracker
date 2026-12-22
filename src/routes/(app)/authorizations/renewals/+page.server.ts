import { error, redirect } from '@sveltejs/kit';
import { formatYearMonthLabel, yearMonthFromIsoDate } from '$lib/authorization/dates';
import {
	buildRenewalsUrl,
	parseRenewalQuery,
	splitRenewalGroups
} from '$lib/authorization/filters';
import { canRecordRenewalApproval } from '$lib/authorization/permissions';
import type { AuthorizationDetailItem } from '$lib/authorization/types';
import {
	handleReceiveRenewalAction,
	handleRequestRenewalAction,
	handleResetToRequestedAction,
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
	if (receiveId !== null) await requireAuthorizationAccess(event, 'receive', receiveId);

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

	const {
		datedRows = [],
		datedTotal = 0,
		noRenewalDateRows = [],
		noRenewalDateTotal = 0
	} = renewalsRes.data ?? {};
	const { page, noDatePage, pageSize } = parsed.uiFilters;
	const datedPage = Math.min(page, Math.max(1, Math.ceil(datedTotal / pageSize)));
	const undatedPage = Math.min(noDatePage, Math.max(1, Math.ceil(noRenewalDateTotal / pageSize)));

	if (page !== datedPage || noDatePage !== undatedPage) {
		redirect(
			303,
			buildRenewalsUrl(
				parsed.uiFilters,
				{ page: datedPage, noDatePage: undatedPage, receive: receiveId },
				currentMonth
			)
		);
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
			if (canRecordRenewalApproval(candidate)) {
				receiveTarget = candidate;
			} else if (!candidate.patient_is_active) {
				receiveTargetError = 'Cannot record approval for an archived patient.';
			} else {
				receiveTargetError = 'This authorization is no longer eligible to receive approval.';
			}
		}
	}

	const { earlier: earlierRows, selectedMonth: selectedMonthRows } = splitRenewalGroups(
		datedRows,
		parsed.monthStart,
		parsed.nextMonthStart
	);

	void logAuthorizationReadAudit(event, user.id, {
		endpoint: '/authorizations/renewals',
		resultCount: datedRows.length + noRenewalDateRows.length
	}).catch((err) => {
		console.error('[authorization-audit] Unexpected renewals read audit failure', {
			message: err instanceof Error ? err.message : 'unknown error'
		});
	});

	const facilitiesLoadFailed = Boolean(facilitiesRes.error);
	const insurancesLoadFailed = Boolean(insurancesRes.error);

	return {
		datedRows,
		earlierRows,
		selectedMonthRows,
		datedTotal,
		noRenewalDateRows,
		noRenewalDateTotal,
		total: datedTotal + noRenewalDateTotal,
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
	receive: (event) => handleReceiveRenewalAction(event),
	resetToRequested: (event) => handleResetToRequestedAction(event),
	close: (event) => handleSetAuthorizationClosedAction(event, true)
};
