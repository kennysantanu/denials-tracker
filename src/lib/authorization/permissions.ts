import type { Permission } from '$lib/types';
import type { AuthorizationListItem, AuthorizationRenewalItem } from './types';

export const TRACKER_READ_PERMISSIONS: readonly Permission[] = [
	'authorization.read',
	'patient.read',
	'insurance.read'
];

export function hasEffectivePermission(
	permissions: Record<string, boolean> | null | undefined,
	key: Permission
): boolean {
	if (!permissions) return false;
	return permissions['break_glass.admin'] === true || permissions[key] === true;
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

export function canCreateAuthorization(
	permissions: Record<string, boolean> | null | undefined
): boolean {
	return (
		hasTrackerReadAccess(permissions) && hasEffectivePermission(permissions, 'authorization.create')
	);
}

export function canUpdateAuthorization(
	permissions: Record<string, boolean> | null | undefined
): boolean {
	return (
		hasTrackerReadAccess(permissions) && hasEffectivePermission(permissions, 'authorization.update')
	);
}

export function canDeleteAuthorization(
	permissions: Record<string, boolean> | null | undefined
): boolean {
	return (
		hasTrackerReadAccess(permissions) && hasEffectivePermission(permissions, 'authorization.delete')
	);
}

export function canReceiveRenewal(
	permissions: Record<string, boolean> | null | undefined
): boolean {
	return canUpdateAuthorization(permissions) && canCreateAuthorization(permissions);
}

export function canMarkRenewalRequested(
	row:
		| Pick<AuthorizationListItem, 'is_closed' | 'renewal_requested_at' | 'renewal_received_at'>
		| Pick<AuthorizationRenewalItem, 'is_closed' | 'renewal_status'>
): boolean {
	if (row.is_closed) return false;
	return 'renewal_status' in row
		? row.renewal_status === 'not_requested'
		: row.renewal_requested_at === null && row.renewal_received_at === null;
}

export function canRecordRenewalApproval(
	row:
		| Pick<AuthorizationListItem, 'is_closed' | 'renewal_received_at' | 'patient_is_active'>
		| Pick<AuthorizationRenewalItem, 'is_closed' | 'renewal_status' | 'patient_is_active'>
): boolean {
	if (row.is_closed || !row.patient_is_active) return false;
	return 'renewal_status' in row
		? row.renewal_status !== 'renewed'
		: row.renewal_received_at === null;
}

export function canCreatePatientInline(
	permissions: Record<string, boolean> | null | undefined
): boolean {
	return (
		canCreateAuthorization(permissions) && hasEffectivePermission(permissions, 'patient.create')
	);
}

export function canManageFacilities(
	permissions: Record<string, boolean> | null | undefined
): boolean {
	return (
		hasEffectivePermission(permissions, 'admin.read') &&
		hasEffectivePermission(permissions, 'facility.manage')
	);
}
