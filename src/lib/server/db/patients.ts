import type { SupabaseClient, PostgrestError } from '@supabase/supabase-js';
import { isValidIsoDate } from '$lib/authorization/dates';
import type { Database } from '$lib/supabase';

type PatientsRow = Database['public']['Tables']['patients']['Row'];
type PatientsInsert = Database['public']['Tables']['patients']['Insert'];
type PatientsUpdate = Database['public']['Tables']['patients']['Update'];
export type PatientListRow = Omit<PatientsRow, 'oa_pid'>;

export interface PatientOption {
	id: number;
	first_name: string;
	last_name: string;
	date_of_birth: string | null;
}

export interface PatientOptionQuery {
	firstName?: string;
	lastName?: string;
	dateOfBirth?: string;
}

export interface PatientOptionResult {
	patients: PatientOption[];
	truncated: boolean;
}

const PATIENT_OPTION_COLUMNS = 'id, first_name, last_name, date_of_birth' as const;
export const DEFAULT_PATIENT_OPTION_LIMIT = 15;
export const MAX_PATIENT_OPTION_LIMIT = 25;

function escapeIlikePattern(value: string): string {
	return value.replace(/[\\%_]/g, '\\$&');
}

export function hasMeaningfulPatientLookup(query: PatientOptionQuery): boolean {
	const first = (query.firstName ?? '').trim();
	const last = (query.lastName ?? '').trim();
	const dob = (query.dateOfBirth ?? '').trim();

	if (dob.length > 0 && isValidIsoDate(dob)) return true;
	if (first.length >= 2 || last.length >= 2) return true;
	if (first.length >= 1 && last.length >= 1) return true;
	return false;
}

export async function searchPatientOptions(
	db: SupabaseClient<Database>,
	query: PatientOptionQuery,
	options: { limit?: number } = {}
): Promise<{ data: PatientOptionResult | null; error: PostgrestError | null }> {
	const firstName = (query.firstName ?? '').trim();
	const lastName = (query.lastName ?? '').trim();
	const dateOfBirth = (query.dateOfBirth ?? '').trim();

	if (!hasMeaningfulPatientLookup({ firstName, lastName, dateOfBirth })) {
		return {
			data: { patients: [], truncated: false },
			error: null
		};
	}

	if (dateOfBirth.length > 0 && !isValidIsoDate(dateOfBirth)) {
		return {
			data: { patients: [], truncated: false },
			error: null
		};
	}

	const limit = Math.min(
		MAX_PATIENT_OPTION_LIMIT,
		Math.max(1, options.limit ?? DEFAULT_PATIENT_OPTION_LIMIT)
	);

	let builder = db.from('patients').select(PATIENT_OPTION_COLUMNS).eq('is_active', true);

	if (firstName.length > 0) {
		builder = builder.ilike('first_name', `%${escapeIlikePattern(firstName)}%`);
	}
	if (lastName.length > 0) {
		builder = builder.ilike('last_name', `%${escapeIlikePattern(lastName)}%`);
	}
	if (dateOfBirth.length > 0) {
		builder = builder.eq('date_of_birth', dateOfBirth);
	}

	const { data, error } = await builder
		.order('last_name', { ascending: true })
		.order('first_name', { ascending: true })
		.order('id', { ascending: true })
		.limit(limit + 1);

	if (error) {
		return { data: null, error };
	}

	const rows = (data ?? []) as PatientOption[];
	const truncated = rows.length > limit;
	return {
		data: {
			patients: truncated ? rows.slice(0, limit) : rows,
			truncated
		},
		error: null
	};
}

const PATIENT_LIST_COLUMNS =
	'id, first_name, last_name, date_of_birth, note, is_active, created_at, updated_at' as const;

export function normalizeOfficeAllyPid(value: string | null | undefined): string | null {
	return value?.trim() || null;
}

export async function getPatients(
	supabase: SupabaseClient<Database>,
	includeInactive: boolean = false
): Promise<{ data: PatientsRow[] | null; error: PostgrestError | null }> {
	let query = supabase.from('patients').select('*');
	if (!includeInactive) {
		query = query.eq('is_active', true);
	}
	return query.order('last_name').order('first_name');
}

export interface PatientListParams {
	page?: number;
	pageSize?: number;
	search?: string;
	sortBy?: 'last_name' | 'first_name' | 'date_of_birth' | 'created_at';
	sortDir?: 'asc' | 'desc';
	includeInactive?: boolean;
}

export interface PatientListResult {
	patients: PatientListRow[];
	total: number;
}

/** Converts MM/DD/YYYY user input to an ISO YYYY-MM-DD date string for exact matching. */
function toIsoDate(input: string): string | null {
	const m = input.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
	if (m) {
		const [, mo, d, y] = m;
		return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
	}
	// Also accept YYYY-MM-DD directly
	if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return input;
	return null;
}

export async function getPatientsPaginated(
	supabase: SupabaseClient<Database>,
	params: PatientListParams = {}
): Promise<{ data: PatientListResult | null; error: PostgrestError | null }> {
	const {
		page = 1,
		pageSize = 25,
		search,
		sortBy = 'last_name',
		sortDir = 'asc',
		includeInactive = false
	} = params;

	const from = (page - 1) * pageSize;
	const to = from + pageSize - 1;

	let query = supabase.from('patients').select(PATIENT_LIST_COLUMNS, { count: 'exact' });

	if (!includeInactive) {
		query = query.eq('is_active', true);
	}

	if (search && search.trim()) {
		// Strip characters that have special meaning in PostgREST's or() filter syntax
		// (comma = clause separator, parens = grouping). Leaving them in breaks the parser.
		const q = search
			.trim()
			.replace(/[,()\s]+/g, ' ')
			.trim();
		if (q) {
			const isoDate = toIsoDate(q);
			const parts = [`last_name.ilike.%${q}%`, `first_name.ilike.%${q}%`];
			if (isoDate) {
				parts.push(`date_of_birth.eq.${isoDate}`);
			}
			query = query.or(parts.join(','));
		}
	}

	const secondarySort = sortBy === 'last_name' ? 'first_name' : 'last_name';
	query = query
		.order(sortBy, { ascending: sortDir === 'asc' })
		.order(secondarySort, { ascending: true })
		.range(from, to);

	const { data, error, count } = await query;

	if (error) {
		return { data: null, error };
	}

	return {
		data: { patients: data ?? [], total: count ?? 0 },
		error: null
	};
}

export async function getPatientById(
	supabase: SupabaseClient<Database>,
	id: number
): Promise<{ data: PatientsRow | null; error: PostgrestError | null }> {
	return supabase.from('patients').select('*').eq('id', id).single();
}

export async function createPatient(
	supabase: SupabaseClient<Database>,
	data: PatientsInsert
): Promise<{ data: PatientsRow | null; error: PostgrestError | null }> {
	return supabase.from('patients').insert(data).select().single();
}

export async function updatePatient(
	supabase: SupabaseClient<Database>,
	id: number,
	data: PatientsUpdate
): Promise<{ data: PatientsRow | null; error: PostgrestError | null }> {
	return supabase.from('patients').update(data).eq('id', id).select().single();
}

export async function deletePatient(
	supabase: SupabaseClient<Database>,
	id: number
): Promise<{ data: null; error: PostgrestError | null }> {
	return supabase.from('patients').delete().eq('id', id);
}
