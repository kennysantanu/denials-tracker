import { error, json } from '@sveltejs/kit';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import { requirePermission } from '$lib/server/authz';
import { backupUiEnabled, triggerBackup, type TriggerOutcome } from '$lib/server/backup';
import type { RequestHandler } from './$types';

const NO_STORE = { 'Cache-Control': 'no-store' };

export const POST: RequestHandler = async (event) => {
	const user = await event.locals.getUser();
	if (!user) error(401, 'Unauthorized');

	await requirePermission(event, 'backup.read', { resourceType: 'backup' });

	if (!backupUiEnabled()) error(404, 'Not found');

	const outcome = await triggerBackup();
	logAudit(
		buildEventContext(event.locals, user.id),
		'trigger',
		'backup',
		outcome.kind === 'success' ? String(outcome.id) : null,
		auditDetails(outcome)
	);

	return triggerResponse(outcome);
};

function auditDetails(outcome: TriggerOutcome): Record<string, unknown> {
	switch (outcome.kind) {
		case 'success':
			return { outcome: outcome.kind, bytes: outcome.bytes };
		case 'failure':
			return { outcome: outcome.kind, error: outcome.error };
		case 'busy':
		case 'unreachable':
			return { outcome: outcome.kind };
		default: {
			const unreachable: never = outcome;
			return unreachable;
		}
	}
}

function triggerResponse(outcome: TriggerOutcome): Response {
	switch (outcome.kind) {
		case 'success':
			return json(
				{ outcome: 'success', id: outcome.id, bytes: outcome.bytes },
				{ headers: NO_STORE }
			);
		case 'busy':
			return json({ outcome: 'busy' }, { status: 409, headers: NO_STORE });
		case 'failure':
			return json({ outcome: 'failure', error: outcome.error }, { status: 502, headers: NO_STORE });
		case 'unreachable':
			return json({ outcome: 'unreachable' }, { status: 503, headers: NO_STORE });
		default: {
			const unreachable: never = outcome;
			return unreachable;
		}
	}
}
