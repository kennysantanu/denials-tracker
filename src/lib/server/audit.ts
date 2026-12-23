import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import { getServerSupabaseUrl } from '$lib/server/supabaseUrl';
import type { Database } from '$lib/supabase';
import type { EventContext } from './auditContext';
import { recordAuditFailure } from './auditHealth';
import { writeAuditEvent } from './eventWriter';

export { recordAuditFailure };

let auditClient: SupabaseClient<Database> | null = null;

/**
 * Legacy helper retained for `/signin` rate-limit lookup until PR 2b moves
 * login throttling into its own store.
 */
export function getAuditSupabaseClient(
	fallbackClient: SupabaseClient<Database>
): SupabaseClient<Database> {
	if (!env.SUPABASE_SERVICE_ROLE_KEY) return fallbackClient;

	if (!auditClient) {
		auditClient = createClient<Database>(getServerSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY, {
			auth: { persistSession: false, autoRefreshToken: false }
		});
	}

	return auditClient;
}

/**
 * Non-blocking audit log writer. Failures are counted and reported without breaking user flows.
 */
export function logAudit(
	context: EventContext,
	action: string,
	resourceType: string,
	resourceId?: string | null,
	details?: Record<string, unknown> | null
): void {
	writeAuditEvent(context, {
		action,
		resourceType,
		resourceId,
		details
	}).catch((err) => {
		recordAuditFailure(err);
	});
}
