import { error } from '@sveltejs/kit';
import { parseTrackerQuery } from '$lib/authorization/filters';
import {
	handleDeleteAuthorizationAction,
	handleSetAuthorizationClosedAction
} from '$lib/server/authorizationActions';
import { requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { logAuthorizationReadAudit } from '$lib/server/authorizationAudit';
import { clinicToday } from '$lib/server/clinicDate';
import { listAuthorizations } from '$lib/server/db/authorizations';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const user = await requireAuthorizationAccess(event, 'read');
	const today = clinicToday();

	const parsed = parseTrackerQuery(event.url.searchParams, today);
	if (!parsed.ok) {
		error(400, parsed.error);
	}

	const [listRes, facilitiesRes, insurancesRes] = await Promise.all([
		listAuthorizations(event.locals.supabase, parsed.sqlFilters, today),
		getFacilities(event.locals.supabase),
		getInsurances(event.locals.supabase)
	]);

	if (listRes.error) {
		console.error('[authorizations] Failed to list authorizations', {
			code: listRes.error.code
		});
	}
	if (facilitiesRes.error) {
		console.error('[authorizations] Failed to load facilities', {
			code: facilitiesRes.error.code
		});
	}
	if (insurancesRes.error) {
		console.error('[authorizations] Failed to load insurances', {
			code: insurancesRes.error.code
		});
	}

	const rows = listRes.data?.rows ?? [];
	const total = listRes.data?.total ?? 0;

	let hasAnyAuthorizations = total > 0;
	if (!listRes.error && total === 0) {
		const anyRes = await listAuthorizations(
			event.locals.supabase,
			{ closed: 'all', page: 1, pageSize: 1 },
			today
		);
		if (!anyRes.error) {
			hasAnyAuthorizations = (anyRes.data?.total ?? 0) > 0;
		}
	}

	void logAuthorizationReadAudit(event, user.id, {
		endpoint: '/authorizations',
		resultCount: rows.length
	}).catch((err) => {
		console.error('[authorization-audit] Unexpected read audit failure', {
			message: err instanceof Error ? err.message : 'unknown error'
		});
	});

	return {
		authorizations: rows,
		total,
		hasAnyAuthorizations,
		filters: parsed.uiFilters,
		today,
		facilities: facilitiesRes.data ?? [],
		insurances: (insurancesRes.data ?? []).map((ins) => ({ id: ins.id, name: ins.name })),
		loadError: listRes.error ? 'Unable to load authorizations. Please refresh and try again.' : null
	};
};

export const actions: Actions = {
	close: (event) => handleSetAuthorizationClosedAction(event, true),
	reopen: (event) => handleSetAuthorizationClosedAction(event, false),
	delete: (event) => handleDeleteAuthorizationAction(event)
};
