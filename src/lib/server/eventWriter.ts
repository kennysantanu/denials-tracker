import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import { getServerSupabaseUrl } from '$lib/server/supabaseUrl';
import type { Database, Json } from '$lib/supabase';
import { normalizeClientIp, type EventContext } from './auditContext';
import type { PermissionSource } from './authz';

export interface AuditEventPayload {
	action: string;
	resourceType: string;
	resourceId?: string | null;
	details?: Record<string, unknown> | null;
}

export interface AppEventPayload {
	eventName: string;
	featureArea: string;
	outcome: 'success' | 'denied' | 'failed';
	actorRoleIds?: number[] | null;
	permissionKey?: string | null;
	permissionSource?: PermissionSource | null;
	resourceType?: string | null;
	resourceId?: string | null;
	subjectPatientId?: number | null;
	subjectDenialId?: number | null;
	sessionId?: string | null;
	durationMs?: number | null;
	count?: number | null;
	metadata?: Record<string, unknown> | null;
}

let cachedServiceClient: SupabaseClient<Database> | null = null;

/**
 * Returns a dedicated service-role Supabase client for trusted event writes.
 * Never falls back to a request-scoped client.
 */
export function getEventWriterClient(): SupabaseClient<Database> {
	const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
	if (!serviceRoleKey) {
		throw new Error(
			'Missing required environment variable SUPABASE_SERVICE_ROLE_KEY for trusted event writes'
		);
	}

	if (!cachedServiceClient) {
		cachedServiceClient = createClient<Database>(getServerSupabaseUrl(), serviceRoleKey, {
			auth: {
				persistSession: false,
				autoRefreshToken: false,
				detectSessionInUrl: false
			}
		});
	}

	return cachedServiceClient;
}

/**
 * Test-only helper to clear the cached service-role client between unit tests.
 */
export function resetEventWriterClient(): void {
	cachedServiceClient = null;
}

export async function writeAuditEvent(
	context: EventContext,
	payload: AuditEventPayload,
	client?: SupabaseClient<Database>
): Promise<void> {
	const writerClient = client ?? getEventWriterClient();

	const rpcPayload: Record<string, Json> = {
		action: payload.action,
		resource_type: payload.resourceType,
		resource_id: payload.resourceId ?? null,
		details: (payload.details as Json) ?? null
	};

	const { error } = await writerClient.rpc('write_event', {
		p_stream: 'audit',
		p_actor_ref: context.actorRef ?? null,
		p_request_id: context.requestId ?? null,
		p_ip: normalizeClientIp(context.ipAddress),
		// Client controls User-Agent, so never persist it through the generic writer;
		// PHI must not enter audit rows this way.
		p_user_agent: null,
		p_payload: rpcPayload
	});

	if (error) {
		throw error;
	}
}

export async function writeAppEvent(
	context: EventContext,
	payload: AppEventPayload,
	client?: SupabaseClient<Database>
): Promise<void> {
	const writerClient = client ?? getEventWriterClient();

	const rpcPayload: Record<string, Json> = {
		event_name: payload.eventName,
		feature_area: payload.featureArea,
		outcome: payload.outcome,
		actor_role_ids: payload.actorRoleIds ?? [],
		permission_key: payload.permissionKey ?? null,
		permission_source: payload.permissionSource ?? 'system',
		resource_type: payload.resourceType ?? null,
		resource_id: payload.resourceId ?? null,
		subject_patient_id: payload.subjectPatientId ?? null,
		subject_denial_id: payload.subjectDenialId ?? null,
		session_id: payload.sessionId ?? null,
		duration_ms: payload.durationMs ?? null,
		count: payload.count ?? null,
		metadata: (payload.metadata as Json) ?? {}
	};

	const { error } = await writerClient.rpc('write_event', {
		p_stream: 'app',
		p_actor_ref: context.actorRef ?? null,
		p_request_id: context.requestId ?? null,
		p_ip: normalizeClientIp(context.ipAddress),
		// Client controls User-Agent, so never persist it through the generic writer;
		// PHI must not enter event rows this way.
		p_user_agent: null,
		p_payload: rpcPayload
	});

	if (error) {
		throw error;
	}
}
