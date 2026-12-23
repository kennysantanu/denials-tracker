import { error } from '@sveltejs/kit';
import { formatYearMonthLabel, yearMonthFromIsoDate } from '$lib/authorization/dates';
import {
	buildRenewalsUrl,
	hasRenewalMembershipFilters,
	parseRenewalQuery
} from '$lib/authorization/filters';
import { requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { logAuthorizationReadAudit } from '$lib/server/authorizationAudit';
import { clinicToday } from '$lib/server/clinicDate';
import { mapAuthorizationRpcError, printRenewals } from '$lib/server/db/authorizations';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const user = await requireAuthorizationAccess(event, 'read');
	const today = clinicToday();
	const currentMonth = yearMonthFromIsoDate(today);

	const parsed = parseRenewalQuery(event.url.searchParams, today);
	if (!parsed.ok) {
		error(400, parsed.error);
	}

	const printRes = await printRenewals(event.locals.supabase, parsed.printFilters, today);

	if (printRes.error) {
		const mapped = mapAuthorizationRpcError(printRes.error);
		console.error('[authorizations/renewals/print] Failed to load printable renewal list', {
			code: printRes.error.code
		});
		const status = mapped.status === 401 ? 403 : mapped.status;
		const message =
			status === 500
				? 'Unable to load the printable renewal list. Please refresh and try again.'
				: mapped.message;
		error(status, message);
	}

	if (printRes.countMismatch || !printRes.data) {
		console.error('[authorizations/renewals/print] Printable row count mismatch');
		error(500, 'Unable to verify the complete printable renewal list. Please try again.');
	}

	const { rows, count } = printRes.data;

	void logAuthorizationReadAudit(event, user.id, {
		endpoint: '/authorizations/renewals/print',
		resultCount: rows.length
	}).catch((err) => {
		console.error('[authorization-audit] Unexpected print read audit failure', {
			message: err instanceof Error ? err.message : 'unknown error'
		});
	});

	return {
		rows,
		count,
		month: parsed.uiFilters.month,
		monthLabel: formatYearMonthLabel(parsed.uiFilters.month),
		monthStart: parsed.monthStart,
		nextMonthStart: parsed.nextMonthStart,
		includeEarlier: parsed.uiFilters.includeEarlier,
		hasFilters: hasRenewalMembershipFilters(parsed.uiFilters),
		today,
		backToRenewalsHref: buildRenewalsUrl(parsed.uiFilters, {}, currentMonth)
	};
};
