import { AUTHORIZATION_STATUS_LABELS, type AuthorizationStatus } from './types';
import { formatDate } from '$lib/utils';

export type AuthorizationDisplayStatus = AuthorizationStatus;

export interface AuthorizationDisplayStatusInput {
	status: AuthorizationStatus;
	startsInFuture?: boolean;
	startDate?: string | null;
}

export interface AuthorizationDisplayStatusResult {
	key: AuthorizationStatus;
	label: string;
	futureStartText: string | null;
}

export function getAuthorizationDisplayStatus({
	status,
	startsInFuture = false,
	startDate = null
}: AuthorizationDisplayStatusInput): AuthorizationDisplayStatusResult {
	const formatted = status === 'active' && startsInFuture ? formatDate(startDate) : null;

	return {
		key: status,
		label: AUTHORIZATION_STATUS_LABELS[status],
		futureStartText: formatted ? `Starts ${formatted}` : null
	};
}
