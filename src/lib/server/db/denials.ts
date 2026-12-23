import { createClient, type SupabaseClient, type PostgrestError } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import { getServerSupabaseUrl } from '$lib/server/supabaseUrl';
import type { Database } from '$lib/supabase';
import { isTaggedAuditWriteFailure, recordAuditFailure } from '$lib/server/auditHealth';

type DenialsRow = Database['public']['Tables']['denials']['Row'];
type DenialsInsert = Database['public']['Tables']['denials']['Insert'];
type DenialsUpdate = Database['public']['Tables']['denials']['Update'];

export async function getDenialsByPatient(
	supabase: SupabaseClient<Database>,
	patientId: number
): Promise<{ data: DenialsRow[] | null; error: PostgrestError | null }> {
	return supabase
		.from('denials')
		.select('*')
		.eq('patient_id', patientId)
		.order('service_start_date', { ascending: false });
}

export async function findExactDenialByServiceDates(
	supabase: SupabaseClient<Database>,
	patientId: number,
	serviceStartDate: string,
	serviceEndDate: string | null
) {
	let query = supabase
		.from('denials')
		.select('id')
		.eq('patient_id', patientId)
		.eq('service_start_date', serviceStartDate);

	query = serviceEndDate
		? query.eq('service_end_date', serviceEndDate)
		: query.is('service_end_date', null);

	return query.limit(1).maybeSingle();
}

export async function createDenial(
	supabase: SupabaseClient<Database>,
	data: DenialsInsert,
	insuranceIds?: number[],
	labelIds?: number[]
): Promise<{ data: DenialsRow | null; error: PostgrestError | null }> {
	const { data: denial, error } = await supabase.from('denials').insert(data).select().single();

	if (error || !denial) {
		return { data: null, error };
	}

	if (insuranceIds?.length) {
		const { error: insError } = await supabase.from('denials_insurances').insert(
			insuranceIds.map((insurance_id) => ({
				denial_id: denial.id,
				insurance_id
			}))
		);
		if (insError) {
			return { data: denial, error: insError };
		}
	}

	if (labelIds?.length) {
		const { error: lblError } = await supabase.from('denials_labels').insert(
			labelIds.map((label_id) => ({
				denial_id: denial.id,
				label_id
			}))
		);
		if (lblError) {
			return { data: denial, error: lblError };
		}
	}

	return { data: denial, error: null };
}

export async function updateDenial(
	supabase: SupabaseClient<Database>,
	id: number,
	data: DenialsUpdate,
	insuranceIds?: number[],
	labelIds?: number[]
): Promise<{ data: DenialsRow | null; error: PostgrestError | null }> {
	const { data: denial, error } = await supabase
		.from('denials')
		.update(data)
		.eq('id', id)
		.select()
		.single();

	if (error || !denial) {
		return { data: null, error };
	}

	if (insuranceIds !== undefined) {
		const { error: delInsError } = await supabase
			.from('denials_insurances')
			.delete()
			.eq('denial_id', id);
		if (delInsError) {
			return { data: denial, error: delInsError };
		}

		if (insuranceIds.length) {
			const { error: insError } = await supabase.from('denials_insurances').insert(
				insuranceIds.map((insurance_id) => ({
					denial_id: id,
					insurance_id
				}))
			);
			if (insError) {
				return { data: denial, error: insError };
			}
		}
	}

	if (labelIds !== undefined) {
		// Atomic replace under denials FOR UPDATE; keeps Paid when closed+paid.
		const { error: lblError } = await supabase.rpc('replace_denial_labels', {
			p_denial_id: id,
			p_label_ids: labelIds
		});
		if (lblError) {
			return { data: denial, error: lblError };
		}
	}

	return { data: denial, error: null };
}

export async function deleteDenial(
	supabase: SupabaseClient<Database>,
	id: number
): Promise<{ data: null; error: PostgrestError | null }> {
	const { error: insError } = await supabase
		.from('denials_insurances')
		.delete()
		.eq('denial_id', id);
	if (insError) {
		return { data: null, error: insError };
	}

	const { error: lblError } = await supabase.from('denials_labels').delete().eq('denial_id', id);
	if (lblError) {
		return { data: null, error: lblError };
	}

	return supabase.from('denials').delete().eq('id', id);
}

export type CloseDenialAsPaidFailureCode =
	| 'already_closed'
	| 'paid_label_missing'
	| 'paid_label_ambiguous'
	| 'denial_not_found';

export type CloseDenialAsPaidRpcResult =
	| {
			ok: true;
			denial_id: number;
			note_id: number;
			paid_label_id: number;
			paid_amount: number;
			request_id: string;
	  }
	| {
			ok: false;
			code: CloseDenialAsPaidFailureCode;
	  };

export async function closeDenialAsPaid(
	supabase: SupabaseClient<Database>,
	params: {
		patientId: number;
		denialId: number;
		paidAmount: number;
		note?: string | null;
		ipAddress?: string | null;
		userAgent?: string | null;
	}
): Promise<{ data: CloseDenialAsPaidRpcResult | null; error: PostgrestError | null }> {
	const { data, error } = await supabase.rpc('close_denial_as_paid', {
		p_patient_id: params.patientId,
		p_denial_id: params.denialId,
		p_paid_amount: params.paidAmount,
		p_note: params.note ?? undefined,
		p_ip_address: params.ipAddress === null ? '' : params.ipAddress,
		p_user_agent: params.userAgent === null ? '' : params.userAgent
	});

	if (error) {
		if (isTaggedAuditWriteFailure(error)) {
			recordAuditFailure(error, { fromDbResponse: true });
		}
		return { data: null, error };
	}

	return {
		data: (data as CloseDenialAsPaidRpcResult | null) ?? null,
		error: null
	};
}

export function getDenialReopenClient(): SupabaseClient<Database> {
	const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
	if (!serviceRoleKey) {
		throw new Error(
			'Missing required environment variable SUPABASE_SERVICE_ROLE_KEY for denial reopen'
		);
	}

	return createClient<Database>(getServerSupabaseUrl(), serviceRoleKey, {
		auth: {
			persistSession: false,
			autoRefreshToken: false,
			detectSessionInUrl: false
		}
	});
}

export async function reopenClosedDenial(
	supabase: SupabaseClient<Database>,
	params: { patientId: number; denialId: number }
): Promise<{
	data: Pick<DenialsRow, 'id' | 'paid_amount'> | null;
	error: PostgrestError | null;
}> {
	const { data, error } = await supabase
		.from('denials')
		.update({ is_closed: false })
		.eq('id', params.denialId)
		.eq('patient_id', params.patientId)
		.eq('is_closed', true)
		.select('id, paid_amount');

	if (error) {
		return { data: null, error };
	}

	return { data: data?.[0] ?? null, error: null };
}
