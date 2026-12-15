import { fail, redirect } from '@sveltejs/kit';
import { superValidate, message } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { z } from 'zod';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import {
	getPatients,
	createPatient,
	updatePatient,
	normalizeOfficeAllyPid
} from '$lib/server/db/patients';
import { archivePatient } from '$lib/server/retention';
import { requirePermission } from '$lib/server/authz';
import type { PageServerLoad, Actions } from './$types';

const createPatientSchema = z.object({
	first_name: z.string().trim().min(1, 'First name is required'),
	last_name: z.string().trim().min(1, 'Last name is required'),
	date_of_birth: z.string().trim().min(1, 'Date of birth is required'),
	note: z.string().optional(),
	oa_pid: z.string().optional()
});

const updatePatientSchema = z.object({
	id: z.coerce.number(),
	first_name: z.string().trim().min(1, 'First name is required'),
	last_name: z.string().trim().min(1, 'Last name is required'),
	date_of_birth: z.string().trim().min(1, 'Date of birth is required'),
	note: z.string().optional(),
	oa_pid: z.string().optional()
});

export const load: PageServerLoad = async (event) => {
	const { locals } = event;
	const user = await locals.getUser();
	if (!user) redirect(303, '/signin');

	await requirePermission(event, 'patient.read', { resourceType: 'patient' });

	const { data: patients, error } = await getPatients(locals.supabase);

	logAudit(buildEventContext(locals, user.id), 'view', 'patients');

	const createForm = await superValidate(zod(createPatientSchema));
	const updateForm = await superValidate(zod(updatePatientSchema));

	return { patients: patients ?? [], createForm, updateForm };
};

export const actions: Actions = {
	createPatient: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'patient.create', { resourceType: 'patient' });

		const form = await superValidate(request, zod(createPatientSchema));
		if (!form.valid) {
			const firstError = Object.values(form.errors).flat()[0] ?? 'Invalid patient details';
			return fail(400, { error: firstError });
		}

		const { first_name, last_name, date_of_birth, note } = form.data;
		const oa_pid = normalizeOfficeAllyPid(form.data.oa_pid);

		const { data: patient, error } = await createPatient(locals.supabase, {
			first_name,
			last_name,
			date_of_birth,
			note,
			oa_pid
		});
		if (error || !patient) return fail(500, { error: 'Failed to create patient' });

		logAudit(buildEventContext(locals, user.id), 'create', 'patient', String(patient.id), {
			first_name,
			last_name,
			date_of_birth,
			note
		});

		return message(form, 'Patient created successfully');
	},

	updatePatient: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'patient.update', { resourceType: 'patient' });

		const form = await superValidate(request, zod(updatePatientSchema));
		if (!form.valid) {
			const firstError = Object.values(form.errors).flat()[0] ?? 'Invalid patient details';
			return fail(400, { error: firstError });
		}

		const { id, first_name, last_name, date_of_birth, note } = form.data;
		const oa_pid = normalizeOfficeAllyPid(form.data.oa_pid);

		const { error } = await updatePatient(locals.supabase, id, {
			first_name,
			last_name,
			date_of_birth,
			note,
			oa_pid
		});
		if (error) return fail(500, { error: 'Failed to update patient' });

		logAudit(buildEventContext(locals, user.id), 'update', 'patient', String(id), {
			first_name,
			last_name,
			date_of_birth,
			note
		});

		return message(form, 'Patient updated successfully');
	},

	deletePatient: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'patient.archive', { resourceType: 'patient' });

		const formData = await request.formData();
		const id = Number(formData.get('id'));
		if (!id) return fail(400, { error: 'Invalid patient ID' });

		const { error } = await archivePatient(locals.supabase, id);
		if (error) return fail(500, { error: error.message });

		logAudit(buildEventContext(locals, user.id), 'archive', 'patient', String(id));

		return { success: true };
	}
};
