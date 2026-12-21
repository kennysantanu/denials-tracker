import { error, fail, redirect } from '@sveltejs/kit';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	authorizationsDefaultViewSchema,
	encodeAuthorizationsDefaultView,
	projectTrackerFiltersToDefaultView
} from '$lib/authorization/defaultView';
import {
	buildTrackerUrl,
	hasRecognizedTrackerQuery,
	parseTrackerQuery
} from '$lib/authorization/filters';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import {
	handleDeleteAuthorizationAction,
	handleSetAuthorizationClosedAction
} from '$lib/server/authorizationActions';
import { requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { logAuthorizationReadAudit } from '$lib/server/authorizationAudit';
import { clinicToday } from '$lib/server/clinicDate';
import { listAuthorizations, mapAuthorizationRpcError } from '$lib/server/db/authorizations';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
import {
	deleteUserPreference,
	getNamedSystemPreference,
	loadAuthorizationsDefaultViewPreference,
	setUserPreference
} from '$lib/server/db/preferences';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const user = await requireAuthorizationAccess(event, 'read');
	const today = clinicToday();

	let parsed: ReturnType<typeof parseTrackerQuery>;
	let listRes: Awaited<ReturnType<typeof listAuthorizations>>;
	let facilitiesRes: Awaited<ReturnType<typeof getFacilities>>;
	let insurancesRes: Awaited<ReturnType<typeof getInsurances>>;
	let defaultViewState: Awaited<ReturnType<typeof loadAuthorizationsDefaultViewPreference>>;

	if (hasRecognizedTrackerQuery(event.url.searchParams)) {
		parsed = parseTrackerQuery(event.url.searchParams, today);
		if (!parsed.ok) {
			error(400, parsed.error);
		}

		[listRes, facilitiesRes, insurancesRes, defaultViewState] = await Promise.all([
			listAuthorizations(event.locals.supabase, parsed.sqlFilters, today),
			getFacilities(event.locals.supabase),
			getInsurances(event.locals.supabase),
			loadAuthorizationsDefaultViewPreference(event.locals.supabase, user.id)
		]);
	} else {
		[defaultViewState, facilitiesRes, insurancesRes] = await Promise.all([
			loadAuthorizationsDefaultViewPreference(event.locals.supabase, user.id),
			getFacilities(event.locals.supabase),
			getInsurances(event.locals.supabase)
		]);

		parsed = parseTrackerQuery(event.url.searchParams, today, defaultViewState.effectiveView);
		if (!parsed.ok) {
			error(400, parsed.error);
		}

		listRes = await listAuthorizations(event.locals.supabase, parsed.sqlFilters, today);
	}

	if (listRes.error) {
		const mapped = mapAuthorizationRpcError(listRes.error);
		console.error('[authorizations] Failed to list authorizations', {
			code: listRes.error.code
		});
		const status = mapped.status === 401 ? 403 : mapped.status;
		const message =
			status === 500
				? 'Unable to load authorizations. Please refresh and try again.'
				: mapped.message;
		error(status, message);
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

	if (total > 0) {
		const totalPages = Math.ceil(total / parsed.uiFilters.pageSize);
		if (parsed.uiFilters.page > totalPages) {
			redirect(303, buildTrackerUrl(parsed.uiFilters, { page: totalPages }));
		}
	}

	let hasAnyAuthorizations = total > 0;
	if (total === 0) {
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
		defaultView: {
			available: defaultViewState.available,
			effectiveSource: defaultViewState.effectiveSource,
			hasPersonalOverride: defaultViewState.hasPersonalOverride,
			personalInvalid: defaultViewState.personalInvalid,
			personalView: defaultViewState.personalView,
			effectiveView: defaultViewState.effectiveView
		},
		loadError:
			facilitiesRes.error || insurancesRes.error
				? 'Unable to load filter options. Please refresh and try again.'
				: null
	};
};

export const actions: Actions = {
	close: (event) => handleSetAuthorizationClosedAction(event, true),
	reopen: (event) => handleSetAuthorizationClosedAction(event, false),
	delete: (event) => handleDeleteAuthorizationAction(event),

	saveDefault: async (event) => {
		const user = await requireAuthorizationAccess(event, 'read');
		const today = clinicToday();

		const defaultViewState = await loadAuthorizationsDefaultViewPreference(
			event.locals.supabase,
			user.id
		);
		if (!defaultViewState.available || defaultViewState.preferenceId === null) {
			return fail(503, {
				error: 'Default view settings are currently unavailable. Please try again later.',
				code: 'preference_unavailable'
			});
		}

		const parsed = parseTrackerQuery(event.url.searchParams, today, defaultViewState.effectiveView);
		if (!parsed.ok) {
			return fail(400, {
				error: parsed.error,
				code: 'validation_error'
			});
		}

		const projected = projectTrackerFiltersToDefaultView(parsed.uiFilters);
		const validated = authorizationsDefaultViewSchema.safeParse(projected);
		if (!validated.success) {
			return fail(400, {
				error: validated.error.issues[0]?.message ?? 'Invalid default view.',
				code: 'validation_error'
			});
		}

		const { error: saveError } = await setUserPreference(
			event.locals.supabase,
			defaultViewState.preferenceId,
			user.id,
			encodeAuthorizationsDefaultView(validated.data)
		);
		if (saveError) {
			console.error('[authorizations] Failed to save default view', {
				code: saveError.code
			});
			return fail(500, {
				error: 'Unable to save your default view. Please try again.',
				code: 'database_error'
			});
		}

		logAudit(
			buildEventContext(event.locals, user.id),
			'update',
			'preference',
			String(defaultViewState.preferenceId),
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'save_default_view'
			}
		);

		redirect(303, buildTrackerUrl(parsed.uiFilters));
	},

	removeDefault: async (event) => {
		const user = await requireAuthorizationAccess(event, 'read');

		const { data: systemPref, error: systemError } = await getNamedSystemPreference(
			event.locals.supabase,
			AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME
		);
		if (systemError) {
			console.error('[authorizations] Failed to check default view preference', {
				code: systemError.code
			});
			return fail(503, {
				error: 'Default view settings are currently unavailable. Please try again later.',
				code: 'preference_unavailable'
			});
		}
		if (!systemPref) {
			console.error('[authorizations] Missing authorizations default view preference seed', {
				code: 'missing_seed'
			});
			return fail(503, {
				error: 'Default view settings are currently unavailable. Please try again later.',
				code: 'preference_unavailable'
			});
		}

		const { error: deleteError } = await deleteUserPreference(
			event.locals.supabase,
			systemPref.id,
			user.id
		);
		if (deleteError) {
			console.error('[authorizations] Failed to remove default view', {
				code: deleteError.code
			});
			return fail(500, {
				error: 'Unable to remove your default view. Please try again.',
				code: 'database_error'
			});
		}

		logAudit(
			buildEventContext(event.locals, user.id),
			'delete',
			'preference',
			String(systemPref.id),
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'remove_default_view'
			}
		);

		redirect(303, '/authorizations');
	}
};
