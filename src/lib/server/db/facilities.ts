import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import type { AuthorizationAuditContext, FacilityRow } from '$lib/authorization/types';
import type { Database } from '$lib/supabase';
import {
	AUDIT_WRITE_FAILED_MESSAGE,
	isTaggedAuditWriteFailure,
	recordAuditFailure
} from '$lib/server/auditHealth';

export type DbClient = SupabaseClient<Database>;

export type FacilityAuditContext = Pick<AuthorizationAuditContext, 'ipAddress' | 'userAgent'>;

export interface CreateFacilityInput {
	name: string;
}

export interface RenameFacilityInput {
	id: number;
	expectedUpdatedAt: string;
	name: string;
}

export interface FacilityMappedError {
	status: 400 | 401 | 403 | 404 | 409 | 500;
	code: string;
	message: string;
	field?: string;
}

const VALIDATION_FIELD_SET = new Set(['id', 'expected_updated_at', 'name']);

const CONFLICT_MESSAGES: Record<string, string> = {
	duplicate_name: 'A facility with this name already exists.',
	stale_record: 'This facility was modified by another user. Refresh and try again.'
};

/**
 * Translates a PostgREST / PostgreSQL facility RPC error into a sanitized HTTP status
 * and user-safe message without exposing raw database internals.
 */
export function mapFacilityRpcError(error: PostgrestError): FacilityMappedError {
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
			message: 'You do not have permission to manage facilities.'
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
			message: error.message || 'Invalid facility details.'
		};
	}

	if (error.code === 'P0002') {
		return {
			status: 404,
			code: 'not_found',
			message: 'Facility not found.'
		};
	}

	if (error.code === '23505') {
		return {
			status: 409,
			code: 'duplicate_name',
			field: 'name',
			message: CONFLICT_MESSAGES.duplicate_name
		};
	}

	if (error.code === 'P0001' && error.hint === 'conflict') {
		const detail = typeof error.details === 'string' ? error.details : 'conflict';
		return {
			status: 409,
			code: detail,
			field: detail === 'duplicate_name' ? 'name' : undefined,
			message:
				CONFLICT_MESSAGES[detail] ?? 'Conflict while updating facility. Refresh and try again.'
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
		message: 'An unexpected error occurred while saving the facility.'
	};
}

function compareFacilitiesAlphabetically(a: FacilityRow, b: FacilityRow): number {
	const caseInsensitive = a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
	if (caseInsensitive !== 0) return caseInsensitive;
	const exact = a.name.localeCompare(b.name, 'en');
	if (exact !== 0) return exact;
	return a.id - b.id;
}

function auditArgs(auditContext: FacilityAuditContext) {
	return {
		p_ip_address: auditContext.ipAddress ?? null,
		p_user_agent: auditContext.userAgent ?? null
	};
}

const FACILITIES_PAGE_SIZE = 1000;

/**
 * Loads facilities visible under the caller's RLS policy in deterministic alphabetical order.
 * Pages through PostgREST ranges until a page returns fewer rows than the page size so
 * large facility lists are not silently truncated.
 */
export async function getFacilities(
	db: DbClient
): Promise<{ data: FacilityRow[] | null; error: PostgrestError | null }> {
	const byId = new Map<number, FacilityRow>();

	for (let page = 0; ; page += 1) {
		const from = page * FACILITIES_PAGE_SIZE;
		const to = from + FACILITIES_PAGE_SIZE - 1;
		const { data, error } = await db
			.from('facilities')
			.select('id, name, created_at, updated_at')
			.order('name', { ascending: true })
			.order('id', { ascending: true })
			.range(from, to);

		if (error) {
			return { data: null, error };
		}

		const batch = data ?? [];
		for (const row of batch) {
			byId.set(row.id, row);
		}
		if (batch.length < FACILITIES_PAGE_SIZE) {
			break;
		}
	}

	const sorted = Array.from(byId.values()).sort(compareFacilitiesAlphabetically);
	return { data: sorted, error: null };
}

function handleFacilityMutationResult(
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

/**
 * Creates a managed dialysis facility through the protected RPC with server audit context.
 */
export async function createFacility(
	db: DbClient,
	input: CreateFacilityInput,
	auditContext: FacilityAuditContext
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('create_facility', {
		p_name: input.name,
		...auditArgs(auditContext)
	});

	return handleFacilityMutationResult(data, error);
}

/**
 * Renames a managed dialysis facility with optimistic concurrency and server audit context.
 */
export async function renameFacility(
	db: DbClient,
	input: RenameFacilityInput,
	auditContext: FacilityAuditContext
): Promise<{ data: number | null; error: PostgrestError | null }> {
	const { data, error } = await db.rpc('rename_facility', {
		p_id: input.id,
		p_expected_updated_at: input.expectedUpdatedAt,
		p_name: input.name,
		...auditArgs(auditContext)
	});

	return handleFacilityMutationResult(data, error);
}
