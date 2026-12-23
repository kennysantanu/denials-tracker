import type { RequestEvent } from '@sveltejs/kit';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthorizationAuditContext } from '$lib/authorization/types';
import type { Database, Json } from '$lib/supabase';
import { logAudit } from './audit';
import { buildEventContext, normalizeClientIp } from './auditContext';
import { recordAuditFailure } from './auditHealth';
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

async function writeReadAuditWithFallback(
	event: Pick<RequestEvent, 'locals' | 'request'>,
	actorId: string | null,
	resourceType: string,
	resourceId: string | null,
	sanitizedDetails: Record<string, Json>,
	writerClient?: SupabaseClient<Database>
): Promise<void> {
	let context: AuthorizationAuditContext;
	try {
		context = await resolveAuthorizationAuditContext(event, actorId);
	} catch (err) {
		recordAuditFailure(err, { reason: 'unexpected_error' });
		return;
	}

	if (context.ipAddress) {
		logAudit(
			{
				actorRef: context.actorId,
				requestId: context.requestId,
				ipAddress: context.ipAddress
			},
			'view',
			resourceType,
			resourceId,
			sanitizedDetails
		);
		return;
	}

	if (!context.userAgent) {
		recordAuditFailure(undefined, { reason: 'missing_audit_context' });
		return;
	}

	let client: SupabaseClient<Database>;
	try {
		client = writerClient ?? getEventWriterClient();
	} catch (err) {
		recordAuditFailure(err, { reason: 'writer_configuration' });
		return;
	}

	try {
		const { error } = await client.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: context.actorId,
			p_request_id: context.requestId,
			p_ip: null,
			p_user_agent: context.userAgent,
			p_payload: {
				action: 'view',
				resource_type: resourceType,
				resource_id: resourceId,
				details: sanitizedDetails
			}
		});

		if (error) {
			recordAuditFailure(error, { fromDbResponse: true });
		}
	} catch (err) {
		recordAuditFailure(err);
	}
}

/**
 * Non-blocking read audit for dialysis authorization views.
 * Uses the standard `logAudit` writer when a validated client IP is available,
 * falls back to the trusted `write_event` RPC with a validated User-Agent when
 * IP is unavailable, and records an audit failure when both context fields are missing.
 */
export async function logAuthorizationReadAudit(
	event: Pick<RequestEvent, 'locals' | 'request'>,
	actorId: string | null,
	details: AuthorizationReadAuditDetails,
	resourceId?: string | null,
	writerClient?: SupabaseClient<Database>
): Promise<void> {
	await writeReadAuditWithFallback(
		event,
		actorId,
		'dialysis_authorization',
		resourceId ?? null,
		{
			endpoint: details.endpoint,
			resultCount: details.resultCount
		},
		writerClient
	);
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
	await writeReadAuditWithFallback(event, actorId, 'facility', null, { resultCount }, writerClient);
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
	await writeReadAuditWithFallback(
		event,
		actorId,
		'patients',
		null,
		{
			endpoint: details.endpoint,
			resultCount: details.resultCount
		},
		writerClient
	);
}
