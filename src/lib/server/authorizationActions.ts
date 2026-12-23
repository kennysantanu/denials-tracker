import { fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { message, setError, superValidate } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { sanitizeReturnTo } from '$lib/authorization/filters';
import { canMarkRenewalRequested, canRecordRenewalApproval } from '$lib/authorization/permissions';
import type {
	AuthorizationDetailItem,
	AuthorizationMutationFields,
	PatientSelection
} from '$lib/authorization/types';
import {
	correctAuthorizationSchema,
	createAuthorizationSchema,
	deleteAuthorizationSchema,
	patientLookupSchema,
	receiveRenewalSchema,
	requestRenewalSchema,
	setAuthorizationClosedSchema,
	resetToRequestedSchema,
	undoRequestSchema,
	updateAuthorizationSchema
} from '$lib/schemas/authorization';
import {
	requireAuthorizationAccess,
	requireInlinePatientCreateAccess
} from '$lib/server/authorizationAccess';
import {
	logPatientLookupAudit,
	resolveAuthorizationAuditContext
} from '$lib/server/authorizationAudit';
import { clinicToday } from '$lib/server/clinicDate';
import {
	correctAuthorization,
	createAuthorization,
	deleteAuthorization,
	getAuthorization,
	mapAuthorizationConflict,
	mapAuthorizationRpcError,
	receiveAuthorizationRenewal,
	requestAuthorizationRenewal,
	setAuthorizationClosed,
	resetAuthorizationRenewalToRequested,
	undoAuthorizationRequest,
	updateAuthorization,
	type AuthorizationMappedError
} from '$lib/server/db/authorizations';
import { searchPatientOptions } from '$lib/server/db/patients';

function firstFormError(errors: unknown, fallback: string): string {
	if (!errors || typeof errors !== 'object') return fallback;
	for (const value of Object.values(errors as Record<string, unknown>)) {
		if (Array.isArray(value)) {
			const found = value.find((item) => typeof item === 'string' && item.length > 0);
			if (typeof found === 'string') return found;
		} else if (value && typeof value === 'object') {
			const nested = firstFormError(value, '');
			if (nested) return nested;
		}
	}
	return fallback;
}

function formDataToRecord(formData: FormData): Record<string, unknown> {
	const record: Record<string, unknown> = {};
	for (const [key, value] of formData.entries()) {
		record[key] = typeof value === 'string' ? value : '';
	}
	return record;
}

function parseCheckboxBoolean(raw: unknown): boolean {
	if (typeof raw === 'boolean') return raw;
	if (typeof raw === 'string') {
		const lower = raw.trim().toLowerCase();
		return lower === 'true' || lower === 'on' || lower === '1';
	}
	return false;
}

function parseCreateFormPayload(formData: FormData): {
	payload: Record<string, unknown>;
	rawPatientMode: string;
} {
	const raw = formDataToRecord(formData);
	const rawPatientMode =
		typeof raw.patient_mode === 'string' ? raw.patient_mode.trim() : 'existing';
	const payload: Record<string, unknown> = {};
	const newPatient: Record<string, unknown> = {};
	let hasNewPatientKey = false;

	for (const [key, value] of Object.entries(raw)) {
		if (key.startsWith('new_patient.')) {
			const subKey = key.slice('new_patient.'.length);
			newPatient[subKey] = value;
			if (typeof value === 'string' && value.trim().length > 0) {
				hasNewPatientKey = true;
			}
		} else {
			payload[key] = value;
		}
	}

	payload.patient_mode = rawPatientMode;

	if (rawPatientMode === 'new') {
		payload.patient_id = null;
		payload.new_patient = {
			first_name: '',
			last_name: '',
			date_of_birth: '',
			...newPatient
		};
	} else if (hasNewPatientKey) {
		payload.new_patient = newPatient;
	}

	return { payload, rawPatientMode };
}

function parsePositiveId(raw: unknown): number | undefined {
	if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw;
	if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
		const num = Number(raw.trim());
		if (Number.isSafeInteger(num) && num > 0) return num;
	}
	return undefined;
}

function toMutationFields(data: {
	facility_id: number;
	insurance_id: number;
	auth_number: string | null;
	member_id: string | null;
	qty: number | null;
	start_date: string | null;
	end_date: string | null;
	renew_on: string | null;
	request_method: AuthorizationMutationFields['request_method'];
	notes: string | null;
}): AuthorizationMutationFields {
	return {
		facility_id: data.facility_id,
		insurance_id: data.insurance_id,
		auth_number: data.auth_number,
		member_id: data.member_id,
		qty: data.qty,
		start_date: data.start_date,
		end_date: data.end_date,
		renew_on: data.renew_on,
		request_method: data.request_method,
		notes: data.notes
	};
}

const CREATE_TOP_FIELDS = new Set([
	'patient_id',
	'facility_id',
	'insurance_id',
	'auth_number',
	'member_id',
	'qty',
	'start_date',
	'end_date',
	'renew_on',
	'request_method',
	'notes'
]);

const NEW_PATIENT_FIELDS = new Set(['first_name', 'last_name', 'date_of_birth']);

const UPDATE_FIELDS = new Set([
	'facility_id',
	'insurance_id',
	'auth_number',
	'member_id',
	'qty',
	'start_date',
	'end_date',
	'renew_on',
	'request_method',
	'notes'
]);

const AUTHORIZATION_FORM_OPTIONS = {
	strict: true,
	preprocessed: [
		'facility_id',
		'insurance_id',
		'qty',
		'request_method'
	] satisfies (keyof AuthorizationMutationFields)[]
};

const CORRECTION_FIELDS = new Set(['auth_number', 'member_id', 'notes']);

async function checkAuthorizationTransition(
	event: RequestEvent,
	input: { id: number; expected_updated_at: string },
	check: (row: AuthorizationDetailItem) => string | null
): Promise<AuthorizationMappedError | null> {
	const { data, error } = await getAuthorization(event.locals.supabase, input.id, clinicToday());
	if (error) return mapAuthorizationRpcError(error);
	if (!data) return { status: 404, code: 'not_found', message: 'Authorization not found.' };
	if (data.authorization.updated_at !== input.expected_updated_at) return null;

	const code = check(data.authorization);
	if (!code) return null;
	return mapAuthorizationConflict(code);
}

export async function handleFindPatientAction(event: RequestEvent) {
	const user = await requireAuthorizationAccess(event, 'create');

	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const parsed = patientLookupSchema.safeParse({
		first_name: raw.first_name ?? raw.firstName ?? null,
		last_name: raw.last_name ?? raw.lastName ?? null,
		date_of_birth: raw.date_of_birth ?? raw.dateOfBirth ?? null
	});

	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return fail(400, {
			patients: [],
			truncated: false,
			searched: false,
			error: issue?.message ?? 'Enter a valid patient search query.',
			code: 'validation_error'
		});
	}

	const { data, error } = await searchPatientOptions(event.locals.supabase, {
		firstName: parsed.data.first_name ?? undefined,
		lastName: parsed.data.last_name ?? undefined,
		dateOfBirth: parsed.data.date_of_birth ?? undefined
	});

	if (error || !data) {
		console.error('[authorization] Failed patient lookup', {
			code: error?.code ?? 'unknown'
		});
		return fail(500, {
			patients: [],
			truncated: false,
			searched: false,
			error: 'Unable to search patients right now. Please try again.',
			code: 'database_error'
		});
	}

	void logPatientLookupAudit(event, user.id, {
		endpoint: '/authorizations/new?/findPatient',
		resultCount: data.patients.length
	}).catch((err) => {
		console.error('[authorization-audit] Unexpected patient lookup audit failure', {
			message: err instanceof Error ? err.message : 'unknown error'
		});
	});

	return {
		patients: data.patients,
		truncated: data.truncated,
		searched: true
	};
}

export async function handleCreateAuthorizationAction(event: RequestEvent) {
	const user = await requireAuthorizationAccess(event, 'create');

	const formData = await event.request.formData();
	const isSuperformJson = formData.has('__superform_json');
	const parsedCreate = isSuperformJson ? null : parseCreateFormPayload(formData);
	const form = isSuperformJson
		? await superValidate(formData, zod(createAuthorizationSchema))
		: await superValidate(
				parsedCreate!.payload as Parameters<typeof superValidate>[0],
				zod(createAuthorizationSchema)
			);
	const rawPatientMode = parsedCreate ? parsedCreate.rawPatientMode : form.data.patient_mode;

	if (rawPatientMode === 'new' || form.data.patient_mode === 'new') {
		await requireInlinePatientCreateAccess(event);
	}

	if (!form.valid) {
		return fail(400, {
			form,
			error: firstFormError(form.errors, 'Please review the highlighted fields.'),
			code: 'validation_error'
		});
	}

	const patient: PatientSelection =
		form.data.patient_mode === 'new'
			? {
					mode: 'new',
					firstName: form.data.new_patient!.first_name,
					lastName: form.data.new_patient!.last_name,
					dateOfBirth: form.data.new_patient!.date_of_birth
				}
			: {
					mode: 'existing',
					patientId: form.data.patient_id!
				};

	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { data: createdId, error } = await createAuthorization(
		event.locals.supabase,
		{
			patient,
			fields: toMutationFields(form.data)
		},
		auditContext
	);

	if (error || !createdId) {
		const mapped = error
			? mapAuthorizationRpcError(error)
			: {
					status: 500 as const,
					code: 'database_error',
					message: 'An unexpected error occurred while saving the authorization.'
				};

		if (mapped.field) {
			if (NEW_PATIENT_FIELDS.has(mapped.field)) {
				setError(
					form,
					`new_patient.${mapped.field}` as
						| 'new_patient.first_name'
						| 'new_patient.last_name'
						| 'new_patient.date_of_birth',
					mapped.message
				);
			} else if (CREATE_TOP_FIELDS.has(mapped.field)) {
				setError(
					form,
					mapped.field as Exclude<keyof typeof form.data, 'new_patient'>,
					mapped.message
				);
			}
		}

		return fail(mapped.status, {
			form,
			error: mapped.message,
			code: mapped.code
		});
	}

	redirect(303, `/authorizations/${createdId}`);
}

export async function handleUpdateAuthorizationAction(event: RequestEvent, routeAuthId?: number) {
	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const resolvedId = routeAuthId ?? parsePositiveId(raw.id);

	const user = await requireAuthorizationAccess(event, 'update', resolvedId);

	if (routeAuthId !== undefined && !('id' in raw)) {
		raw.id = String(routeAuthId);
	}

	const form = formData.has('__superform_json')
		? await superValidate(formData, zod(updateAuthorizationSchema), AUTHORIZATION_FORM_OPTIONS)
		: await superValidate(raw, zod(updateAuthorizationSchema), AUTHORIZATION_FORM_OPTIONS);

	if (!form.valid) {
		return fail(400, {
			editForm: form,
			error: firstFormError(form.errors, 'Please review the highlighted fields.'),
			code: 'validation_error'
		});
	}

	if (routeAuthId !== undefined && form.data.id !== routeAuthId) {
		return fail(400, {
			editForm: form,
			error: 'Authorization ID mismatch.',
			code: 'validation_error'
		});
	}

	const transitionError = await checkAuthorizationTransition(event, form.data, (row) =>
		row.is_closed ? 'invalid_transition' : null
	);
	if (transitionError) {
		return fail(transitionError.status, {
			editForm: form,
			error: transitionError.message,
			code: transitionError.code
		});
	}

	const { id, expected_updated_at, ...fields } = form.data;
	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { error } = await updateAuthorization(
		event.locals.supabase,
		{
			id,
			expectedUpdatedAt: expected_updated_at,
			fields
		},
		auditContext
	);

	if (error) {
		const mapped = mapAuthorizationRpcError(error);
		if (mapped.field && UPDATE_FIELDS.has(mapped.field)) {
			setError(form, mapped.field as keyof typeof form.data, mapped.message);
		}
		return fail(mapped.status, {
			editForm: form,
			error: mapped.message,
			code: mapped.code
		});
	}

	return message(form, 'Authorization updated successfully.');
}

export async function handleCorrectAuthorizationAction(event: RequestEvent, routeAuthId?: number) {
	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const resolvedId = routeAuthId ?? parsePositiveId(raw.id);

	const user = await requireAuthorizationAccess(event, 'update', resolvedId);

	if (routeAuthId !== undefined && !('id' in raw)) {
		raw.id = String(routeAuthId);
	}

	const payload = {
		...raw,
		confirm_correction: parseCheckboxBoolean(raw.confirm_correction)
	};

	const form = formData.has('__superform_json')
		? await superValidate(formData, zod(correctAuthorizationSchema), { strict: true })
		: await superValidate(
				payload as unknown as Record<string, never>,
				zod(correctAuthorizationSchema),
				{ strict: true }
			);

	if (!form.valid) {
		return fail(400, {
			correctForm: form,
			error: firstFormError(form.errors, 'Please review the highlighted correction fields.'),
			code: 'validation_error'
		});
	}

	if (routeAuthId !== undefined && form.data.id !== routeAuthId) {
		return fail(400, {
			correctForm: form,
			error: 'Authorization ID mismatch.',
			code: 'validation_error'
		});
	}

	const transitionError = await checkAuthorizationTransition(event, form.data, (row) =>
		row.is_closed ? null : 'invalid_transition'
	);
	if (transitionError) {
		return fail(transitionError.status, {
			correctForm: form,
			error:
				transitionError.code === 'invalid_transition'
					? 'Historical correction is only allowed for closed authorizations.'
					: transitionError.message,
			code: transitionError.code
		});
	}

	const { id, expected_updated_at, confirm_correction, ...fields } = form.data;
	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { error } = await correctAuthorization(
		event.locals.supabase,
		{
			id,
			expectedUpdatedAt: expected_updated_at,
			fields
		},
		auditContext
	);

	if (error) {
		const mapped = mapAuthorizationRpcError(error);
		if (mapped.field && CORRECTION_FIELDS.has(mapped.field)) {
			setError(form, mapped.field as 'auth_number' | 'member_id' | 'notes', mapped.message);
		}
		return fail(mapped.status, {
			correctForm: form,
			error: mapped.message,
			code: mapped.code
		});
	}

	return message(form, 'Historical authorization details updated.');
}

export async function handleSetAuthorizationClosedAction(
	event: RequestEvent,
	closed: boolean,
	routeAuthId?: number
) {
	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const resolvedId = routeAuthId ?? parsePositiveId(raw.id);

	const user = await requireAuthorizationAccess(event, 'update', resolvedId);

	const parsed = setAuthorizationClosedSchema.safeParse({
		...raw,
		id: routeAuthId ?? raw.id,
		closed
	});

	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return fail(400, {
			error: issue?.message ?? 'Invalid authorization request.',
			code: 'validation_error'
		});
	}

	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { error } = await setAuthorizationClosed(
		event.locals.supabase,
		{
			id: parsed.data.id,
			expectedUpdatedAt: parsed.data.expected_updated_at,
			closed: parsed.data.closed
		},
		auditContext
	);

	if (error) {
		const mapped = mapAuthorizationRpcError(error);
		return fail(mapped.status, {
			error: mapped.message,
			code: mapped.code
		});
	}

	return {
		success: true,
		closed: parsed.data.closed,
		message: closed ? 'Authorization closed.' : 'Authorization reopened.'
	};
}

export async function handleDeleteAuthorizationAction(
	event: RequestEvent,
	options: { routeAuthId?: number; redirectOnSuccess?: boolean } = {}
) {
	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const rawReturnTo = typeof raw.return_to === 'string' ? raw.return_to : undefined;
	delete raw.return_to;

	const resolvedId = options.routeAuthId ?? parsePositiveId(raw.id);
	const user = await requireAuthorizationAccess(event, 'delete', resolvedId);

	const parsed = deleteAuthorizationSchema.safeParse({
		...raw,
		id: options.routeAuthId ?? raw.id
	});

	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return fail(400, {
			error: issue?.message ?? 'Invalid delete request.',
			code: 'validation_error'
		});
	}

	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { error } = await deleteAuthorization(
		event.locals.supabase,
		{
			id: parsed.data.id,
			expectedUpdatedAt: parsed.data.expected_updated_at
		},
		auditContext
	);

	if (error) {
		const mapped = mapAuthorizationRpcError(error);
		return fail(mapped.status, {
			error: mapped.message,
			code: mapped.code
		});
	}

	if (options.redirectOnSuccess) {
		redirect(303, sanitizeReturnTo(rawReturnTo));
	}

	return {
		success: true,
		message: 'Authorization deleted.'
	};
}

export async function handleRequestRenewalAction(event: RequestEvent, routeAuthId?: number) {
	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const resolvedId = routeAuthId ?? parsePositiveId(raw.id);

	const user = await requireAuthorizationAccess(event, 'request', resolvedId);

	const parsed = requestRenewalSchema.safeParse({
		...raw,
		id: routeAuthId ?? raw.id
	});

	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return fail(400, {
			error: issue?.message ?? 'Invalid renewal request.',
			code: 'validation_error'
		});
	}

	const transitionError = await checkAuthorizationTransition(event, parsed.data, (row) =>
		canMarkRenewalRequested(row) ? null : 'invalid_transition'
	);
	if (transitionError) {
		return fail(transitionError.status, {
			error: transitionError.message,
			code: transitionError.code
		});
	}

	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { error } = await requestAuthorizationRenewal(
		event.locals.supabase,
		{
			id: parsed.data.id,
			expectedUpdatedAt: parsed.data.expected_updated_at
		},
		auditContext
	);

	if (error) {
		const mapped = mapAuthorizationRpcError(error);
		return fail(mapped.status, {
			error: mapped.message,
			code: mapped.code
		});
	}

	return {
		success: true,
		action: 'request' as const,
		authorizationId: parsed.data.id,
		message: 'Renewal marked as requested.'
	};
}

export async function handleUndoRequestAction(event: RequestEvent, routeAuthId?: number) {
	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const resolvedId = routeAuthId ?? parsePositiveId(raw.id);

	const user = await requireAuthorizationAccess(event, 'undoRequest', resolvedId);

	const parsed = undoRequestSchema.safeParse({
		...raw,
		id: routeAuthId ?? raw.id
	});

	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return fail(400, {
			error: issue?.message ?? 'Invalid undo request.',
			code: 'validation_error'
		});
	}

	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { error } = await undoAuthorizationRequest(
		event.locals.supabase,
		{
			id: parsed.data.id,
			expectedUpdatedAt: parsed.data.expected_updated_at
		},
		auditContext
	);

	if (error) {
		const mapped = mapAuthorizationRpcError(error);
		return fail(mapped.status, {
			error: mapped.message,
			code: mapped.code
		});
	}

	return {
		success: true,
		action: 'undoRequest' as const,
		authorizationId: parsed.data.id,
		message: 'Renewal request undone.'
	};
}

export async function handleReceiveRenewalAction(event: RequestEvent, routeAuthId?: number) {
	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const resolvedId = routeAuthId ?? parsePositiveId(raw.id);
	const user = await requireAuthorizationAccess(event, 'receive', resolvedId);

	if (routeAuthId !== undefined && !('id' in raw)) {
		raw.id = String(routeAuthId);
	}

	const form = formData.has('__superform_json')
		? await superValidate(formData, zod(receiveRenewalSchema), AUTHORIZATION_FORM_OPTIONS)
		: await superValidate(raw, zod(receiveRenewalSchema), AUTHORIZATION_FORM_OPTIONS);

	if (!form.valid) {
		return fail(400, {
			receiveForm: form,
			error: firstFormError(form.errors, 'Please review the highlighted renewal fields.'),
			code: 'validation_error'
		});
	}

	if (routeAuthId !== undefined && form.data.id !== routeAuthId) {
		return fail(400, {
			receiveForm: form,
			error: 'Authorization ID mismatch.',
			code: 'validation_error'
		});
	}

	const transitionError = await checkAuthorizationTransition(event, form.data, (row) => {
		if (canRecordRenewalApproval(row)) return null;
		if (row.renewal_received_at !== null) return 'already_received';
		if (row.is_closed) return 'invalid_transition';
		return 'archived_patient';
	});
	if (transitionError) {
		return fail(transitionError.status, {
			receiveForm: form,
			error: transitionError.message,
			code: transitionError.code
		});
	}

	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { data: newAuthorizationId, error } = await receiveAuthorizationRenewal(
		event.locals.supabase,
		{
			id: form.data.id,
			expectedUpdatedAt: form.data.expected_updated_at,
			fields: toMutationFields(form.data)
		},
		auditContext
	);

	if (error || !newAuthorizationId) {
		const mapped = error
			? mapAuthorizationRpcError(error)
			: {
					status: 500 as const,
					code: 'database_error',
					message: 'An unexpected error occurred while receiving the renewal.'
				};

		if (mapped.field && UPDATE_FIELDS.has(mapped.field)) {
			setError(form, mapped.field as keyof typeof form.data, mapped.message);
		}

		return fail(mapped.status, {
			receiveForm: form,
			error: mapped.message,
			code: mapped.code
		});
	}

	return {
		receiveForm: form,
		success: true,
		action: 'receive' as const,
		authorizationId: form.data.id,
		newAuthorizationId,
		message: 'Approval recorded and new authorization created.'
	};
}

export async function handleResetToRequestedAction(event: RequestEvent, routeAuthId?: number) {
	const formData = await event.request.formData();
	const raw = formDataToRecord(formData);
	const resolvedId = routeAuthId ?? parsePositiveId(raw.id);

	const user = await requireAuthorizationAccess(event, 'resetToRequested', resolvedId);

	const parsed = resetToRequestedSchema.safeParse({
		...raw,
		id: routeAuthId ?? raw.id
	});

	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		return fail(400, {
			error: issue?.message ?? 'Invalid renewal reset request.',
			code: 'validation_error'
		});
	}

	const auditContext = await resolveAuthorizationAuditContext(event, user.id);
	const { error } = await resetAuthorizationRenewalToRequested(
		event.locals.supabase,
		{
			id: parsed.data.id,
			expectedUpdatedAt: parsed.data.expected_updated_at
		},
		auditContext
	);

	if (error) {
		const mapped = mapAuthorizationRpcError(error);
		return fail(mapped.status, {
			error: mapped.message,
			code: mapped.code
		});
	}

	return {
		success: true,
		action: 'resetToRequested' as const,
		authorizationId: parsed.data.id,
		message: 'Renewal reset to Requested.'
	};
}
