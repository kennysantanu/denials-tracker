import { error } from '@sveltejs/kit';
import { superValidate } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { sanitizeReturnTo } from '$lib/authorization/filters';
import { correctAuthorizationSchema, updateAuthorizationSchema } from '$lib/schemas/authorization';
import {
	handleCorrectAuthorizationAction,
	handleDeleteAuthorizationAction,
	handleSetAuthorizationClosedAction,
	handleUpdateAuthorizationAction
} from '$lib/server/authorizationActions';
import { requireAuthorizationAccess } from '$lib/server/authorizationAccess';
import { logAuthorizationReadAudit } from '$lib/server/authorizationAudit';
import { clinicToday } from '$lib/server/clinicDate';
import { getAuthorization, mapAuthorizationRpcError } from '$lib/server/db/authorizations';
import { getFacilities } from '$lib/server/db/facilities';
import { getInsurances } from '$lib/server/db/insurances';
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
		console.error('[authorization-audit] Unexpected detail read audit failure', {
			message: err instanceof Error ? err.message : 'unknown error'
		});
	});

	const [editForm, correctForm] = await Promise.all([
		superValidate(
			{
				id: authorization.id,
				expected_updated_at: authorization.updated_at,
				facility_id: authorization.facility_id,
				insurance_id: authorization.insurance_id,
				auth_number: authorization.auth_number,
				member_id: authorization.member_id,
				qty: authorization.qty,
				start_date: authorization.start_date,
				end_date: authorization.end_date,
				renew_on: authorization.renew_on,
				request_method: authorization.request_method,
				notes: authorization.notes
			},
			zod(updateAuthorizationSchema)
		),
		superValidate(
			{
				id: authorization.id,
				expected_updated_at: authorization.updated_at,
				auth_number: authorization.auth_number,
				member_id: authorization.member_id,
				notes: authorization.notes,
				confirm_correction: true
			},
			zod(correctAuthorizationSchema)
		)
	]);

	const initialModeParam = event.url.searchParams.get('mode');
	const initialMode =
		initialModeParam === 'edit' || initialModeParam === 'correct' ? initialModeParam : null;

	return {
		authorization,
		history,
		historyTotal: history_total,
		today,
		facilities: facilitiesRes.data ?? [],
		insurances: (insurancesRes.data ?? []).map((ins) => ({ id: ins.id, name: ins.name })),
		editForm,
		correctForm,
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
		})
};
