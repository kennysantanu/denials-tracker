import type { RequestEvent } from '@sveltejs/kit';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthorizationAuditContext } from '$lib/authorization/types';
import type { Database } from '$lib/supabase';
import { logAudit } from './audit';
import { buildEventContext, normalizeClientIp } from './auditContext';
import { getEventWriterClient } from './eventWriter';

export type { AuthorizationAuditContext };

export const MAX_USER_AGENT_LENGTH = 512;

export interface AuthorizationReadAuditDetails {
	endpoint: string;
	resultCount: number;
}

/**
 * Trims and caps a server-read User-Agent header value at 512 characters.
 */
export function normalizeUserAgent(value: string | null | undefined): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (trimmed.length === 0) return null;
	return trimmed.slice(0, MAX_USER_AGENT_LENGTH);
}

/**
 * Resolves tracker audit context strictly from server request metadata
 * (`event.locals` and `event.request.headers`), never from form inputs.
 */
export async function resolveAuthorizationAuditContext(
	event: Pick<RequestEvent, 'locals' | 'request'>,
	actorId?: string | null
): Promise<AuthorizationAuditContext> {
	let resolvedActorId = actorId ?? null;
	if (resolvedActorId === null) {
		const user = await event.locals.getUser();
		resolvedActorId = user?.id ?? null;
	}

	const baseContext = buildEventContext(event.locals, resolvedActorId);
	const ipAddress = normalizeClientIp(baseContext.ipAddress);
	const userAgent = normalizeUserAgent(event.request.headers.get('user-agent'));

	return {
		actorId: resolvedActorId,
		requestId: baseContext.requestId,
		ipAddress,
		userAgent
	};
}

/**
 * Non-blocking read audit for dialysis authorization views.
 * Uses the standard `logAudit` writer when a validated client IP is available,
 * falls back to the trusted `write_event` RPC with a validated User-Agent when
 * IP is unavailable, and logs a sanitized diagnostic without writing when both
 * context fields are missing.
 */
export async function logAuthorizationReadAudit(
	event: Pick<RequestEvent, 'locals' | 'request'>,
	actorId: string | null,
	details: AuthorizationReadAuditDetails,
	resourceId?: string | null,
	writerClient?: SupabaseClient<Database>
): Promise<void> {
	const context = await resolveAuthorizationAuditContext(event, actorId);
	const sanitizedDetails = {
		endpoint: details.endpoint,
		resultCount: details.resultCount
	};

	if (context.ipAddress) {
		logAudit(
			{
				actorRef: context.actorId,
				requestId: context.requestId,
				ipAddress: context.ipAddress
			},
			'view',
			'dialysis_authorization',
			resourceId ?? null,
			sanitizedDetails
		);
		return;
	}

	if (!context.userAgent) {
		console.error('[authorization-audit] Skipping read audit due to missing request context', {
			endpoint: details.endpoint
		});
		return;
	}

	try {
		const client = writerClient ?? getEventWriterClient();
		const { error } = await client.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: context.actorId,
			p_request_id: context.requestId,
			p_ip: null,
			p_user_agent: context.userAgent,
			p_payload: {
				action: 'view',
				resource_type: 'dialysis_authorization',
				resource_id: resourceId ?? null,
				details: sanitizedDetails
			}
		});

		if (error) {
			console.error('[authorization-audit] Failed to write fallback read audit', {
				endpoint: details.endpoint,
				code: error.code
			});
		}
	} catch (err) {
		console.error('[authorization-audit] Failed to write fallback read audit', {
			endpoint: details.endpoint,
			message: err instanceof Error ? err.message : 'unknown error'
		});
	}
}

/**
 * Non-blocking read audit for facility settings views (`view|facility`).
 * Uses `logAudit` when a validated client IP is available and falls back to
 * the trusted `write_event` RPC with User-Agent when IP is unavailable.
 */
export async function logFacilityReadAudit(
	event: Pick<RequestEvent, 'locals' | 'request'>,
	actorId: string | null,
	resultCount: number,
	writerClient?: SupabaseClient<Database>
): Promise<void> {
	const context = await resolveAuthorizationAuditContext(event, actorId);
	const sanitizedDetails = { resultCount };

	if (context.ipAddress) {
		logAudit(
			{
				actorRef: context.actorId,
				requestId: context.requestId,
				ipAddress: context.ipAddress
			},
			'view',
			'facility',
			null,
			sanitizedDetails
		);
		return;
	}

	if (!context.userAgent) {
		console.error('[facility-audit] Skipping read audit due to missing request context');
		return;
	}

	try {
		const client = writerClient ?? getEventWriterClient();
		const { error } = await client.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: context.actorId,
			p_request_id: context.requestId,
			p_ip: null,
			p_user_agent: context.userAgent,
			p_payload: {
				action: 'view',
				resource_type: 'facility',
				resource_id: null,
				details: sanitizedDetails
			}
		});

		if (error) {
			console.error('[facility-audit] Failed to write fallback read audit', {
				code: error.code
			});
		}
	} catch (err) {
		console.error('[facility-audit] Failed to write fallback read audit', {
			message: err instanceof Error ? err.message : 'unknown error'
		});
	}
}

/**
 * Non-blocking read audit for patient lookup actions (`view|patients`).
 * Excludes query strings and submitted PHI from audit details.
 */
export async function logPatientLookupAudit(
	event: Pick<RequestEvent, 'locals' | 'request'>,
	actorId: string | null,
	details: AuthorizationReadAuditDetails,
	writerClient?: SupabaseClient<Database>
): Promise<void> {
	const context = await resolveAuthorizationAuditContext(event, actorId);
	const sanitizedDetails = {
		endpoint: details.endpoint,
		resultCount: details.resultCount
	};

	if (context.ipAddress) {
		logAudit(
			{
				actorRef: context.actorId,
				requestId: context.requestId,
				ipAddress: context.ipAddress
			},
			'view',
			'patients',
			null,
			sanitizedDetails
		);
		return;
	}

	if (!context.userAgent) {
		console.error('[authorization-audit] Skipping patient lookup audit due to missing context', {
			endpoint: details.endpoint
		});
		return;
	}

	try {
		const client = writerClient ?? getEventWriterClient();
		const { error } = await client.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: context.actorId,
			p_request_id: context.requestId,
			p_ip: null,
			p_user_agent: context.userAgent,
			p_payload: {
				action: 'view',
				resource_type: 'patients',
				resource_id: null,
				details: sanitizedDetails
			}
		});

		if (error) {
			console.error('[authorization-audit] Failed to write fallback patient lookup audit', {
				endpoint: details.endpoint,
				code: error.code
			});
		}
	} catch (err) {
		console.error('[authorization-audit] Failed to write fallback patient lookup audit', {
			endpoint: details.endpoint,
			message: err instanceof Error ? err.message : 'unknown error'
		});
	}
}
