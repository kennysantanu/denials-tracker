import { fail, redirect } from '@sveltejs/kit';
import { parseAuthorizationsDefaultViewFormData } from '$lib/authorization/defaultView';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import { hasTrackerReadAccess, requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
	getSystemPreferences,
	getUserPreferences,
	loadAuthorizationsDefaultViewPreference,
	MANAGED_PREFERENCE_NAMES,
	removePageDefaultViewPreference,
	savePageDefaultViewPreference,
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

		const formData = await event.request.formData();
		const parsed = parseAuthorizationsDefaultViewFormData(formData);
		if (!parsed.ok) {
			return fail(400, { error: parsed.error });
		}

		const saved = await savePageDefaultViewPreference(
			event.locals.supabase,
			buildEventContext(event.locals, user.id),
			user.id,
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
			parsed.value
		);
		if (!saved.ok) {
			if (saved.kind === 'validation') {
				return fail(400, { error: saved.error });
			}
			if (saved.kind === 'unavailable') {
				return fail(503, {
					error: 'Default view settings are currently unavailable. Please try again later.'
				});
			}
			return fail(500, { error: 'Unable to save default view. Please try again.' });
		}

		return { success: true };
	},

	removeAuthorizationsDefaultView: async (event) => {
		const user = await requireAuthorizationAccess(event, 'read');

		const removed = await removePageDefaultViewPreference(
			event.locals.supabase,
			buildEventContext(event.locals, user.id),
			user.id,
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);
		if (!removed.ok) {
			if (removed.kind === 'unavailable') {
				return fail(503, {
					error: 'Default view settings are currently unavailable. Please try again later.'
				});
			}
			return fail(500, { error: 'Unable to remove default view. Please try again.' });
		}

		return { success: true };
	}
};
