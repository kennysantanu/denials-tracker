import { redirect, type RequestEvent } from '@sveltejs/kit';
import type { User } from '@supabase/supabase-js';
import type { Permission } from '$lib/types';
import { requirePermission } from './authz';

export type AuthorizationOperation =
	| 'read'
	| 'create'
	| 'update'
	| 'delete'
	| 'request'
	| 'undoRequest'
	| 'receive'
	| 'undoReceipt';

const TRACKER_READ_PERMISSIONS: readonly Permission[] = [
	'authorization.read',
	'patient.read',
	'insurance.read'
];

const OPERATION_PERMISSIONS: Record<AuthorizationOperation, readonly Permission[]> = {
	read: TRACKER_READ_PERMISSIONS,
	create: [...TRACKER_READ_PERMISSIONS, 'authorization.create'],
	update: [...TRACKER_READ_PERMISSIONS, 'authorization.update'],
	delete: [...TRACKER_READ_PERMISSIONS, 'authorization.delete'],
	request: [...TRACKER_READ_PERMISSIONS, 'authorization.update'],
	undoRequest: [...TRACKER_READ_PERMISSIONS, 'authorization.update'],
	receive: [...TRACKER_READ_PERMISSIONS, 'authorization.update', 'authorization.create'],
	undoReceipt: [...TRACKER_READ_PERMISSIONS, 'authorization.update', 'authorization.delete']
};

export function getRequiredAuthorizationPermissions(
	operation: AuthorizationOperation
): readonly Permission[] {
	return OPERATION_PERMISSIONS[operation];
}

/**
 * Checks whether an effective-permissions map grants tracker read access,
 * explicitly honoring `break_glass.admin`.
 */
export function hasTrackerReadAccess(
	permissions: Record<string, boolean> | null | undefined
): boolean {
	if (!permissions) return false;
	if (permissions['break_glass.admin'] === true) return true;
	return TRACKER_READ_PERMISSIONS.every((key) => permissions[key] === true);
}

/**
 * Resolves the authenticated user and enforces the full permission combination
 * required for an authorization operation against `dialysis_authorization`.
 *
 * Unauthenticated requests redirect to `/signin`; missing grants throw 403 and
 * emit `authorization.denied` via `requirePermission()`.
 */
export async function requireAuthorizationAccess(
	event: RequestEvent,
	operation: AuthorizationOperation,
	authorizationId?: number
): Promise<User> {
	const user = await event.locals.getUser();
	if (!user) {
		redirect(303, '/signin');
	}

	const resourceId = authorizationId !== undefined ? String(authorizationId) : undefined;
	for (const permission of OPERATION_PERMISSIONS[operation]) {
		await requirePermission(event, permission, {
			resourceType: 'dialysis_authorization',
			resourceId
		});
	}

	return user;
}

/**
 * Enforces `patient.create` when creating an authorization with inline patient creation.
 */
export async function requireInlinePatientCreateAccess(event: RequestEvent): Promise<void> {
	await requirePermission(event, 'patient.create', {
		resourceType: 'patient'
	});
}
