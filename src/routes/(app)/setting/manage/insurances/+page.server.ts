import { fail, redirect } from '@sveltejs/kit';
import { superValidate, message } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { z } from 'zod';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import {
	getInsurances,
	createInsurance,
	updateInsurance,
	deleteInsurance
} from '$lib/server/db/insurances';
import { requirePermission } from '$lib/server/authz';
import type { PageServerLoad, Actions } from './$types';

const createInsuranceSchema = z.object({
	name: z.string().min(1, 'Name is required'),
	note: z.string().optional()
});

const updateInsuranceSchema = z.object({
	id: z.coerce.number(),
	name: z.string().min(1, 'Name is required'),
	note: z.string().optional()
});

export const load: PageServerLoad = async (event) => {
	const { locals } = event;
	const user = await locals.getUser();
	if (!user) redirect(303, '/signin');

	await requirePermission(event, 'insurance.read', { resourceType: 'insurance' });

	const { data: insurances } = await getInsurances(locals.supabase);

	const createForm = await superValidate(zod(createInsuranceSchema));
	const updateForm = await superValidate(zod(updateInsuranceSchema));

	return { insurances: insurances ?? [], createForm, updateForm };
};

export const actions: Actions = {
	createInsurance: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'insurance.create', { resourceType: 'insurance' });

		const form = await superValidate(request, zod(createInsuranceSchema));
		if (!form.valid) return fail(400, { createForm: form });

		const { data: insurance, error } = await createInsurance(locals.supabase, form.data);
		if (error) return fail(500, { createForm: form, error: error.message });

		logAudit(
			buildEventContext(locals, user.id),
			'create',
			'insurance',
			String(insurance?.id),
			form.data
		);

		return message(form, 'Insurance created successfully');
	},

	updateInsurance: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'insurance.update', { resourceType: 'insurance' });

		const form = await superValidate(request, zod(updateInsuranceSchema));
		if (!form.valid) return fail(400, { updateForm: form });

		const { id, ...rest } = form.data;
		const { error } = await updateInsurance(locals.supabase, id, rest);
		if (error) return fail(500, { updateForm: form, error: error.message });

		logAudit(buildEventContext(locals, user.id), 'update', 'insurance', String(id), rest);

		return message(form, 'Insurance updated successfully');
	},

	deleteInsurance: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'insurance.delete', { resourceType: 'insurance' });

		const formData = await request.formData();
		const id = Number(formData.get('id'));
		if (!Number.isSafeInteger(id) || id <= 0) return fail(400, { error: 'Invalid insurance ID' });

		const { error } = await deleteInsurance(locals.supabase, id);
		if (error) {
			if (error.code === '23503') {
				return fail(409, {
					error: 'This insurance cannot be deleted because it is referenced by existing records.',
					code: 'in_use'
				});
			}
			return fail(500, { error: 'Failed to delete insurance. Please try again.' });
		}

		logAudit(buildEventContext(locals, user.id), 'delete', 'insurance', String(id));

		return { success: true };
	}
};
