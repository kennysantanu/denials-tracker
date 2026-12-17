import { superValidate } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { sanitizeReturnTo } from '$lib/authorization/filters';
import { createAuthorizationSchema } from '$lib/schemas/authorization';
import {
	handleCreateAuthorizationAction,
	handleFindPatientAction
} from '$lib/server/authorizationActions';
import { requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	await requireAuthorizationAccess(event, 'create');

	const [facilitiesRes, insurancesRes, form] = await Promise.all([
		getFacilities(event.locals.supabase),
		getInsurances(event.locals.supabase),
		superValidate(zod(createAuthorizationSchema))
	]);

	if (facilitiesRes.error) {
		console.error('[authorizations/new] Failed to load facilities', {
			code: facilitiesRes.error.code
		});
	}
	if (insurancesRes.error) {
		console.error('[authorizations/new] Failed to load insurances', {
			code: insurancesRes.error.code
		});
	}

	const facilitiesLoadFailed = Boolean(facilitiesRes.error);
	const insurancesLoadFailed = Boolean(insurancesRes.error);
	const loadError =
		facilitiesLoadFailed || insurancesLoadFailed
			? 'Unable to load dropdown options. Please refresh and try again.'
			: null;

	return {
		form,
		facilities: facilitiesRes.data ?? [],
		insurances: (insurancesRes.data ?? []).map((ins) => ({ id: ins.id, name: ins.name })),
		facilitiesLoadFailed,
		insurancesLoadFailed,
		returnTo: sanitizeReturnTo(event.url.searchParams.get('returnTo')),
		loadError
	};
};

export const actions: Actions = {
	findPatient: (event) => handleFindPatientAction(event),
	create: (event) => handleCreateAuthorizationAction(event)
};
