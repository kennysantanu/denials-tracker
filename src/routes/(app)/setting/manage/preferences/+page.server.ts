import { fail, redirect } from '@sveltejs/kit';
import { parseAuthorizationsDefaultViewFormData } from '$lib/authorization/defaultView';
import { parseReportDefaultViewFormData } from '$lib/report/defaultView';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import { hasTrackerReadAccess, requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { requirePermission } from '$lib/server/authz';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
import { getLabels } from '$lib/server/db/labels';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
	getSystemPreferences,
	getUserPreferences,
	loadAuthorizationsDefaultViewPreference,
	loadReportDefaultViewPreference,
	MANAGED_PREFERENCE_NAMES,
	removePageDefaultViewPreference,
	REPORT_DEFAULT_VIEW_DEFINITION,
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
	const effectivePermissions = parentData.effectivePermissions ?? {};
	const canManageAuthorizationsDefaultView = hasTrackerReadAccess(effectivePermissions);
	const canManageReportDefaultView = effectivePermissions['report.read'] === true;
	const canReadInsurances = effectivePermissions['insurance.read'] === true;
	const canReadLabels = effectivePermissions['label.read'] === true;

	const shouldLoadInsurances =
		canManageAuthorizationsDefaultView || (canManageReportDefaultView && canReadInsurances);
	const shouldLoadLabels = canManageReportDefaultView && canReadLabels;

	const [
		{ data: userPreferences },
		{ data: systemPreferences },
		authDefaultViewState,
		reportDefaultViewState,
		facilitiesRes,
		insurancesRes,
		labelsRes
	] = await Promise.all([
		getUserPreferences(locals.supabase, user.id),
		getSystemPreferences(locals.supabase),
		canManageAuthorizationsDefaultView
			? loadAuthorizationsDefaultViewPreference(locals.supabase, user.id)
			: Promise.resolve(null),
		canManageReportDefaultView
			? loadReportDefaultViewPreference(locals.supabase, user.id)
			: Promise.resolve(null),
		canManageAuthorizationsDefaultView ? getFacilities(locals.supabase) : Promise.resolve(null),
		shouldLoadInsurances ? getInsurances(locals.supabase) : Promise.resolve(null),
		shouldLoadLabels ? getLabels(locals.supabase) : Promise.resolve(null)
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

	if (facilitiesRes?.error) {
		console.error('[preferences] Failed to load facilities for default view editor', {
			code: facilitiesRes.error.code
		});
	}
	if (insurancesRes?.error) {
		console.error('[preferences] Failed to load insurances for default view editor', {
			code: insurancesRes.error.code
		});
	}
	if (labelsRes?.error) {
		console.error('[preferences] Failed to load labels for default view editor', {
			code: labelsRes.error.code
		});
	}

	const insuranceOptions = (insurancesRes?.data ?? []).map((ins) => ({
		id: ins.id,
		name: ins.name
	}));
	const labelOptions = (labelsRes?.data ?? []).map((lbl) => ({
		id: lbl.id,
		name: lbl.label_name,
		bgColor: lbl.bg_color,
		txtColor: lbl.txt_color
	}));

	const authorizationDefaultView = authDefaultViewState
		? {
				available: authDefaultViewState.available,
				effectiveView: authDefaultViewState.effectiveView,
				effectiveSource: authDefaultViewState.effectiveSource,
				hasPersonalOverride: authDefaultViewState.hasPersonalOverride,
				personalInvalid: authDefaultViewState.personalInvalid,
				personalInvalidReason: authDefaultViewState.personalInvalidReason,
				systemInvalid: authDefaultViewState.systemInvalid,
				systemInvalidReason: authDefaultViewState.systemInvalidReason,
				facilities: facilitiesRes?.data ?? [],
				insurances: insuranceOptions,
				optionsLoadError:
					facilitiesRes?.error || insurancesRes?.error
						? 'Unable to load filter options. Refresh before changing facility or insurance.'
						: null
			}
		: null;

	const reportDefaultView = reportDefaultViewState
		? {
				available: reportDefaultViewState.available,
				effectiveView: reportDefaultViewState.effectiveView,
				effectiveSource: reportDefaultViewState.effectiveSource,
				hasPersonalOverride: reportDefaultViewState.hasPersonalOverride,
				personalInvalid: reportDefaultViewState.personalInvalid,
				systemInvalid: reportDefaultViewState.systemInvalid,
				insurances: {
					permissionGranted: canReadInsurances,
					loadError:
						canReadInsurances && insurancesRes?.error
							? 'Unable to load insurance options. Existing selections are kept unless you remove them.'
							: null,
					options: canReadInsurances ? insuranceOptions : []
				},
				labels: {
					permissionGranted: canReadLabels,
					loadError:
						canReadLabels && labelsRes?.error
							? 'Unable to load label options. Existing selections are kept unless you remove them.'
							: null,
					options: canReadLabels ? labelOptions : []
				}
			}
		: null;

	return {
		userPreferences: filteredUserPreferences,
		systemPreferences: filteredSystem,
		authorizationDefaultView,
		reportDefaultView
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
			return fail(400, { error: parsed.error, section: 'authorizations' as const });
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
				return fail(400, { error: saved.error, section: 'authorizations' as const });
			}
			if (saved.kind === 'unavailable') {
				return fail(503, {
					error: 'Default view settings are currently unavailable. Please try again later.',
					section: 'authorizations' as const
				});
			}
			return fail(500, {
				error: 'Unable to save default view. Please try again.',
				section: 'authorizations' as const
			});
		}

		return { success: true, section: 'authorizations' as const };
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
					error: 'Default view settings are currently unavailable. Please try again later.',
					section: 'authorizations' as const
				});
			}
			return fail(500, {
				error: 'Unable to remove default view. Please try again.',
				section: 'authorizations' as const
			});
		}

		return { success: true, section: 'authorizations' as const };
	},

	saveReportDefaultView: async (event) => {
		const user = await event.locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'report.read', { resourceType: 'report' });

		const formData = await event.request.formData();
		const parsed = parseReportDefaultViewFormData(formData);
		if (!parsed.ok) {
			return fail(400, { error: parsed.error, section: 'report' as const });
		}

		const saved = await savePageDefaultViewPreference(
			event.locals.supabase,
			buildEventContext(event.locals, user.id),
			user.id,
			REPORT_DEFAULT_VIEW_DEFINITION,
			parsed.value
		);
		if (!saved.ok) {
			if (saved.kind === 'validation') {
				return fail(400, { error: saved.error, section: 'report' as const });
			}
			if (saved.kind === 'unavailable') {
				return fail(503, {
					error: 'Default view settings are currently unavailable. Please try again later.',
					section: 'report' as const
				});
			}
			return fail(500, {
				error: 'Unable to save report default view. Please try again.',
				section: 'report' as const
			});
		}

		return { success: true, section: 'report' as const };
	},

	removeReportDefaultView: async (event) => {
		const user = await event.locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'report.read', { resourceType: 'report' });

		const removed = await removePageDefaultViewPreference(
			event.locals.supabase,
			buildEventContext(event.locals, user.id),
			user.id,
			REPORT_DEFAULT_VIEW_DEFINITION
		);
		if (!removed.ok) {
			if (removed.kind === 'unavailable') {
				return fail(503, {
					error: 'Default view settings are currently unavailable. Please try again later.',
					section: 'report' as const
				});
			}
			return fail(500, {
				error: 'Unable to remove report default view. Please try again.',
				section: 'report' as const
			});
		}

		return { success: true, section: 'report' as const };
	}
};
