export const AUDIT_WRITE_FAILED_HINT = 'audit_write_failed';
export const AUDIT_WRITE_FAILED_MESSAGE =
	'Unable to record the audit entry for this action. No changes were saved.';

export type FailureCategory =
	| 'audit_write_failure'
	| 'app_event_write_failure'
	| 'login_throttle_read_failure';

export type FailureReason =
	| 'database_error'
	| 'missing_audit_context'
	| 'writer_configuration'
	| 'transport_error'
	| 'unusable_response'
	| 'unexpected_error';

export interface RecordFailureOptions {
	reason?: FailureReason;
	fromDbResponse?: boolean;
}

export interface HealthCounters {
	auditWriteFailures: number;
	appEventWriteFailures: number;
	loginThrottleReadFailures: number;
}

export interface StructuredFailureWarning {
	category: FailureCategory;
	reason: FailureReason;
	sqlstate?: string;
}

const PG_SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
const TRANSPORT_CODE_PATTERN =
	/^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ABORT_ERR|UND_ERR_[A-Z0-9_]+)$/;
const TRANSPORT_MESSAGE_PATTERN =
	/(fetch failed|fetcherror|network|econnrefused|econnreset|etimedout|enotfound|eai_again|aborterror|socket hang up)/i;
const WRITER_CONFIG_MESSAGE_PATTERN =
	/(SUPABASE_SERVICE_ROLE_KEY|supabaseUrl is required|supabaseKey is required|Missing required environment variable)/i;

const counters: HealthCounters = {
	auditWriteFailures: 0,
	appEventWriteFailures: 0,
	loginThrottleReadFailures: 0
};

const warnedCategories = new Set<FailureCategory>();

function incrementSaturating(key: keyof HealthCounters): number {
	if (counters[key] < Number.MAX_SAFE_INTEGER) {
		counters[key] += 1;
	}
	return counters[key];
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function extractValidatedSqlstate(error: unknown): string | undefined {
	if (!isObjectRecord(error)) return undefined;
	const code = error.code;
	if (typeof code !== 'string' || code === '00000') return undefined;
	return PG_SQLSTATE_PATTERN.test(code) ? code : undefined;
}

function isWriterConfigError(error: unknown): boolean {
	if (!isObjectRecord(error)) return false;
	return typeof error.message === 'string' && WRITER_CONFIG_MESSAGE_PATTERN.test(error.message);
}

function isTransportError(error: unknown): boolean {
	if (!isObjectRecord(error)) return false;
	if (typeof error.code === 'string' && TRANSPORT_CODE_PATTERN.test(error.code)) {
		return true;
	}
	if (error.name === 'AbortError' || error.name === 'FetchError') {
		return true;
	}
	if (error instanceof TypeError && typeof error.message === 'string') {
		return TRANSPORT_MESSAGE_PATTERN.test(error.message);
	}
	if (typeof error.message === 'string' && TRANSPORT_MESSAGE_PATTERN.test(error.message)) {
		return true;
	}
	if (isObjectRecord(error.cause)) {
		return isTransportError(error.cause);
	}
	return false;
}

function isTrustedDbResponseError(error: unknown, fromDbResponse?: boolean): boolean {
	if (fromDbResponse === false || !isObjectRecord(error)) return false;
	if (fromDbResponse === true) return true;
	if (error instanceof Error && error.name !== 'PostgrestError') {
		return false;
	}
	return typeof error.code === 'string';
}

function classifyFailure(
	error: unknown,
	options?: RecordFailureOptions
): { reason: FailureReason; sqlstate?: string } {
	if (options?.reason) {
		const sqlstate = options.fromDbResponse === true ? extractValidatedSqlstate(error) : undefined;
		return sqlstate ? { reason: options.reason, sqlstate } : { reason: options.reason };
	}

	if (isWriterConfigError(error)) {
		return { reason: 'writer_configuration' };
	}

	if (isTrustedDbResponseError(error, options?.fromDbResponse)) {
		const sqlstate = extractValidatedSqlstate(error);
		if (sqlstate) {
			return { reason: 'database_error', sqlstate };
		}
		if (isTransportError(error)) {
			return { reason: 'transport_error' };
		}
		const code = isObjectRecord(error) && typeof error.code === 'string' ? error.code : '';
		if (options?.fromDbResponse === true || code.startsWith('PGRST')) {
			return { reason: 'database_error' };
		}
	}

	if (isTransportError(error)) {
		return { reason: 'transport_error' };
	}

	return { reason: 'unexpected_error' };
}

function recordCategoryFailure(
	category: FailureCategory,
	counterKey: keyof HealthCounters,
	error?: unknown,
	options?: RecordFailureOptions
): void {
	incrementSaturating(counterKey);

	if (warnedCategories.has(category)) return;
	warnedCategories.add(category);

	const { reason, sqlstate } = classifyFailure(error, options);
	const warning: StructuredFailureWarning = sqlstate
		? { category, reason, sqlstate }
		: { category, reason };

	console.warn('[audit-health]', warning);
}

/**
 * Identifies database RPC errors tagged as audit write failures via PostgreSQL hint.
 */
export function isTaggedAuditWriteFailure(error: unknown): boolean {
	return isObjectRecord(error) && error.hint === AUDIT_WRITE_FAILED_HINT;
}

/**
 * Returns the process-local failure counters for the health endpoint.
 */
export function getHealthCounters(): HealthCounters {
	return {
		auditWriteFailures: counters.auditWriteFailures,
		appEventWriteFailures: counters.appEventWriteFailures,
		loginThrottleReadFailures: counters.loginThrottleReadFailures
	};
}

/**
 * Records a failed or skipped audit write and emits a sanitized structured warning
 * on the first audit failure in this process.
 */
export function recordAuditFailure(error?: unknown, options?: RecordFailureOptions): void {
	recordCategoryFailure('audit_write_failure', 'auditWriteFailures', error, options);
}

/**
 * Records a failed application event write and emits a sanitized structured warning
 * on the first app-event failure in this process.
 */
export function recordAppEventFailure(error?: unknown, options?: RecordFailureOptions): void {
	recordCategoryFailure('app_event_write_failure', 'appEventWriteFailures', error, options);
}

/**
 * Records a failed or unusable login throttle count read and emits a sanitized
 * structured warning on the first throttle read failure in this process.
 */
export function recordLoginThrottleReadFailure(
	error?: unknown,
	options?: RecordFailureOptions
): void {
	recordCategoryFailure('login_throttle_read_failure', 'loginThrottleReadFailures', error, options);
}

/**
 * Test-only helper to set a specific counter value for saturation testing.
 */
export function setHealthCounterForTest(counter: keyof HealthCounters, value: number): void {
	counters[counter] = value;
}

/**
 * Test-only helper to reset counters and warning state between isolated tests.
 */
export function resetAuditHealthForTest(): void {
	counters.auditWriteFailures = 0;
	counters.appEventWriteFailures = 0;
	counters.loginThrottleReadFailures = 0;
	warnedCategories.clear();
}
