import type { AuthorizationStatus, RenewalProgress } from './types';
import { formatDate } from '$lib/utils';

export const AUTHORIZATION_DISPLAY_STATUSES = [
	'received',
	'closed',
	'pending_approval',
	'expired',
	'requested',
	'renewal_due',
	'expiring_soon',
	'active'
] as const;

export type AuthorizationDisplayStatus = (typeof AUTHORIZATION_DISPLAY_STATUSES)[number];

export interface AuthorizationDisplayStatusInput {
	status: AuthorizationStatus;
	progress?: RenewalProgress | null;
	startsInFuture?: boolean;
	startDate?: string | null;
}

export interface AuthorizationDisplayStatusResult {
	key: AuthorizationDisplayStatus;
	label: string;
	futureStartText: string | null;
}

export const AUTHORIZATION_DISPLAY_STATUS_LABELS: Record<AuthorizationDisplayStatus, string> = {
	received: 'Received',
	closed: 'Closed',
	pending_approval: 'Pending approval',
	expired: 'Expired',
	requested: 'Requested',
	renewal_due: 'Renewal due',
	expiring_soon: 'Expiring soon',
	active: 'Active'
};

export function getAuthorizationDisplayStatus({
	status,
	progress,
	startsInFuture = false,
	startDate = null
}: AuthorizationDisplayStatusInput): AuthorizationDisplayStatusResult {
	let key: AuthorizationDisplayStatus;
	if (progress === 'received') {
		key = 'received';
	} else if (status === 'closed') {
		key = 'closed';
	} else if (status === 'pending_approval') {
		key = 'pending_approval';
	} else if (status === 'expired') {
		key = 'expired';
	} else if (progress === 'requested') {
		key = 'requested';
	} else if (status === 'renewal_due') {
		key = 'renewal_due';
	} else if (status === 'expiring_soon') {
		key = 'expiring_soon';
	} else {
		key = 'active';
	}

	let futureStartText: string | null = null;
	if (startsInFuture) {
		const formatted = formatDate(startDate);
		futureStartText = formatted ? `Starts ${formatted}` : null;
	}

	return {
		key,
		label: AUTHORIZATION_DISPLAY_STATUS_LABELS[key],
		futureStartText
	};
}
