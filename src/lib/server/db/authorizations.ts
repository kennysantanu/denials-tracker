import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type {
	AuthorizationAuditContext,
	AuthorizationCorrectionFields,
	AuthorizationDetailProjection,
	AuthorizationHistoryItem,
	AuthorizationListItem,
	AuthorizationMutationFields,
	AuthorizationPageResult,
	AuthorizationPrintItem,
	AuthorizationPrintResult,
	AuthorizationRenewalItem,
	AuthorizationSearchFilters,
	NewPatientFields,
	PatientSelection,
	RenewalPrintFilters,
	RenewalWorklistFilters,
	VersionedAuthorization
} from '$lib/authorization/types';
import type { Database, Json } from '$lib/supabase';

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
	'successor_id',
	'successor_expected_updated_at',
	'status',
	'progress',
	'month',
	'today',
	'limit',
	'offset'
]);

const CONFLICT_MESSAGES: Record<string, string> = {
	stale_record: 'This authorization changed since you opened it. Refresh and try again.',
	stale_successor: 'The renewal successor changed since you opened it. Refresh and try again.',
	archived_patient: 'This action is not allowed for an archived patient.',
	already_closed: 'This authorization is already closed.',
	already_open: 'This authorization is already open.',
	received_predecessor:
		'This authorization has a received renewal. Undo the receipt before changing its status.',
	has_live_successor: 'This authorization already has a live renewal successor.',
	duplicate_successor:
		'A renewal has already been recorded for this authorization. Refresh to view it.',
	linked_successor: 'Remove a linked renewal successor using Undo receipt on its predecessor.',
	incomplete_predecessor:
		'The authorization must have an authorization number, approved quantity, start date, end date, and renewal date before receiving a renewal.',
	successor_missing: 'The linked renewal successor could not be found. Refresh and try again.',
	successor_mismatch:
		'The submitted successor does not match the current live renewal. Refresh and try again.',
	successor_received: 'Reverse the later renewal receipt before undoing this receipt.',
	successor_has_successor: 'Reverse the later renewal receipt before undoing this receipt.',
	successor_requested: 'Undo the successor renewal request before reversing this receipt.',
	successor_closed: 'Reopen the closed successor before reversing this receipt.',
	invalid_transition: 'This authorization cannot perform that action in its current state.'
};

/**
 * Translates a PostgREST / PostgreSQL RPC error into a sanitized HTTP status
 * and user-safe message without exposing raw database internals or PHI.
 */
export function mapAuthorizationRpcError(error: PostgrestError): AuthorizationMappedError {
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

	if (error.code === '23505') {
		return {
			status: 409,
			code: 'duplicate_successor',
			message: CONFLICT_MESSAGES.duplicate_successor
		};
	}

	if (error.code === 'P0001' && error.hint === 'conflict') {
		const detail = typeof error.details === 'string' ? error.details : 'conflict';
		return {
			status: 409,
			code: detail,
			message:
				CONFLICT_MESSAGES[detail] ?? 'Conflict while updating authorization. Refresh and try again.'
		};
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
		p_closed: filters.closed === undefined ? 'open' : filters.closed,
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

export async function getAuthorizationHistory(
	db: DbClient,
	patientId: number,
	today: string,
	options: { page?: number; pageSize?: number } = {}
): Promise<{
	data: AuthorizationPageResult<AuthorizationHistoryItem> | null;
	error: PostgrestError | null;
}> {
	const page = Math.max(1, options.page ?? 1);
	const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 100));
	const offset = (page - 1) * pageSize;

	const { data, error } = await db.rpc('search_authorizations', {
		p_search: null,
		p_patient_id: patientId,
		p_facility_id: null,
		p_insurance_id: null,
		p_closed: 'all',
		p_status: null,
		p_progress: null,
		p_renew_from: null,
		p_renew_before: null,
		p_today: today,
		p_limit: pageSize,
		p_offset: offset
	});

	if (error) {
		return { data: null, error };
	}

	const parsed = data as unknown as AuthorizationPageResult<AuthorizationHistoryItem> | null;
	return {
		data: parsed ?? { rows: [], total: 0 },
		error: null
	};
}

export async function listRenewals(
	db: DbClient,
	filters: RenewalWorklistFilters,
	today: string
): Promise<{
	data: AuthorizationPageResult<AuthorizationRenewalItem> | null;
	error: PostgrestError | null;
}> {
	const page = Math.max(1, filters.page ?? 1);
	const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
	const offset = (page - 1) * pageSize;

	const { data, error } = await db.rpc('list_authorization_renewals', {
		p_month_start: filters.monthStart,
		p_next_month_start: filters.nextMonthStart,
		p_facility_id: filters.facilityId ?? null,
		p_insurance_id: filters.insuranceId ?? null,
		p_progress: filters.progress ?? null,
		p_status: filters.status ?? null,
		p_today: today,
		p_include_earlier: filters.includeEarlier ?? true,
		p_limit: pageSize,
		p_offset: offset
	});

	if (error) {
		return { data: null, error };
	}

	const parsed = data as unknown as AuthorizationPageResult<AuthorizationRenewalItem> | null;
	return {
		data: parsed ?? { rows: [], total: 0 },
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
		p_progress: filters.progress ?? null,
		p_status: filters.status ?? null,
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

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
}

export async function updateAuthorization(
	db: DbClient,
	input: VersionedAuthorization & {
		fields: AuthorizationMutationFields;
	},
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('update_authorization', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		p_fields: toFieldsJson(input.fields),
		...auditArgs(auditContext)
	});

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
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

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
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

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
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

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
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

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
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

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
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

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
}

export async function undoAuthorizationReceipt(
	db: DbClient,
	input: VersionedAuthorization & {
		successorId: number;
		successorExpectedUpdatedAt: string;
	},
	auditContext: Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('undo_authorization_receipt', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		p_successor_id: input.successorId,
		p_successor_expected_updated_at: input.successorExpectedUpdatedAt,
		...auditArgs(auditContext)
	});

	if (error) return { data: null, error };
	return { data: typeof data === 'number' ? data : null, error: null };
}
