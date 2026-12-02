import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase';

export interface AuditLogFilters {
	userId?: string;
	action?: string;
	resourceType?: string;
	startDate?: string;
	endDate?: string;
}

export interface GetAuditLogsParams {
	page?: number;
	pageSize?: number;
	filters?: AuditLogFilters;
}

const AUDIT_LOG_COLUMNS =
	'id, created_at, user_id, actor_ref, request_id, action, resource_type, resource_id, ip_address, user_agent, details';

export async function getAuditLogs(
	supabase: SupabaseClient<Database>,
	params: GetAuditLogsParams = {}
) {
	const { page = 1, pageSize = 25, filters } = params;
	const from = (page - 1) * pageSize;
	const to = from + pageSize - 1;

	let query = supabase
		.from('audit_log')
		.select(AUDIT_LOG_COLUMNS, { count: 'exact' })
		.order('created_at', { ascending: false })
		.range(from, to);

	if (filters?.userId) {
		query = query.eq('user_id', filters.userId);
	}
	if (filters?.action) {
		query = query.eq('action', filters.action);
	}
	if (filters?.resourceType) {
		query = query.eq('resource_type', filters.resourceType);
	}
	if (filters?.startDate) {
		query = query.gte('created_at', filters.startDate);
	}
	if (filters?.endDate) {
		query = query.lte('created_at', filters.endDate);
	}

	const { data, count, error } = await query;
	return { data, count, error };
}
