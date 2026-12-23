import type { Database } from '$lib/supabase';

export type AuthorizationRow = Database['public']['Tables']['authorizations']['Row'];
export type FacilityRow = Database['public']['Tables']['facilities']['Row'];

export const REQUEST_METHODS = ['Online', 'Fax', 'Paper'] as const;
export type RequestMethod = (typeof REQUEST_METHODS)[number];

export const AUTHORIZATION_STATUSES = ['closed', 'expired', 'active'] as const;
export type AuthorizationStatus = (typeof AUTHORIZATION_STATUSES)[number];

export const AUTHORIZATION_STATUS_LABELS: Record<AuthorizationStatus, string> = {
	closed: 'Closed',
	expired: 'Expired',
	active: 'Active'
};

export const RENEWAL_PROGRESSES = ['not_requested', 'requested', 'received'] as const;
export type RenewalProgress = (typeof RENEWAL_PROGRESSES)[number];

export const RENEWAL_PROGRESS_LABELS: Record<RenewalProgress, string> = {
	not_requested: 'Not requested',
	requested: 'Requested',
	received: 'Renewed'
};

export const RENEWAL_STATUSES = ['not_requested', 'requested', 'renewed'] as const;
export type RenewalStatus = (typeof RENEWAL_STATUSES)[number];

export const RENEWAL_STATUS_LABELS: Record<RenewalStatus, string> = {
	not_requested: 'Not requested',
	requested: 'Requested',
	renewed: 'Renewed'
};

export const CLOSED_FILTERS = ['open', 'closed', 'all'] as const;
export type ClosedFilter = (typeof CLOSED_FILTERS)[number];

export const AUTHORIZATION_SORT_COLUMNS = [
	{ key: 'patient', label: 'Patient' },
	{ key: 'facility', label: 'Facility' },
	{ key: 'insurance', label: 'Insurance' },
	{ key: 'auth_number', label: 'Auth #' },
	{ key: 'qty', label: 'Qty' },
	{ key: 'validity', label: 'Start date' },
	{ key: 'renew_on', label: 'Renew on' },
	{ key: 'status', label: 'Status' }
] as const;
export type AuthorizationSortKey = (typeof AUTHORIZATION_SORT_COLUMNS)[number]['key'];
export const AUTHORIZATION_SORT_DIRECTIONS = ['asc', 'desc'] as const;
export type AuthorizationSortDirection = (typeof AUTHORIZATION_SORT_DIRECTIONS)[number];

export type PatientSelection =
	| {
			mode: 'existing';
			patientId: number;
	  }
	| {
			mode: 'new';
			firstName: string;
			lastName: string;
			dateOfBirth: string;
	  };

export interface VersionedAuthorization {
	id: number;
	expectedUpdatedAt: string;
}

export interface AuthorizationListItem {
	id: number;
	patient_id: number;
	patient_first_name: string;
	patient_last_name: string;
	patient_is_active: boolean;
	facility_id: number;
	facility_name: string;
	insurance_id: number;
	insurance_name: string;
	auth_number: string | null;
	member_id: string | null;
	qty: number | null;
	start_date: string | null;
	end_date: string | null;
	renew_on: string | null;
	request_method: RequestMethod | null;
	is_closed: boolean;
	renewal_requested_at: string | null;
	renewal_received_at: string | null;
	updated_at: string;
	status: AuthorizationStatus;
	progress: RenewalProgress;
	starts_in_future: boolean;
	is_overdue: boolean;
}

export interface AuthorizationHistoryItem extends AuthorizationListItem {}

export interface AuthorizationRenewalItem extends Omit<
	AuthorizationListItem,
	'status' | 'progress' | 'starts_in_future'
> {
	renewal_status: RenewalStatus;
}

export interface RenewalWorklistResult {
	datedRows: AuthorizationRenewalItem[];
	datedTotal: number;
	noRenewalDateRows: AuthorizationRenewalItem[];
	noRenewalDateTotal: number;
}

export interface AuthorizationDetailItem extends AuthorizationListItem {
	notes: string | null;
	created_at: string;
}

export interface AuthorizationDetailProjection {
	authorization: AuthorizationDetailItem;
	history: AuthorizationHistoryItem[];
	history_total: number;
}

export interface AuthorizationPrintItem {
	id: number;
	patient_id: number;
	patient_first_name: string;
	patient_last_name: string;
	facility_id: number;
	facility_name: string;
	insurance_id: number;
	insurance_name: string;
	start_date: string | null;
	end_date: string | null;
	qty: number | null;
	auth_number: string | null;
	renew_on: string | null;
	renewal_status: RenewalStatus;
	is_overdue: boolean;
}

export interface AuthorizationPrintResult {
	rows: AuthorizationPrintItem[];
	count: number;
}

export interface RenewalPrintFilters {
	monthStart: string;
	nextMonthStart: string;
	facilityId?: number | null;
	insuranceId?: number | null;
	renewalStatus?: RenewalStatus | null;
	includeEarlier?: boolean;
}

export interface AuthorizationPageResult<T> {
	rows: T[];
	total: number;
}

export interface NewPatientFields {
	first_name: string;
	last_name: string;
	date_of_birth: string;
}

export interface AuthorizationMutationFields {
	facility_id: number;
	insurance_id: number;
	auth_number?: string | null;
	member_id?: string | null;
	qty?: number | null;
	start_date?: string | null;
	end_date?: string | null;
	renew_on?: string | null;
	request_method?: RequestMethod | null;
	notes?: string | null;
}

export interface AuthorizationCorrectionFields {
	auth_number?: string | null;
	member_id?: string | null;
	notes?: string | null;
}

export interface AuthorizationSearchFilters {
	sort?: AuthorizationSortKey | null;
	dir?: AuthorizationSortDirection;
	search?: string | null;
	patientId?: number | null;
	facilityId?: number | null;
	insuranceId?: number | null;
	closed?: ClosedFilter | null;
	status?: AuthorizationStatus | null;
	progress?: RenewalProgress | null;
	renewFrom?: string | null;
	renewBefore?: string | null;
	page?: number;
	pageSize?: number;
}

export interface RenewalWorklistFilters extends RenewalPrintFilters {
	page?: number;
	noDatePage?: number;
	pageSize?: number;
}

export interface AuthorizationAuditContext {
	actorId: string | null;
	requestId: string | null;
	ipAddress: string | null;
	userAgent: string | null;
}
