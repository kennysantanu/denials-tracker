import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import { getServerSupabaseUrl } from '$lib/server/supabaseUrl';
import type { Database } from '$lib/supabase';
import type { EventContext } from './auditContext';
import { writeAuditEvent } from './eventWriter';

let auditClient: SupabaseClient<Database> | null = null;

/**
 * Legacy helper retained for `/signin` rate-limit lookup until PR 2b moves
 * login throttling into its own store.
 */
export function resolveClientIp(request: Request, getClientAddress?: () => string): string | null {
	if (getClientAddress) {
		try {
			const address = getClientAddress();
			if (address) return address;
		} catch {
			// Fall through to header-based resolution.
		}
	}
	return (
		request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
		request.headers.get('x-real-ip')
	);
}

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
 * Non-blocking audit log writer. Failures are logged to console but never break user flows.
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
		console.error('[audit] Failed to write audit log entry:', err);
	});
}
