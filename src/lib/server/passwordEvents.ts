import { isAuthApiError } from '@supabase/supabase-js';
import { logAudit } from './audit';
import { logAppEvent } from './appEvents';
import type { EventContext } from './auditContext';
import type { PermissionSource } from './authz';

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PasswordResetResult = 'validation_failed' | 'password_provider_error' | 'success';

export type PasswordChangeResult =
	| 'validation_failed'
	| 'current_password_rejected'
	| 'verification_provider_error'
	| 'password_provider_error'
	| 'partial_completion'
	| 'success';

export type PasswordResetPermissionSource = Extract<PermissionSource, 'new' | 'system'>;

export function parseTargetUserId(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return UUID_PATTERN.test(trimmed) ? trimmed : null;
}

export function resolvePasswordResetPermissionSource(
	permissionSource: PermissionSource
): PasswordResetPermissionSource {
	return permissionSource === 'system' ? 'system' : 'new';
}

export function classifyCurrentPasswordVerificationError(
	error: unknown
): 'current_password_rejected' | 'verification_provider_error' {
	if (isAuthApiError(error) && error.code === 'invalid_credentials') {
		return 'current_password_rejected';
	}
	return 'verification_provider_error';
}

export function logPasswordResetOutcome(
	context: EventContext,
	params: {
		targetUserId: string | null;
		result: PasswordResetResult;
		permissionSource: PasswordResetPermissionSource;
		actorRoleIds?: number[] | null;
	}
): void {
	const outcome = params.result === 'success' ? 'success' : 'failed';

	logAudit(context, 'password_reset', 'user', params.targetUserId, {
		result: params.result,
		permission_source: params.permissionSource
	});

	logAppEvent(context, {
		eventName: 'user.password_reset',
		featureArea: 'admin.users',
		outcome,
		actorRoleIds: params.actorRoleIds ?? [],
		permissionKey: 'user.update',
		permissionSource: params.permissionSource,
		resourceType: 'user',
		resourceId: params.targetUserId,
		metadata: { result: params.result }
	});
}

export function logPasswordChangeOutcome(
	context: EventContext,
	params: {
		targetUserId: string;
		result: PasswordChangeResult;
	}
): void {
	const outcome = params.result === 'success' ? 'success' : 'failed';

	logAudit(context, 'password_change', 'user', params.targetUserId, {
		result: params.result,
		permission_source: 'none'
	});

	logAppEvent(context, {
		eventName: 'user.password_change',
		featureArea: 'account',
		outcome,
		permissionKey: null,
		permissionSource: 'none',
		resourceType: 'user',
		resourceId: params.targetUserId,
		metadata: { result: params.result }
	});
}
