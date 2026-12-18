import { fail, redirect } from '@sveltejs/kit';
import { message, setError, superValidate } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { createFacilitySchema, renameFacilitySchema } from '$lib/schemas/facility';
import {
	logFacilityReadAudit,
	resolveAuthorizationAuditContext
} from '$lib/server/authorizationAudit';
import { requirePermission } from '$lib/server/authz';
import {
	createFacility,
	getFacilities,
	mapFacilityRpcError,
	renameFacility
} from '$lib/server/db/facilities';
import type { Actions, PageServerLoad } from './$types';

function firstFormError(errors: Record<string, string[] | undefined>, fallback: string): string {
	for (const list of Object.values(errors)) {
		if (Array.isArray(list) && typeof list[0] === 'string' && list[0].length > 0) {
			return list[0];
		}
	}
	return fallback;
}

export const load: PageServerLoad = async (event) => {
	const { locals } = event;
	const user = await locals.getUser();
	if (!user) redirect(303, '/signin');

	await requirePermission(event, 'admin.read', { resourceType: 'facility' });
	await requirePermission(event, 'facility.manage', { resourceType: 'facility' });

	const { data: facilities, error } = await getFacilities(locals.supabase);
	const facilityList = facilities ?? [];

	void logFacilityReadAudit(event, user.id, facilityList.length).catch((err) => {
		console.error('[facility-audit] Unexpected read audit failure', {
			message: err instanceof Error ? err.message : 'unknown error'
		});
	});

	const createForm = await superValidate(zod(createFacilitySchema));
	const renameForm = await superValidate(zod(renameFacilitySchema));

	return {
		facilities: facilityList,
		loadError: error ? 'Unable to load facilities. Please refresh and try again.' : null,
		createForm,
		renameForm
	};
};

export const actions: Actions = {
	createFacility: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'admin.read', { resourceType: 'facility' });
		await requirePermission(event, 'facility.manage', { resourceType: 'facility' });

		const form = await superValidate(request, zod(createFacilitySchema));
		if (!form.valid) {
			return fail(400, {
				createForm: form,
				error: firstFormError(form.errors, 'Please enter a valid facility name.'),
				code: 'validation_error'
			});
		}

		const auditContext = await resolveAuthorizationAuditContext(event, user.id);
		const { error } = await createFacility(locals.supabase, { name: form.data.name }, auditContext);

		if (error) {
			const mapped = mapFacilityRpcError(error);
			if (mapped.field === 'name') {
				setError(form, 'name', mapped.message);
			}
			return fail(mapped.status, {
				createForm: form,
				error: mapped.message,
				code: mapped.code
			});
		}

		return message(form, 'Facility created successfully');
	},

	renameFacility: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'admin.read', { resourceType: 'facility' });
		await requirePermission(event, 'facility.manage', { resourceType: 'facility' });

		const form = await superValidate(request, zod(renameFacilitySchema));
		if (!form.valid) {
			return fail(400, {
				renameForm: form,
				error: firstFormError(form.errors, 'Please enter a valid facility name.'),
				code: 'validation_error'
			});
		}

		const auditContext = await resolveAuthorizationAuditContext(event, user.id);
		const { error } = await renameFacility(
			locals.supabase,
			{
				id: form.data.id,
				expectedUpdatedAt: form.data.expected_updated_at,
				name: form.data.name
			},
			auditContext
		);

		if (error) {
			const mapped = mapFacilityRpcError(error);
			if (mapped.field === 'name') {
				setError(form, 'name', mapped.message);
			}
			return fail(mapped.status, {
				renameForm: form,
				error: mapped.message,
				code: mapped.code
			});
		}

		return message(form, 'Facility renamed successfully');
	}
};
