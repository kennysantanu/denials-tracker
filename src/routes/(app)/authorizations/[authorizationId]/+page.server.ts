import { error } from '@sveltejs/kit';
import { sanitizeReturnTo } from '$lib/authorization/filters';
import { canRecordRenewalApproval } from '$lib/authorization/permissions';
import {
	handleCorrectAuthorizationAction,
	handleDeleteAuthorizationAction,
	handleReceiveRenewalAction,
	handleRequestRenewalAction,
	handleSetAuthorizationClosedAction,
	handleResetToRequestedAction,
	handleUndoRequestAction,
	handleUpdateAuthorizationAction
} from '$lib/server/authorizationActions';
import { requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { recordAuditFailure } from '$lib/server/auditHealth';
import { logAuthorizationReadAudit } from '$lib/server/authorizationAudit';
import { authorize } from '$lib/server/authz';
import { clinicToday } from '$lib/server/clinicDate';
import { getAuthorization, mapAuthorizationRpcError } from '$lib/server/db/authorizations';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
import {
	extractPlainTextKnowledgeLinkTitles,
	type NoteKnowledgeLinkMap
} from '$lib/renderNoteMarkdown';
import { resolveKnowledgeTitles } from '$lib/server/knowledge/service';
import type { Actions, PageServerLoad } from './$types';

function parseAuthorizationIdParam(raw: string): number {
	if (!/^\d+$/.test(raw)) {
		error(400, 'Invalid authorization ID.');
	}
	const parsed = Number(raw);
	if (!Number.isSafeInteger(parsed) || parsed <= 0) {
		error(400, 'Invalid authorization ID.');
	}
	return parsed;
}

export const load: PageServerLoad = async (event) => {
	const authorizationId = parseAuthorizationIdParam(event.params.authorizationId);
	const user = await requireAuthorizationAccess(event, 'read', authorizationId);
	const today = clinicToday();

	const [detailRes, facilitiesRes, insurancesRes] = await Promise.all([
		getAuthorization(event.locals.supabase, authorizationId, today),
		getFacilities(event.locals.supabase),
		getInsurances(event.locals.supabase)
	]);

	if (detailRes.error) {
		const mapped = mapAuthorizationRpcError(detailRes.error);
		console.error('[authorizations/detail] Failed to load authorization', {
			code: detailRes.error.code
		});
		error(mapped.status === 401 ? 403 : mapped.status, mapped.message);
	}

	if (!detailRes.data) {
		error(404, 'Authorization not found.');
	}

	const { authorization, history, history_total } = detailRes.data;

	void logAuthorizationReadAudit(
		event,
		user.id,
		{
			endpoint: '/authorizations/[authorizationId]',
			resultCount: 1
		},
		String(authorizationId)
	).catch((err) => {
		recordAuditFailure(err, { reason: 'unexpected_error' });
	});

	if (facilitiesRes.error) {
		console.error('[authorizations/detail] Failed to load facilities', {
			code: facilitiesRes.error.code
		});
	}
	if (insurancesRes.error) {
		console.error('[authorizations/detail] Failed to load insurances', {
			code: insurancesRes.error.code
		});
	}

	const facilitiesLoadFailed = Boolean(facilitiesRes.error);
	const insurancesLoadFailed = Boolean(insurancesRes.error);
	const optionsLoadError =
		facilitiesLoadFailed || insurancesLoadFailed
			? 'Unable to load facility or insurance options. Refresh the page before changing those fields.'
			: null;

	const initialModeParam = event.url.searchParams.get('mode');
	if (initialModeParam === 'receive') {
		await requireAuthorizationAccess(event, 'receive', authorizationId);
	}
	const initialMode =
		initialModeParam === 'edit' ||
		initialModeParam === 'correct' ||
		(initialModeParam === 'receive' && canRecordRenewalApproval(authorization))
			? initialModeParam
			: null;

	// Resolve Knowledge Base [[Title]] links in authorization notes after authorization read succeeds.
	let knowledgeLinks: NoteKnowledgeLinkMap = {};
	const linkKeys = extractPlainTextKnowledgeLinkTitles(authorization.notes ?? '');
	if (linkKeys.length > 0) {
		const kbAuth = await authorize(event, 'knowledge.read');
		if (kbAuth.allowed) {
			try {
				const resolved = await resolveKnowledgeTitles({ event, source: 'ui' }, linkKeys);
				knowledgeLinks = Object.assign({}, resolved);
			} catch {
				knowledgeLinks = {};
			}
		}
	}

	return {
		authorization,
		history,
		historyTotal: history_total,
		today,
		facilities: facilitiesRes.data ?? [],
		insurances: (insurancesRes.data ?? []).map((ins) => ({ id: ins.id, name: ins.name })),
		facilitiesLoadFailed,
		insurancesLoadFailed,
		optionsLoadError,
		knowledgeLinks,
		returnTo: sanitizeReturnTo(event.url.searchParams.get('returnTo')),
		initialMode
	};
};

export const actions: Actions = {
	update: (event) =>
		handleUpdateAuthorizationAction(event, parseAuthorizationIdParam(event.params.authorizationId)),
	correct: (event) =>
		handleCorrectAuthorizationAction(
			event,
			parseAuthorizationIdParam(event.params.authorizationId)
		),
	close: (event) =>
		handleSetAuthorizationClosedAction(
			event,
			true,
			parseAuthorizationIdParam(event.params.authorizationId)
		),
	reopen: (event) =>
		handleSetAuthorizationClosedAction(
			event,
			false,
			parseAuthorizationIdParam(event.params.authorizationId)
		),
	delete: (event) =>
		handleDeleteAuthorizationAction(event, {
			routeAuthId: parseAuthorizationIdParam(event.params.authorizationId),
			redirectOnSuccess: true
		}),
	request: (event) =>
		handleRequestRenewalAction(event, parseAuthorizationIdParam(event.params.authorizationId)),
	undoRequest: (event) =>
		handleUndoRequestAction(event, parseAuthorizationIdParam(event.params.authorizationId)),
	receive: (event) =>
		handleReceiveRenewalAction(event, parseAuthorizationIdParam(event.params.authorizationId)),
	resetToRequested: (event) =>
		handleResetToRequestedAction(event, parseAuthorizationIdParam(event.params.authorizationId))
};
