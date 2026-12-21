import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type {
	AuthorizationAuditContext,
	AuthorizationCorrectionFields,
	AuthorizationDetailProjection,
	AuthorizationListItem,
	AuthorizationMutationFields,
	AuthorizationPageResult,
	AuthorizationPrintItem,
	AuthorizationPrintResult,
	AuthorizationSearchFilters,
	NewPatientFields,
	PatientSelection,
	RenewalPrintFilters,
	RenewalWorklistFilters,
	RenewalWorklistResult,
	VersionedAuthorization
} from '$lib/authorization/types';
import type { Database, Json } from '$lib/supabase';
import {
	AUDIT_WRITE_FAILED_MESSAGE,
	isTaggedAuditWriteFailure,
	recordAuditFailure
} from '$lib/server/auditHealth';

export type DbClient = SupabaseClient<Database>;

export interface AuthorizationMappedError {
	status: 400 | 401 | 403 | 404 | 409 | 500;
	code: string;
	message: string;
	field?: string;
}

const VALIDATION_FIELD_SET = new Set([
	'id',
	'patient',
	'patient_id',
	'first_name',
	'last_name',
	'date_of_birth',
	'facility_id',
	'insurance_id',
	'auth_number',
	'member_id',
	'qty',
	'start_date',
	'end_date',
	'renew_on',
	'request_method',
	'notes',
	'closed',
	'expected_updated_at',
	'status',
	'progress',
	'renewal_status',
	'month',
	'today',
	'limit',
	'offset',
	'no_date_offset'
]);

const CONFLICT_MESSAGES: Record<string, string> = {
	stale_record: 'This authorization changed since you opened it. Refresh and try again.',
	archived_patient: 'This action is not allowed for an archived patient.',
	already_closed: 'This authorization is already closed.',
	already_open: 'This authorization is already open.',
	already_received: 'Approval is already recorded for this authorization. Refresh to view it.',
	not_renewed: 'This authorization has no recorded approval to reset.',
	renewal_receipt_exists: 'Use Reset to Requested before deleting this authorization.',
	invalid_transition: 'This authorization cannot perform that action in its current state.'
};

export function mapAuthorizationConflict(code: string): AuthorizationMappedError {
	return {
		status: 409,
		code,
		message:
			CONFLICT_MESSAGES[code] ?? 'Conflict while updating authorization. Refresh and try again.'
	};
}

/**
 * Translates a PostgREST / PostgreSQL RPC error into a sanitized HTTP status
 * and user-safe message without exposing raw database internals or PHI.
 */
export function mapAuthorizationRpcError(error: PostgrestError): AuthorizationMappedError {
	if (isTaggedAuditWriteFailure(error)) {
		return {
			status: 500,
			code: 'audit_write_failed',
			message: AUDIT_WRITE_FAILED_MESSAGE
		};
	}

	if (error.code === '42501') {
		if (error.hint === 'unauthenticated') {
			return {
				status: 401,
				code: 'unauthenticated',
				message: 'Authentication required.'
			};
		}
		return {
			status: 403,
			code: 'forbidden',
			message: 'You do not have permission to perform this authorization action.'
		};
	}

	if (error.code === '22007' || error.code === '22008') {
		return {
			status: 400,
			code: 'validation_error',
			field: 'expected_updated_at',
			message: 'Invalid concurrency token.'
		};
	}

	if (error.code === '22023' && error.hint === 'validation_error') {
		const field =
			typeof error.details === 'string' && VALIDATION_FIELD_SET.has(error.details)
				? error.details
				: undefined;
		return {
			status: 400,
			code: 'validation_error',
			field,
			message: error.message || 'Invalid authorization details.'
		};
	}

	if (error.code === 'P0002') {
		return {
			status: 404,
			code: 'not_found',
			message: 'Authorization not found.'
		};
	}

	if (error.code === 'P0001' && error.hint === 'conflict') {
		return mapAuthorizationConflict(typeof error.details === 'string' ? error.details : 'conflict');
	}

	if (error.code === 'P0001' && error.hint === 'audit_context') {
		return {
			status: 500,
			code: 'audit_context_unavailable',
			message: 'Unable to record audit metadata for this action.'
		};
	}

	return {
		status: 500,
		code: 'database_error',
		message: 'An unexpected error occurred while processing the authorization.'
	};
}

function toFieldsJson(fields: AuthorizationMutationFields): Json {
	return {
		facility_id: fields.facility_id,
		insurance_id: fields.insurance_id,
		auth_number: fields.auth_number ?? null,
		member_id: fields.member_id ?? null,
		qty: fields.qty ?? null,
		start_date: fields.start_date ?? null,
		end_date: fields.end_date ?? null,
		renew_on: fields.renew_on ?? null,
		request_method: fields.request_method ?? null,
		notes: fields.notes ?? null
	};
}

function toCorrectionJson(fields: AuthorizationCorrectionFields): Json {
	const payload: Record<string, Json> = {};
	if (fields.auth_number !== undefined) payload.auth_number = fields.auth_number;
	if (fields.member_id !== undefined) payload.member_id = fields.member_id;
	if (fields.notes !== undefined) payload.notes = fields.notes;
	return payload;
}

function toNewPatientJson(patient: NewPatientFields): Json {
	return {
		first_name: patient.first_name,
		last_name: patient.last_name,
		date_of_birth: patient.date_of_birth
	};
}

function auditArgs(auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>) {
	return {
		p_ip_address: auditContext.ipAddress ?? null,
		p_user_agent: auditContext.userAgent ?? null
	};
}

// ---------------------------------------------------------------------------
// Read operations
// ---------------------------------------------------------------------------

export async function listAuthorizations(
	db: DbClient,
	filters: AuthorizationSearchFilters,
	today: string
): Promise<{
	data: AuthorizationPageResult<AuthorizationListItem> | null;
	error: PostgrestError | null;
}> {
	const page = Math.max(1, filters.page ?? 1);
	const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
	const offset = (page - 1) * pageSize;

	const { data, error } = await db.rpc('search_authorizations', {
		p_search: filters.search ?? null,
		p_patient_id: filters.patientId ?? null,
		p_facility_id: filters.facilityId ?? null,
		p_insurance_id: filters.insuranceId ?? null,
		p_closed: filters.closed === undefined ? 'all' : filters.closed,
		p_status: filters.status ?? null,
		p_progress: filters.progress ?? null,
		p_renew_from: filters.renewFrom ?? null,
		p_renew_before: filters.renewBefore ?? null,
		p_today: today,
		p_limit: pageSize,
		p_offset: offset,
		p_sort: filters.sort ?? null,
		p_sort_dir: filters.dir ?? 'asc'
	});

	if (error) {
		return { data: null, error };
	}

	const parsed = data as unknown as AuthorizationPageResult<AuthorizationListItem> | null;
	return {
		data: parsed ?? { rows: [], total: 0 },
		error: null
	};
}

export async function getAuthorization(
	db: DbClient,
	id: number,
	today: string
): Promise<{ data: AuthorizationDetailProjection | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('get_authorization_detail', {
		p_id: id,
		p_today: today
	});

	if (error) {
		return { data: null, error };
	}

	return {
		data: (data as unknown as AuthorizationDetailProjection | null) ?? null,
		error: null
	};
}

export async function listRenewals(
	db: DbClient,
	filters: RenewalWorklistFilters,
	today: string
): Promise<{
	data: RenewalWorklistResult | null;
	error: PostgrestError | null;
}> {
	const page = Math.max(1, filters.page ?? 1);
	const noDatePage = Math.max(1, filters.noDatePage ?? 1);
	const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
	const offset = (page - 1) * pageSize;

	const { data, error } = await db.rpc('list_authorization_renewals', {
		p_month_start: filters.monthStart,
		p_next_month_start: filters.nextMonthStart,
		p_facility_id: filters.facilityId ?? null,
		p_insurance_id: filters.insuranceId ?? null,
		p_renewal_status: filters.renewalStatus ?? null,
		p_today: today,
		p_include_earlier: filters.includeEarlier ?? true,
		p_limit: pageSize,
		p_offset: offset,
		p_no_date_offset: (noDatePage - 1) * pageSize
	});

	if (error) {
		return { data: null, error };
	}

	const parsed = data as unknown as RenewalWorklistResult | null;
	return {
		data: parsed ?? { datedRows: [], datedTotal: 0, noRenewalDateRows: [], noRenewalDateTotal: 0 },
		error: null
	};
}

export async function printRenewals(
	db: DbClient,
	filters: RenewalPrintFilters,
	today: string
): Promise<{
	data: AuthorizationPrintResult | null;
	error: PostgrestError | null;
	countMismatch?: boolean;
}> {
	const { data, error } = await db.rpc('print_authorization_renewals', {
		p_month_start: filters.monthStart,
		p_next_month_start: filters.nextMonthStart,
		p_facility_id: filters.facilityId ?? null,
		p_insurance_id: filters.insuranceId ?? null,
		p_renewal_status: filters.renewalStatus ?? null,
		p_today: today,
		p_include_earlier: filters.includeEarlier ?? true
	});

	if (error) {
		return { data: null, error };
	}

	if (!data || typeof data !== 'object' || Array.isArray(data)) {
		return { data: null, error: null, countMismatch: true };
	}

	const raw = data as Record<string, unknown>;
	const rows = raw.rows;
	const count = raw.count;
	if (
		!Array.isArray(rows) ||
		typeof count !== 'number' ||
		!Number.isSafeInteger(count) ||
		count < 0 ||
		rows.length !== count
	) {
		return { data: null, error: null, countMismatch: true };
	}

	return {
		data: {
			rows: rows as AuthorizationPrintItem[],
			count
		},
		error: null
	};
}

// ---------------------------------------------------------------------------
// Protected mutation operations
// ---------------------------------------------------------------------------

function handleMutationRpcResult(
	data: unknown,
	error: PostgrestError | null
): { data: number | null; error: PostgrestError | null } {
	if (error) {
		if (isTaggedAuditWriteFailure(error)) {
			recordAuditFailure(error, { fromDbResponse: true });
		}
		return { data: null, error };
	}
	return { data: typeof data === 'number' ? data : null, error: null };
}

export async function createAuthorization(
	db: DbClient,
	input: {
		patient: PatientSelection;
		fields: AuthorizationMutationFields;
	},
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const p_patient_id = input.patient.mode === 'existing' ? input.patient.patientId : null;
	const p_new_patient =
		input.patient.mode === 'new'
			? toNewPatientJson({
					first_name: input.patient.firstName,
					last_name: input.patient.lastName,
					date_of_birth: input.patient.dateOfBirth
				})
			: null;

	const { data, error } = await db.rpc('create_authorization', {
		p_patient_id,
		p_new_patient,
		p_fields: toFieldsJson(input.fields),
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}

export async function updateAuthorization(
	db: DbClient,
	input: VersionedAuthorization & {
		fields: Partial<AuthorizationMutationFields>;
	},
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('update_authorization', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		p_fields: Object.fromEntries(
			Object.entries(input.fields).filter(([, value]) => value !== undefined)
		),
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}

export async function correctAuthorization(
	db: DbClient,
	input: VersionedAuthorization & {
		fields: AuthorizationCorrectionFields;
	},
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('update_authorization', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		p_fields: toCorrectionJson(input.fields),
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}

export async function setAuthorizationClosed(
	db: DbClient,
	input: VersionedAuthorization & { closed: boolean },
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('set_authorization_closed', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		p_closed: input.closed,
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}

export async function deleteAuthorization(
	db: DbClient,
	input: VersionedAuthorization,
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('delete_authorization', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}

export async function requestAuthorizationRenewal(
	db: DbClient,
	input: VersionedAuthorization,
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('request_authorization_renewal', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}

export async function undoAuthorizationRequest(
	db: DbClient,
	input: VersionedAuthorization,
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('undo_authorization_request', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}

export async function receiveAuthorizationRenewal(
	db: DbClient,
	input: VersionedAuthorization & {
		fields: AuthorizationMutationFields;
	},
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('receive_authorization_renewal', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		p_fields: toFieldsJson(input.fields),
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}

export async function resetAuthorizationRenewalToRequested(
	db: DbClient,
	input: VersionedAuthorization,
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('reset_authorization_renewal_to_requested', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		...auditArgs(auditContext)
	});

	return handleMutationRpcResult(data, error);
}
