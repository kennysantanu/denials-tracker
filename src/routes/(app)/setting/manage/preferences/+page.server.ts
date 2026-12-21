import { fail, redirect } from '@sveltejs/kit';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	encodeAuthorizationsDefaultView,
	parseAuthorizationsDefaultViewFormData
} from '$lib/authorization/defaultView';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import { hasTrackerReadAccess, requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
import {
	deleteUserPreference,
	getNamedSystemPreference,
	getSystemPreferences,
	getUserPreferences,
	loadAuthorizationsDefaultViewPreference,
	MANAGED_PREFERENCE_NAMES,
	setUserPreference,
	STRUCTURED_USER_PREFERENCE_NAMES
} from '$lib/server/db/preferences';
import type { PageServerLoad, Actions } from './$types';

function isExcludedFromGenericPreferences(name: string): boolean {
	return MANAGED_PREFERENCE_NAMES.has(name) || STRUCTURED_USER_PREFERENCE_NAMES.has(name);
}

export const load: PageServerLoad = async ({ locals, parent }) => {
	const user = await locals.getUser();
	if (!user) redirect(303, '/signin');

	const parentData = await parent();
	const canManageAuthorizationsDefaultView = hasTrackerReadAccess(parentData.effectivePermissions);

	const [{ data: userPreferences }, { data: systemPreferences }] = await Promise.all([
		getUserPreferences(locals.supabase, user.id),
		getSystemPreferences(locals.supabase)
	]);

	const allSystem = systemPreferences ?? [];
	const excludedIds = new Set(
		allSystem.filter((p) => isExcludedFromGenericPreferences(p.name)).map((p) => p.id)
	);
	const filteredSystem = allSystem.filter((p) => !isExcludedFromGenericPreferences(p.name));
	const filteredUserPreferences = (userPreferences ?? []).filter((up) => {
		if (excludedIds.has(up.preference_id)) return false;
		const joined = up.preferences as { name?: string } | null;
		if (joined?.name && isExcludedFromGenericPreferences(joined.name)) return false;
		return true;
	});

	if (!canManageAuthorizationsDefaultView) {
		return {
			userPreferences: filteredUserPreferences,
			systemPreferences: filteredSystem,
			authorizationDefaultView: null
		};
	}

	const [defaultViewState, facilitiesRes, insurancesRes] = await Promise.all([
		loadAuthorizationsDefaultViewPreference(locals.supabase, user.id),
		getFacilities(locals.supabase),
		getInsurances(locals.supabase)
	]);

	if (facilitiesRes.error) {
		console.error('[preferences] Failed to load facilities for default view editor', {
			code: facilitiesRes.error.code
		});
	}
	if (insurancesRes.error) {
		console.error('[preferences] Failed to load insurances for default view editor', {
			code: insurancesRes.error.code
		});
	}

	return {
		userPreferences: filteredUserPreferences,
		systemPreferences: filteredSystem,
		authorizationDefaultView: {
			available: defaultViewState.available,
			effectiveView: defaultViewState.effectiveView,
			effectiveSource: defaultViewState.effectiveSource,
			hasPersonalOverride: defaultViewState.hasPersonalOverride,
			personalInvalid: defaultViewState.personalInvalid,
			facilities: facilitiesRes.data ?? [],
			insurances: (insurancesRes.data ?? []).map((ins) => ({ id: ins.id, name: ins.name })),
			optionsLoadError:
				facilitiesRes.error || insurancesRes.error
					? 'Unable to load filter options. Refresh before changing facility or insurance.'
					: null
		}
	};
};

export const actions: Actions = {
	setPreference: async ({ request, locals }) => {
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const formData = await request.formData();
		const preferenceId = Number(formData.get('preference_id'));
		const value = formData.get('value') as string | null;

		if (!Number.isSafeInteger(preferenceId) || preferenceId <= 0) {
			return fail(400, { error: 'Invalid preference ID' });
		}

		const { data: pref, error: prefError } = await locals.supabase
			.from('preferences')
			.select('id, name')
			.eq('id', preferenceId)
			.single();
		if (prefError || !pref) return fail(404, { error: 'Preference not found' });
		if (MANAGED_PREFERENCE_NAMES.has(pref.name)) {
			return fail(400, { error: 'This preference cannot be overridden per user' });
		}
		if (STRUCTURED_USER_PREFERENCE_NAMES.has(pref.name)) {
			return fail(400, { error: 'This preference must be edited in its dedicated section' });
		}

		const { error } = await setUserPreference(locals.supabase, preferenceId, user.id, value);
		if (error) return fail(500, { error: error.message });

		logAudit(buildEventContext(locals, user.id), 'update', 'preference', String(preferenceId), {
			value,
			name: pref.name
		});

		return { success: true };
	},

	saveAuthorizationsDefaultView: async (event) => {
		const user = await requireAuthorizationAccess(event, 'read');

		const { data: systemPref, error: systemError } = await getNamedSystemPreference(
			event.locals.supabase,
			AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME
		);
		if (systemError) {
			console.error('[preferences] Failed to load authorizations default view preference', {
				code: systemError.code
			});
			return fail(503, {
				error: 'Default view settings are currently unavailable. Please try again later.'
			});
		}
		if (!systemPref) {
			console.error('[preferences] Authorizations default view preference seed is missing', {
				code: 'missing_seed'
			});
			return fail(503, {
				error: 'Default view settings are currently unavailable. Please try again later.'
			});
		}

		const formData = await event.request.formData();
		const parsed = parseAuthorizationsDefaultViewFormData(formData);
		if (!parsed.ok) {
			return fail(400, { error: parsed.error });
		}

		const { error: saveError } = await setUserPreference(
			event.locals.supabase,
			systemPref.id,
			user.id,
			encodeAuthorizationsDefaultView(parsed.value)
		);
		if (saveError) {
			console.error('[preferences] Failed to save authorizations default view', {
				code: saveError.code
			});
			return fail(500, { error: 'Unable to save default view. Please try again.' });
		}

		logAudit(
			buildEventContext(event.locals, user.id),
			'update',
			'preference',
			String(systemPref.id),
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				operation: 'save_default_view'
			}
		);

		return { success: true };
	},

	removeAuthorizationsDefaultView: async (event) => {
		const user = await requireAuthorizationAccess(event, 'read');

		const { data: systemPref, error: systemError } = await getNamedSystemPreference(
			event.locals.supabase,
			AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME
		);
		if (systemError) {
			console.error('[preferences] Failed to load authorizations default view preference', {
				code: systemError.code
			});
			return fail(503, {
				error: 'Default view settings are currently unavailable. Please try again later.'
			});
		}
		if (!systemPref) {
			console.error('[preferences] Authorizations default view preference seed is missing', {
				code: 'missing_seed'
			});
			return fail(503, {
				error: 'Default view settings are currently unavailable. Please try again later.'
			});
		}

		const { error: deleteError } = await deleteUserPreference(
			event.locals.supabase,
			systemPref.id,
			user.id
		);
		if (deleteError) {
			console.error('[preferences] Failed to remove authorizations default view', {
				code: deleteError.code
			});
			return fail(500, { error: 'Unable to remove default view. Please try again.' });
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

		return { success: true };
	}
};
