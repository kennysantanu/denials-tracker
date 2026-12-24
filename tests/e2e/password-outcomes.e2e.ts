import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { credentials, expect, signIn, test } from './fixtures';

const ORIGIN = 'http://127.0.0.1:4173';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface HealthCounters {
	auditWriteFailures: number;
	appEventWriteFailures: number;
}

async function readHealthCounters(request: APIRequestContext): Promise<HealthCounters> {
	const response = await request.get('/api/health', { maxRedirects: 0 });
	expect(response.status()).toBe(200);
	const body = (await response.json()) as HealthCounters;
	return {
		auditWriteFailures: body.auditWriteFailures,
		appEventWriteFailures: body.appEventWriteFailures
	};
}

async function signInWithCredentials(page: Page, email: string, password: string) {
	await page.goto('/signin');
	await page.locator('input[name="email"]').fill(email);
	await page.locator('input[name="password"]').fill(password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await expect(page).toHaveURL(/\/record$/);
}

async function postSvelteKitAction(
	page: Page,
	path: string,
	form: Record<string, string>
): Promise<{ httpStatus: number; actionType: string; actionStatus: number; rawText: string }> {
	const response = await page.request.post(path, {
		headers: {
			Origin: ORIGIN,
			'x-sveltekit-action': 'true'
		},
		form
	});
	const rawText = await response.text();
	const parsed = JSON.parse(rawText) as { type: string; status?: number };
	return {
		httpStatus: response.status(),
		actionType: parsed.type,
		actionStatus: parsed.status ?? response.status(),
		rawText
	};
}

test('write_event enforces password outcome schemas while accepting legacy user.password_reset payloads', async ({
	dbAdmin
}) => {
	const adminId = credentials('admin').id;
	const targetId = credentials('editor').id;
	const legacyEmptyRequestId = randomUUID();
	const legacyOmittedRequestId = randomUUID();
	const resetRequestId = randomUUID();
	const changeRequestId = randomUUID();
	const rejectedRequestId = randomUUID();

	try {
		// Previous app version sending empty metadata on user.password_reset stays accepted.
		const legacyEmpty = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: adminId,
			p_request_id: legacyEmptyRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'user.password_reset',
				feature_area: 'admin.users',
				outcome: 'success',
				permission_key: 'user.update',
				permission_source: 'new',
				resource_type: 'user',
				resource_id: targetId,
				metadata: {}
			}
		});
		expect(legacyEmpty.error).toBeNull();

		const legacyOmitted = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: adminId,
			p_request_id: legacyOmittedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'user.password_reset',
				feature_area: 'admin.users',
				outcome: 'success',
				permission_key: 'user.update',
				permission_source: 'new',
				resource_type: 'user',
				resource_id: targetId
			}
		});
		expect(legacyOmitted.error).toBeNull();

		// New password_reset|user audit + user.password_reset app payloads pass.
		const auditReset = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: adminId,
			p_request_id: resetRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'password_reset',
				resource_type: 'user',
				resource_id: targetId,
				details: { result: 'success', permission_source: 'new' }
			}
		});
		expect(auditReset.error).toBeNull();

		const appReset = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: adminId,
			p_request_id: resetRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'user.password_reset',
				feature_area: 'admin.users',
				outcome: 'success',
				permission_key: 'user.update',
				permission_source: 'new',
				resource_type: 'user',
				resource_id: targetId,
				metadata: { result: 'success' }
			}
		});
		expect(appReset.error).toBeNull();

		// New password_change|user audit + user.password_change app payloads pass.
		const auditChange = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: targetId,
			p_request_id: changeRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'password_change',
				resource_type: 'user',
				resource_id: targetId,
				details: { result: 'success', permission_source: 'none' }
			}
		});
		expect(auditChange.error).toBeNull();

		const appChange = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: targetId,
			p_request_id: changeRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'user.password_change',
				feature_area: 'account',
				outcome: 'success',
				permission_key: null,
				permission_source: 'none',
				resource_type: 'user',
				resource_id: targetId,
				metadata: { result: 'success' }
			}
		});
		expect(appChange.error).toBeNull();

		// Reject missing required keys, extra keys, and nested objects.
		const missingAuditKey = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: adminId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'password_reset',
				resource_type: 'user',
				resource_id: targetId,
				details: { result: 'success' }
			}
		});
		expect(missingAuditKey.error?.code).toBe('22023');

		const extraAuditKey = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: targetId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'password_change',
				resource_type: 'user',
				resource_id: targetId,
				details: { result: 'success', permission_source: 'none', password: 'secret' }
			}
		});
		expect(extraAuditKey.error?.code).toBe('22023');

		const missingAppChangeResult = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: targetId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'user.password_change',
				feature_area: 'account',
				outcome: 'success',
				resource_type: 'user',
				resource_id: targetId,
				metadata: {}
			}
		});
		expect(missingAppChangeResult.error?.code).toBe('22023');

		const extraAppResetKey = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: adminId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'user.password_reset',
				feature_area: 'admin.users',
				outcome: 'failed',
				resource_type: 'user',
				resource_id: targetId,
				metadata: { result: 'validation_failed', raw_error: 'secret' }
			}
		});
		expect(extraAppResetKey.error?.code).toBe('22023');

		const nestedAppChange = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: targetId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'user.password_change',
				feature_area: 'account',
				outcome: 'failed',
				resource_type: 'user',
				resource_id: targetId,
				metadata: { result: { nested: true } }
			}
		});
		expect(nestedAppChange.error?.code).toBe('22023');
	} finally {
		const requestIds = [
			legacyEmptyRequestId,
			legacyOmittedRequestId,
			resetRequestId,
			changeRequestId,
			rejectedRequestId
		];
		await dbAdmin.from('audit_log').delete().in('request_id', requestIds);
		await dbAdmin.from('app_events').delete().in('request_id', requestIds);
	}
});

test('admin resetPassword persists correlated audit and app events for direct and break-glass grants', async ({
	page,
	browser,
	request,
	dbAdmin
}) => {
	const suffix = randomBytes(6).toString('hex');
	const targetEmail = `pw-reset-target-${suffix}@example.test`;
	const initialPassword = `Init!9-${randomUUID()}`;
	const resetPasswordDirect = `Direct!9-${randomUUID()}`;
	const resetPasswordBreakGlass = `Break!9-${randomUUID()}`;
	const bgEmail = `pw-reset-bg-${suffix}@example.test`;
	const bgPassword = `BgAdmin!9-${randomUUID()}`;

	let targetUserId: string | null = null;
	let bgUserId: string | null = null;
	let bgRoleId: number | null = null;
	const createdAuditIds: number[] = [];
	const createdAppIds: number[] = [];

	try {
		const createdTarget = await dbAdmin.auth.admin.createUser({
			email: targetEmail,
			password: initialPassword,
			email_confirm: true,
			user_metadata: { username: `pw-target-${suffix}` }
		});
		if (createdTarget.error || !createdTarget.data.user) {
			throw createdTarget.error ?? new Error('Failed to create target user');
		}
		targetUserId = createdTarget.data.user.id;

		// Create break-glass admin with break_glass.admin + patient.read only (no direct user.update).
		const roleRes = await dbAdmin
			.from('roles')
			.insert({ role_name: `pw-bg-role-${suffix}` })
			.select('id')
			.single();
		if (roleRes.error) throw roleRes.error;
		bgRoleId = roleRes.data.id;

		const permRes = await dbAdmin.from('role_permissions').insert([
			{ role_id: bgRoleId, permission_key: 'patient.read' },
			{ role_id: bgRoleId, permission_key: 'break_glass.admin' }
		]);
		if (permRes.error) throw permRes.error;

		const createdBg = await dbAdmin.auth.admin.createUser({
			email: bgEmail,
			password: bgPassword,
			email_confirm: true,
			user_metadata: { username: `pw-bg-${suffix}` }
		});
		if (createdBg.error || !createdBg.data.user) {
			throw createdBg.error ?? new Error('Failed to create break-glass user');
		}
		bgUserId = createdBg.data.user.id;

		const assignRes = await dbAdmin.from('user_role_assignments').insert({
			user_id: bgUserId,
			role_id: bgRoleId,
			reason: 'Break-glass password reset persistence test'
		});
		if (assignRes.error) throw assignRes.error;

		const healthBefore = await readHealthCounters(request);
		await signIn(page, 'admin');
		const adminId = credentials('admin').id;

		const fetchBoundaries = async () => {
			const [auditMax, appMax] = await Promise.all([
				dbAdmin.from('audit_log').select('id').order('id', { ascending: false }).limit(1),
				dbAdmin.from('app_events').select('id').order('id', { ascending: false }).limit(1)
			]);
			return {
				auditId: auditMax.data?.[0]?.id ?? 0,
				appId: appMax.data?.[0]?.id ?? 0
			};
		};

		const waitCorrelatedReset = async (
			boundary: { auditId: number; appId: number },
			actorId: string
		) => {
			let auditRow: any = null;
			let appRow: any = null;

			await expect
				.poll(async () => {
					const [audits, apps] = await Promise.all([
						dbAdmin
							.from('audit_log')
							.select(
								'id, user_id, actor_ref, request_id, action, resource_type, resource_id, details'
							)
							.gt('id', boundary.auditId)
							.eq('action', 'password_reset')
							.eq('actor_ref', actorId),
						dbAdmin
							.from('app_events')
							.select(
								'id, actor_user_id, actor_ref, request_id, event_name, feature_area, outcome, permission_key, permission_source, resource_type, resource_id, metadata'
							)
							.gt('id', boundary.appId)
							.eq('event_name', 'user.password_reset')
							.eq('actor_ref', actorId)
					]);
					if (audits.error) throw audits.error;
					if (apps.error) throw apps.error;
					auditRow = audits.data[0] ?? null;
					appRow = apps.data[0] ?? null;
					return audits.data.length === 1 && apps.data.length === 1;
				})
				.toBe(true);

			createdAuditIds.push(auditRow.id);
			createdAppIds.push(appRow.id);
			return { auditRow, appRow };
		};

		// 1. Validation failed with valid target UUID (short password)
		const b1 = await fetchBoundaries();
		const resInvalidValidTarget = await postSvelteKitAction(
			page,
			'/setting/admin/users?/resetPassword',
			{ id: targetUserId, password: 'short' }
		);
		expect(resInvalidValidTarget.actionType).toBe('failure');
		expect(resInvalidValidTarget.actionStatus).toBe(400);

		const pair1 = await waitCorrelatedReset(b1, adminId);
		expect(pair1.auditRow.request_id).toEqual(expect.stringMatching(UUID_PATTERN));
		expect(pair1.appRow.request_id).toBe(pair1.auditRow.request_id);
		expect(pair1.auditRow).toMatchObject({
			user_id: adminId,
			actor_ref: adminId,
			action: 'password_reset',
			resource_type: 'user',
			resource_id: targetUserId,
			details: { result: 'validation_failed', permission_source: 'new' }
		});
		expect(pair1.appRow).toMatchObject({
			actor_user_id: adminId,
			actor_ref: adminId,
			event_name: 'user.password_reset',
			feature_area: 'admin.users',
			outcome: 'failed',
			permission_key: 'user.update',
			permission_source: 'new',
			resource_type: 'user',
			resource_id: targetUserId,
			metadata: { result: 'validation_failed' }
		});

		// 2. Validation failed with malformed target -> null resource_id
		const b2 = await fetchBoundaries();
		const resMalformedTarget = await postSvelteKitAction(
			page,
			'/setting/admin/users?/resetPassword',
			{ id: 'malformed-not-uuid', password: resetPasswordDirect }
		);
		expect(resMalformedTarget.actionType).toBe('failure');
		expect(resMalformedTarget.actionStatus).toBe(400);

		const pair2 = await waitCorrelatedReset(b2, adminId);
		expect(pair2.appRow.request_id).toBe(pair2.auditRow.request_id);
		expect(pair2.auditRow.resource_id).toBeNull();
		expect(pair2.appRow.resource_id).toBeNull();
		expect(pair2.auditRow.details).toEqual({
			result: 'validation_failed',
			permission_source: 'new'
		});
		expect(pair2.appRow.metadata).toEqual({ result: 'validation_failed' });

		// 3. Direct grant success
		const b3 = await fetchBoundaries();
		const resSuccess = await postSvelteKitAction(page, '/setting/admin/users?/resetPassword', {
			id: targetUserId,
			password: resetPasswordDirect
		});
		expect(resSuccess.actionType).toBe('success');

		const pair3 = await waitCorrelatedReset(b3, adminId);
		expect(pair3.appRow.request_id).toBe(pair3.auditRow.request_id);
		expect(pair3.auditRow).toMatchObject({
			user_id: adminId,
			actor_ref: adminId,
			action: 'password_reset',
			resource_type: 'user',
			resource_id: targetUserId,
			details: { result: 'success', permission_source: 'new' }
		});
		expect(pair3.appRow).toMatchObject({
			actor_user_id: adminId,
			actor_ref: adminId,
			event_name: 'user.password_reset',
			feature_area: 'admin.users',
			outcome: 'success',
			permission_key: 'user.update',
			permission_source: 'new',
			resource_type: 'user',
			resource_id: targetUserId,
			metadata: { result: 'success' }
		});

		const serializedDirect = JSON.stringify(pair3);
		expect(serializedDirect).not.toContain(resetPasswordDirect);
		expect(serializedDirect).not.toContain(targetEmail);

		// Verify password actually changed in Auth.
		const verifyClient = createClient<Database>(
			process.env.PUBLIC_SUPABASE_URL!,
			process.env.PUBLIC_SUPABASE_ANON_KEY!,
			{ auth: { persistSession: false, autoRefreshToken: false } }
		);
		const signInCheck = await verifyClient.auth.signInWithPassword({
			email: targetEmail,
			password: resetPasswordDirect
		});
		expect(signInCheck.error).toBeNull();

		// 4. Break-glass grant records permission_source = 'system'
		const bgContext = await browser.newContext();
		try {
			const bgPage = await bgContext.newPage();
			await signInWithCredentials(bgPage, bgEmail, bgPassword);

			const b4 = await fetchBoundaries();
			const bgRes = await postSvelteKitAction(bgPage, '/setting/admin/users?/resetPassword', {
				id: targetUserId,
				password: resetPasswordBreakGlass
			});
			expect(bgRes.actionType).toBe('success');

			const pair4 = await waitCorrelatedReset(b4, bgUserId);
			expect(pair4.appRow.request_id).toBe(pair4.auditRow.request_id);
			expect(pair4.auditRow).toMatchObject({
				user_id: bgUserId,
				actor_ref: bgUserId,
				action: 'password_reset',
				resource_type: 'user',
				resource_id: targetUserId,
				details: { result: 'success', permission_source: 'system' }
			});
			expect(pair4.appRow).toMatchObject({
				actor_user_id: bgUserId,
				actor_ref: bgUserId,
				event_name: 'user.password_reset',
				feature_area: 'admin.users',
				outcome: 'success',
				permission_key: 'user.update',
				permission_source: 'system',
				resource_type: 'user',
				resource_id: targetUserId,
				metadata: { result: 'success' }
			});
			expect(JSON.stringify(pair4)).not.toContain(resetPasswordBreakGlass);
		} finally {
			await bgContext.close();
		}

		const healthAfter = await readHealthCounters(request);
		expect(healthAfter.auditWriteFailures).toBe(healthBefore.auditWriteFailures);
		expect(healthAfter.appEventWriteFailures).toBe(healthBefore.appEventWriteFailures);
	} finally {
		if (createdAuditIds.length > 0) {
			await dbAdmin.from('audit_log').delete().in('id', createdAuditIds);
		}
		if (createdAppIds.length > 0) {
			await dbAdmin.from('app_events').delete().in('id', createdAppIds);
		}
		if (bgUserId) {
			await dbAdmin.from('user_role_assignments').delete().eq('user_id', bgUserId);
			await dbAdmin.from('users').delete().eq('id', bgUserId);
			await dbAdmin.auth.admin.deleteUser(bgUserId);
		}
		if (targetUserId) {
			await dbAdmin.from('users').delete().eq('id', targetUserId);
			await dbAdmin.auth.admin.deleteUser(targetUserId);
		}
		if (bgRoleId !== null) {
			await dbAdmin.from('role_permissions').delete().eq('role_id', bgRoleId);
			await dbAdmin.from('roles').delete().eq('id', bgRoleId);
		}
	}
});

test('self-service changePassword persists correlated outcomes and confirms single-row timestamp update', async ({
	page,
	request,
	dbAdmin
}) => {
	const suffix = randomBytes(6).toString('hex');
	const email = `pw-self-${suffix}@example.test`;
	const password1 = `SelfOne!9-${randomUUID()}`;
	const password2 = `SelfTwo!9-${randomUUID()}`;
	const password3 = `SelfThree!9-${randomUUID()}`;
	const wrongPassword = `Wrong!9-${randomUUID()}`;
	const staleTimestamp = '2020-01-01T00:00:00.000Z';

	let userId: string | null = null;
	let roleId: number | null = null;
	const createdAuditIds: number[] = [];
	const createdAppIds: number[] = [];

	try {
		const roleRes = await dbAdmin
			.from('roles')
			.insert({ role_name: `pw-self-role-${suffix}` })
			.select('id')
			.single();
		if (roleRes.error) throw roleRes.error;
		roleId = roleRes.data.id;

		const permRes = await dbAdmin
			.from('role_permissions')
			.insert([{ role_id: roleId, permission_key: 'patient.read' }]);
		if (permRes.error) throw permRes.error;

		const createdUser = await dbAdmin.auth.admin.createUser({
			email,
			password: password1,
			email_confirm: true,
			user_metadata: { username: `pw-self-${suffix}` }
		});
		if (createdUser.error || !createdUser.data.user) {
			throw createdUser.error ?? new Error('Failed to create self-change user');
		}
		userId = createdUser.data.user.id;

		const assignRes = await dbAdmin.from('user_role_assignments').insert({
			user_id: userId,
			role_id: roleId,
			reason: 'Self password change persistence test'
		});
		if (assignRes.error) throw assignRes.error;

		const healthBefore = await readHealthCounters(request);
		await signInWithCredentials(page, email, password1);

		// Set an older timestamp after sign-in so we can confirm the request-scoped update writes a new one.
		const stampRes = await dbAdmin
			.from('users')
			.update({ password_changed_at: staleTimestamp })
			.eq('id', userId);
		if (stampRes.error) throw stampRes.error;

		const fetchBoundaries = async () => {
			const [auditMax, appMax] = await Promise.all([
				dbAdmin.from('audit_log').select('id').order('id', { ascending: false }).limit(1),
				dbAdmin.from('app_events').select('id').order('id', { ascending: false }).limit(1)
			]);
			return {
				auditId: auditMax.data?.[0]?.id ?? 0,
				appId: appMax.data?.[0]?.id ?? 0
			};
		};

		const waitCorrelatedChange = async (boundary: { auditId: number; appId: number }) => {
			let auditRow: any = null;
			let appRow: any = null;

			await expect
				.poll(async () => {
					const [audits, apps] = await Promise.all([
						dbAdmin
							.from('audit_log')
							.select(
								'id, user_id, actor_ref, request_id, action, resource_type, resource_id, details'
							)
							.gt('id', boundary.auditId)
							.eq('action', 'password_change')
							.eq('actor_ref', userId!),
						dbAdmin
							.from('app_events')
							.select(
								'id, actor_user_id, actor_ref, request_id, event_name, feature_area, outcome, permission_key, permission_source, resource_type, resource_id, metadata'
							)
							.gt('id', boundary.appId)
							.eq('event_name', 'user.password_change')
							.eq('actor_ref', userId!)
					]);
					if (audits.error) throw audits.error;
					if (apps.error) throw apps.error;
					auditRow = audits.data[0] ?? null;
					appRow = apps.data[0] ?? null;
					return audits.data.length === 1 && apps.data.length === 1;
				})
				.toBe(true);

			createdAuditIds.push(auditRow.id);
			createdAppIds.push(appRow.id);
			return { auditRow, appRow };
		};

		// 1. Validation failure (mismatched confirmPassword)
		const b1 = await fetchBoundaries();
		const resValidation = await postSvelteKitAction(
			page,
			'/setting/manage/account?/changePassword',
			{
				currentPassword: password1,
				newPassword: password2,
				confirmPassword: 'Mismatch!9-Different'
			}
		);
		expect(resValidation.actionType).toBe('failure');
		expect(resValidation.actionStatus).toBe(400);

		const pair1 = await waitCorrelatedChange(b1);
		expect(pair1.auditRow.request_id).toEqual(expect.stringMatching(UUID_PATTERN));
		expect(pair1.appRow.request_id).toBe(pair1.auditRow.request_id);
		expect(pair1.auditRow).toMatchObject({
			user_id: userId,
			actor_ref: userId,
			action: 'password_change',
			resource_type: 'user',
			resource_id: userId,
			details: { result: 'validation_failed', permission_source: 'none' }
		});
		expect(pair1.appRow).toMatchObject({
			actor_user_id: userId,
			actor_ref: userId,
			event_name: 'user.password_change',
			feature_area: 'account',
			outcome: 'failed',
			permission_key: null,
			permission_source: 'none',
			resource_type: 'user',
			resource_id: userId,
			metadata: { result: 'validation_failed' }
		});

		// 2. Rejected current password against real Auth API
		const b2 = await fetchBoundaries();
		const resRejected = await postSvelteKitAction(page, '/setting/manage/account?/changePassword', {
			currentPassword: wrongPassword,
			newPassword: password2,
			confirmPassword: password2
		});
		expect(resRejected.actionType).toBe('failure');
		expect(resRejected.actionStatus).toBe(400);
		expect(resRejected.rawText).toContain('Current password is incorrect');

		const pair2 = await waitCorrelatedChange(b2);
		expect(pair2.appRow.request_id).toBe(pair2.auditRow.request_id);
		expect(pair2.auditRow.details).toEqual({
			result: 'current_password_rejected',
			permission_source: 'none'
		});
		expect(pair2.appRow).toMatchObject({
			outcome: 'failed',
			permission_key: null,
			permission_source: 'none',
			metadata: { result: 'current_password_rejected' }
		});

		// 3. Full success updates password_changed_at through request-scoped RLS policy
		const b3 = await fetchBoundaries();
		const resSuccess = await postSvelteKitAction(page, '/setting/manage/account?/changePassword', {
			currentPassword: password1,
			newPassword: password2,
			confirmPassword: password2
		});
		expect(resSuccess.actionType).toBe('success');

		const pair3 = await waitCorrelatedChange(b3);
		expect(pair3.appRow.request_id).toBe(pair3.auditRow.request_id);
		expect(pair3.auditRow).toMatchObject({
			user_id: userId,
			actor_ref: userId,
			action: 'password_change',
			resource_type: 'user',
			resource_id: userId,
			details: { result: 'success', permission_source: 'none' }
		});
		expect(pair3.appRow).toMatchObject({
			actor_user_id: userId,
			actor_ref: userId,
			event_name: 'user.password_change',
			feature_area: 'account',
			outcome: 'success',
			permission_key: null,
			permission_source: 'none',
			resource_type: 'user',
			resource_id: userId,
			metadata: { result: 'success' }
		});

		const serializedSuccess = JSON.stringify(pair3);
		for (const secret of [password1, password2, email]) {
			expect(serializedSuccess).not.toContain(secret);
		}

		const afterStamp = await dbAdmin
			.from('users')
			.select('password_changed_at')
			.eq('id', userId)
			.single();
		expect(afterStamp.error).toBeNull();
		expect(Date.parse(afterStamp.data!.password_changed_at!)).toBeGreaterThan(
			Date.parse(staleTimestamp)
		);

		// 4. Zero-row timestamp update (missing public.users profile row) reports partial_completion
		await dbAdmin.from('user_role_assignments').delete().eq('user_id', userId);
		const delProfile = await dbAdmin.from('users').delete().eq('id', userId);
		if (delProfile.error) throw delProfile.error;

		const b4 = await fetchBoundaries();
		const resPartial = await postSvelteKitAction(page, '/setting/manage/account?/changePassword', {
			currentPassword: password2,
			newPassword: password3,
			confirmPassword: password3
		});
		expect(resPartial.actionType).toBe('failure');
		expect(resPartial.actionStatus).toBe(500);
		expect(resPartial.rawText).toContain(
			'Your password was changed, but your account status could not be updated.'
		);

		const pair4 = await waitCorrelatedChange(b4);
		expect(pair4.appRow.request_id).toBe(pair4.auditRow.request_id);
		expect(pair4.auditRow).toMatchObject({
			user_id: null,
			actor_ref: userId,
			action: 'password_change',
			resource_type: 'user',
			resource_id: userId,
			details: { result: 'partial_completion', permission_source: 'none' }
		});
		expect(pair4.appRow).toMatchObject({
			actor_user_id: null,
			actor_ref: userId,
			event_name: 'user.password_change',
			feature_area: 'account',
			outcome: 'failed',
			permission_key: null,
			permission_source: 'none',
			resource_type: 'user',
			resource_id: userId,
			metadata: { result: 'partial_completion' }
		});
		expect(JSON.stringify(pair4)).not.toContain(password2);
		expect(JSON.stringify(pair4)).not.toContain(password3);

		const healthAfter = await readHealthCounters(request);
		expect(healthAfter.auditWriteFailures).toBe(healthBefore.auditWriteFailures);
		expect(healthAfter.appEventWriteFailures).toBe(healthBefore.appEventWriteFailures);
	} finally {
		if (createdAuditIds.length > 0) {
			await dbAdmin.from('audit_log').delete().in('id', createdAuditIds);
		}
		if (createdAppIds.length > 0) {
			await dbAdmin.from('app_events').delete().in('id', createdAppIds);
		}
		if (userId) {
			await dbAdmin.from('user_role_assignments').delete().eq('user_id', userId);
			await dbAdmin.from('users').delete().eq('id', userId);
			await dbAdmin.auth.admin.deleteUser(userId);
		}
		if (roleId !== null) {
			await dbAdmin.from('role_permissions').delete().eq('role_id', roleId);
			await dbAdmin.from('roles').delete().eq('id', roleId);
		}
	}
});
