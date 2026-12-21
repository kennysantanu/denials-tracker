import type { EventContext } from './auditContext';
import { recordAppEventFailure } from './auditHealth';
import { writeAppEvent, type AppEventPayload } from './eventWriter';

export type AppEventEntry = AppEventPayload;

/**
 * Non-blocking app_events writer. Mirrors the audit.ts pattern:
 * failures are counted and reported without breaking the calling flow.
 *
 * `app_events` is the KPI/analytics stream. `audit_log` remains the HIPAA
 * compliance trail. Both share a `request_id` so a single request can be
 * correlated across both streams.
 */
export function logAppEvent(context: EventContext, entry: AppEventEntry): void {
	writeAppEvent(context, entry).catch((err) => {
		recordAppEventFailure(err);
	});
}
