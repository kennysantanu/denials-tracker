import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import {
	correctAuthorization,
	createAuthorization,
	deleteAuthorization,
	getAuthorization,
	listAuthorizations,
	listRenewals,
	mapAuthorizationRpcError,
	printRenewals,
	receiveAuthorizationRenewal,
	requestAuthorizationRenewal,
	setAuthorizationClosed,
	resetAuthorizationRenewalToRequested,
	undoAuthorizationRequest,
	updateAuthorization
} from '../../src/lib/server/db/authorizations';
import { expect, signIn, test, userClient } from './fixtures';
import { restoreAuthorizationCreateAuditSchema, runTestDbSql } from './dbSql';

const TODAY = '2026-12-16';
const AUDIT_CTX = {
	ipAddress: '203.0.113.42',
	userAgent: 'AuthorizationOpsE2E/1.0'
};

const AUTHORIZATION_RPC_SIGNATURES = [
	'public.search_authorizations(text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer, text, text)',
	'public.get_authorization_detail(bigint, date)',
	'public.list_authorization_renewals(date, date, bigint, bigint, text, date, boolean, integer, integer, integer)',
	'public.print_authorization_renewals(date, date, bigint, bigint, text, date, boolean)',
	'public.create_authorization(bigint, jsonb, jsonb, text, text)',
	'public.update_authorization(bigint, timestamptz, jsonb, text, text)',
	'public.set_authorization_closed(bigint, timestamptz, boolean, text, text)',
	'public.delete_authorization(bigint, timestamptz, text, text)',
	'public.request_authorization_renewal(bigint, timestamptz, text, text)',
	'public.undo_authorization_request(bigint, timestamptz, text, text)',
	'public.receive_authorization_renewal(bigint, timestamptz, jsonb, text, text)',
	'public.reset_authorization_renewal_to_requested(bigint, timestamptz, text, text)'
] as const;

interface CleanupTracker {
	patientIds: number[];
	facilityIds: number[];
	insuranceIds: number[];
	userIds: string[];
	roleIds: number[];
}

function createTracker(): CleanupTracker {
	return {
		patientIds: [],
		facilityIds: [],
		insuranceIds: [],
		userIds: [],
		roleIds: []
	};
}

async function cleanupTracker(dbAdmin: SupabaseClient<Database>, tracker: CleanupTracker) {
	// Also discover any inline-created patients linked through tracked facilities
	if (tracker.facilityIds.length > 0) {
		const { data: extraAuths } = await dbAdmin
			.from('authorizations')
			.select('patient_id')
			.in('facility_id', tracker.facilityIds);
		for (const row of extraAuths ?? []) {
			if (!tracker.patientIds.includes(row.patient_id)) {
				tracker.patientIds.push(row.patient_id);
			}
		}
	}
	for (const patientId of tracker.patientIds) {
		const { error } = await dbAdmin.from('authorizations').delete().eq('patient_id', patientId);
		if (error) throw error;
	}
	if (tracker.patientIds.length > 0) {
		const { error } = await dbAdmin.from('patients').delete().in('id', tracker.patientIds);
		if (error) throw error;
	}
	if (tracker.facilityIds.length > 0) {
		const { error } = await dbAdmin.from('facilities').delete().in('id', tracker.facilityIds);
		if (error) throw error;
	}
	if (tracker.insuranceIds.length > 0) {
		const { error } = await dbAdmin.from('insurances').delete().in('id', tracker.insuranceIds);
		if (error) throw error;
	}
	for (const userId of tracker.userIds) {
		await dbAdmin.from('user_role_assignments').delete().eq('user_id', userId);
		await dbAdmin.from('users').delete().eq('id', userId);
		await dbAdmin.auth.admin.deleteUser(userId);
	}
	for (const roleId of tracker.roleIds) {
		await dbAdmin.from('role_permissions').delete().eq('role_id', roleId);
		await dbAdmin.from('roles').delete().eq('id', roleId);
	}
}

async function createFixtures(dbAdmin: SupabaseClient<Database>, tracker: CleanupTracker) {
	const tag = randomUUID().slice(0, 8);
	const patientRes = await dbAdmin
		.from('patients')
		.insert({
			first_name: `Alex-${tag}`,
			last_name: `Dialysis-${tag}`,
			date_of_birth: '1980-06-15',
			is_active: true
		})
		.select()
		.single();
	if (patientRes.error) throw patientRes.error;
	tracker.patientIds.push(patientRes.data.id);

	const facilityRes = await dbAdmin
		.from('facilities')
		.insert({ name: `Facility-${tag}` })
		.select()
		.single();
	if (facilityRes.error) throw facilityRes.error;
	tracker.facilityIds.push(facilityRes.data.id);

	const insuranceRes = await dbAdmin
		.from('insurances')
		.insert({ name: `Insurance-${tag}` })
		.select()
		.single();
	if (insuranceRes.error) throw insuranceRes.error;
	tracker.insuranceIds.push(insuranceRes.data.id);

	return {
		tag,
		patient: patientRes.data,
		facility: facilityRes.data,
		insurance: insuranceRes.data
	};
}

async function createUserWithPermissions(
	dbAdmin: SupabaseClient<Database>,
	tracker: CleanupTracker,
	permissions: string[]
) {
	const suffix = randomUUID().slice(0, 8);
	const email = `auth-ops-${suffix}@example.test`;
	const password = `TestPass!${suffix}99`;

	const roleRes = await dbAdmin
		.from('roles')
		.insert({ role_name: `AuthOpsRole-${suffix}` })
		.select()
		.single();
	if (roleRes.error) throw roleRes.error;
	tracker.roleIds.push(roleRes.data.id);

	if (permissions.length > 0) {
		const permRes = await dbAdmin.from('role_permissions').insert(
			permissions.map((permission_key) => ({
				role_id: roleRes.data.id,
				permission_key
			}))
		);
		if (permRes.error) throw permRes.error;
	}

	const created = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true
	});
	if (created.error || !created.data.user) throw created.error;
	const userId = created.data.user.id;
	tracker.userIds.push(userId);

	const profileRes = await dbAdmin.from('users').upsert({
		id: userId,
		username: `auth_ops_${suffix}`
	});
	if (profileRes.error) throw profileRes.error;

	const assignRes = await dbAdmin.from('user_role_assignments').insert({
		user_id: userId,
		role_id: roleRes.data.id
	});
	if (assignRes.error) throw assignRes.error;

	const client = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false }
		}
	);
	const signInRes = await client.auth.signInWithPassword({ email, password });
	if (signInRes.error) throw signInRes.error;

	return { client, userId };
}

test('SQL status boundaries, incomplete records, search escaping, renewal membership, and history ordering', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);

		// 1. Create pending records (minimal, missing auth_number, missing dates) + closed pending
		const pendingMinimal = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					renew_on: '2026-12-10'
				}
			},
			AUDIT_CTX
		);
		expect(pendingMinimal.error).toBeNull();
		const pendingMinimalId = pendingMinimal.data!;

		const pendingMissingAuth = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: '   ',
					start_date: '2026-12-01',
					end_date: '2026-12-20',
					renew_on: '2026-12-16'
				}
			},
			AUDIT_CTX
		);
		expect(pendingMissingAuth.error).toBeNull();
		const pendingMissingAuthId = pendingMissingAuth.data!;

		const pendingMissingDates = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `AUTH%_${tag}`,
					member_id: `MEM_${tag}\\9`
				}
			},
			AUDIT_CTX
		);
		expect(pendingMissingDates.error).toBeNull();
		const pendingMissingDatesId = pendingMissingDates.data!;

		// An incomplete record with a past end date is Expired.
		const pendingPastEndDate = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: null,
					start_date: '2026-11-01',
					end_date: '2026-12-01',
					renew_on: '2026-11-15'
				}
			},
			AUDIT_CTX
		);
		expect(pendingPastEndDate.error).toBeNull();
		const pendingPastEndDateId = pendingPastEndDate.data!;

		// 2. Create date-boundary records (today = 2026-12-16)
		const createDated = async (overrides: {
			auth_number: string;
			start_date: string;
			end_date: string;
			renew_on: string | null;
			qty?: number | null;
		}) => {
			const res = await createAuthorization(
				adminDb,
				{
					patient: { mode: 'existing', patientId: patient.id },
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: overrides.auth_number,
						member_id: `M-${tag}`,
						qty: overrides.qty ?? 36,
						start_date: overrides.start_date,
						end_date: overrides.end_date,
						renew_on: overrides.renew_on,
						request_method: 'Online'
					}
				},
				AUDIT_CTX
			);
			expect(res.error).toBeNull();
			return res.data!;
		};

		const activeId = await createDated({
			auth_number: `ACT-${tag}`,
			start_date: '2026-12-01',
			end_date: '2027-01-16',
			renew_on: '2027-01-10',
			qty: 9999
		});

		const expiringSoonId = await createDated({
			auth_number: `EXP30-${tag}`,
			start_date: '2026-12-01',
			end_date: '2027-01-15',
			renew_on: '2027-01-10',
			qty: 3
		});

		const endTodayId = await createDated({
			auth_number: `ENDTODAY-${tag}`,
			start_date: '2026-12-01',
			end_date: '2026-12-16',
			renew_on: '2026-12-20'
		});

		const renewalDueTodayId = await createDated({
			auth_number: `DUE-${tag}`,
			start_date: '2026-12-01',
			end_date: '2026-12-31',
			renew_on: '2026-12-16' // due today, not overdue
		});

		const expiredOverdueId = await createDated({
			auth_number: `OVD-${tag}`,
			start_date: '2026-11-01',
			end_date: '2026-12-15',
			renew_on: '2026-12-10' // expired and overdue
		});

		const futureStartId = await createDated({
			auth_number: `FUT-${tag}`,
			start_date: '2027-01-01',
			end_date: '2027-01-10',
			renew_on: null
		});

		// Verify statuses via search_authorizations
		for (const [sortArgs, field] of [
			[{ p_sort: 'actions' }, 'sort'],
			[{ p_sort: 'patient', p_sort_dir: 'up' }, 'dir']
		] as const) {
			const invalidSort = await adminDb.rpc('search_authorizations', {
				p_today: TODAY,
				...sortArgs
			});
			expect(invalidSort.error).toMatchObject({
				code: '22023',
				hint: 'validation_error',
				details: field
			});
		}

		const allRes = await listAuthorizations(
			adminDb,
			{ patientId: patient.id, closed: 'all', pageSize: 50 },
			TODAY
		);
		expect(allRes.error).toBeNull();
		const byId = new Map(allRes.data!.rows.map((r) => [r.id, r]));

		expect(byId.get(pendingMinimalId)).toMatchObject({
			status: 'active',
			progress: 'not_requested',
			starts_in_future: false,
			is_overdue: false
		});
		expect(byId.get(pendingMissingAuthId)).toMatchObject({
			status: 'active',
			is_overdue: false
		});
		expect(byId.get(pendingMissingDatesId)).toMatchObject({
			status: 'active',
			is_overdue: false
		});
		expect(byId.get(pendingPastEndDateId)).toMatchObject({
			status: 'expired',
			is_overdue: false
		});
		expect(byId.get(activeId)).toMatchObject({
			status: 'active',
			starts_in_future: false,
			is_overdue: false
		});
		expect(byId.get(expiringSoonId)).toMatchObject({ status: 'active', is_overdue: false });
		expect(byId.get(endTodayId)).toMatchObject({ status: 'active', is_overdue: false });
		expect(byId.get(renewalDueTodayId)).toMatchObject({
			status: 'active',
			is_overdue: false
		});
		expect(byId.get(expiredOverdueId)).toMatchObject({ status: 'expired', is_overdue: true });
		expect(byId.get(futureStartId)).toMatchObject({
			status: 'active',
			starts_in_future: true,
			is_overdue: false
		});

		// Closing an incomplete authorization sets its status to Closed.
		const closePending = await setAuthorizationClosed(
			adminDb,
			{
				id: pendingMinimalId,
				expectedUpdatedAt: byId.get(pendingMinimalId)!.updated_at,
				closed: true
			},
			AUDIT_CTX
		);
		expect(closePending.error).toBeNull();
		const closedDetail = await getAuthorization(adminDb, pendingMinimalId, TODAY);
		expect(closedDetail.error).toBeNull();
		expect(closedDetail.data!.authorization.status).toBe('closed');

		// Filling the authorization number preserves its date-derived status.
		const completePending = await updateAuthorization(
			adminDb,
			{
				id: pendingMissingAuthId,
				expectedUpdatedAt: byId.get(pendingMissingAuthId)!.updated_at,
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `DONE-${tag}`,
					start_date: '2026-12-01',
					end_date: '2026-12-20',
					renew_on: '2026-12-25'
				}
			},
			AUDIT_CTX
		);
		expect(completePending.error).toBeNull();
		const completedDetail = await getAuthorization(adminDb, pendingMissingAuthId, TODAY);
		expect(completedDetail.data!.authorization.status).toBe('active');

		const decRenewals = await listRenewals(
			adminDb,
			{
				monthStart: '2026-12-01',
				nextMonthStart: '2027-01-01',
				facilityId: facility.id,
				includeEarlier: true
			},
			TODAY
		);
		expect(decRenewals.error).toBeNull();
		expect(decRenewals.data!.datedRows.map((r) => r.id)).toEqual([
			pendingPastEndDateId,
			expiredOverdueId,
			renewalDueTodayId,
			endTodayId,
			pendingMissingAuthId
		]);
		expect(decRenewals.data!.noRenewalDateRows.map((r) => r.id)).toEqual([
			pendingMissingDatesId,
			futureStartId
		]);
		expect(decRenewals.data!.datedRows.find((r) => r.id === pendingPastEndDateId)?.is_overdue).toBe(
			true
		);
		expect(decRenewals.data!.datedRows.find((r) => r.id === renewalDueTodayId)?.is_overdue).toBe(
			false
		);
		expect(decRenewals.data!.noRenewalDateRows.every((r) => !r.is_overdue)).toBe(true);

		// Verify search by Last, First and literal escaped ILIKE (%, _, \)
		const byLastFirst = await listAuthorizations(
			adminDb,
			{
				search: `Dialysis-${tag}, Alex-${tag}`,
				facilityId: facility.id,
				status: 'expired'
			},
			TODAY
		);
		expect(byLastFirst.error).toBeNull();
		expect(byLastFirst.data!.rows.map((r) => r.id).sort((a, b) => a - b)).toEqual(
			[expiredOverdueId, pendingPastEndDateId].sort((a, b) => a - b)
		);

		const byLiteralEscaped = await listAuthorizations(
			adminDb,
			{ search: `AUTH%_${tag}`, facilityId: facility.id },
			TODAY
		);
		expect(byLiteralEscaped.error).toBeNull();
		expect(byLiteralEscaped.data!.rows.map((r) => r.id)).toEqual([pendingMissingDatesId]);

		// Unescaped '_' in AUTH__<tag> would match '%' in literal AUTH%_<tag>; escaped literal must not
		const underscoreWildcardDoesNotMatch = await listAuthorizations(
			adminDb,
			{ search: `AUTH__${tag}`, facilityId: facility.id },
			TODAY
		);
		expect(underscoreWildcardDoesNotMatch.error).toBeNull();
		expect(underscoreWildcardDoesNotMatch.data!.rows).toEqual([]);

		// Unescaped '%' in ACT%<tag> would match '-' in ACT-<tag>; escaped literal must not
		const percentWildcardDoesNotMatch = await listAuthorizations(
			adminDb,
			{ search: `ACT%${tag}`, facilityId: facility.id },
			TODAY
		);
		expect(percentWildcardDoesNotMatch.error).toBeNull();
		expect(percentWildcardDoesNotMatch.data!.rows).toEqual([]);

		const byBackslashEscaped = await listAuthorizations(
			adminDb,
			{ search: `MEM_${tag}\\9`, facilityId: facility.id },
			TODAY
		);
		expect(byBackslashEscaped.error).toBeNull();
		expect(byBackslashEscaped.data!.rows.map((r) => r.id)).toEqual([pendingMissingDatesId]);

		const detailForActive = await getAuthorization(adminDb, activeId, TODAY);
		expect(detailForActive.error).toBeNull();
		expect(detailForActive.data!.history.map((h) => h.id)).toEqual([
			pendingMissingDatesId,
			pendingMinimalId,
			expiringSoonId,
			futureStartId,
			renewalDueTodayId,
			pendingMissingAuthId,
			endTodayId,
			expiredOverdueId,
			pendingPastEndDateId
		]);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('inline patient creation, correlated audit rows with IP/UA, validation rejects, and missing audit context abort', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const { tag, facility, insurance, patient } = await createFixtures(dbAdmin, tracker);

		// 1. Atomic inline patient + pending authorization creation
		const inlineRes = await createAuthorization(
			adminDb,
			{
				patient: {
					mode: 'new',
					firstName: 'InlineFirst',
					lastName: `InlineLast-${tag}`,
					dateOfBirth: '1972-08-19'
				},
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					notes: 'Waiting on payer approval'
				}
			},
			{ ipAddress: '2001:db8::42', userAgent: 'A'.repeat(600) }
		);
		expect(inlineRes.error).toBeNull();
		const newAuthId = inlineRes.data!;

		const detail = await getAuthorization(adminDb, newAuthId, TODAY);
		expect(detail.error).toBeNull();
		const createdPatientId = detail.data!.authorization.patient_id;
		tracker.patientIds.push(createdPatientId);
		expect(detail.data!.authorization.status).toBe('active');
		expect(detail.data!.authorization.patient_last_name).toBe(`InlineLast-${tag}`);

		// Verify correlated audit rows share one request_id, validated IPv6, and 512-char capped UA
		const auditRows = await dbAdmin
			.from('audit_log')
			.select('action, resource_type, resource_id, request_id, ip_address, user_agent, details')
			.in('resource_id', [String(createdPatientId), String(newAuthId)])
			.in('resource_type', ['patient', 'dialysis_authorization'])
			.order('id');
		expect(auditRows.error).toBeNull();
		const matchingAudits = (auditRows.data ?? []).filter(
			(row) =>
				(row.resource_type === 'patient' && row.resource_id === String(createdPatientId)) ||
				(row.resource_type === 'dialysis_authorization' && row.resource_id === String(newAuthId))
		);
		expect(matchingAudits).toHaveLength(2);
		expect(matchingAudits[0].request_id).toBeTruthy();
		expect(matchingAudits[0].request_id).toBe(matchingAudits[1].request_id);
		expect(matchingAudits[0].ip_address).toBe('2001:db8::42');
		expect(matchingAudits[0].user_agent).toHaveLength(512);
		expect(matchingAudits[0].details).toEqual({});
		expect(matchingAudits[1].details).toEqual({});

		// 2. Reject unknown key in p_fields & decimal qty & one-sided dates
		const badKey = await adminDb.rpc('create_authorization', {
			p_patient_id: patient.id,
			p_new_patient: null,
			p_fields: {
				facility_id: facility.id,
				insurance_id: insurance.id,
				is_closed: true
			},
			p_ip_address: AUDIT_CTX.ipAddress,
			p_user_agent: AUDIT_CTX.userAgent
		});
		expect(badKey.error?.code).toBe('22023');

		const decimalQty = await adminDb.rpc('create_authorization', {
			p_patient_id: patient.id,
			p_new_patient: null,
			p_fields: {
				facility_id: facility.id,
				insurance_id: insurance.id,
				qty: 12.5
			},
			p_ip_address: AUDIT_CTX.ipAddress,
			p_user_agent: AUDIT_CTX.userAgent
		});
		expect(decimalQty.error?.code).toBe('22023');

		// 3. Reject archived patient create
		await dbAdmin.from('patients').update({ is_active: false }).eq('id', patient.id);
		const archivedCreate = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: { facility_id: facility.id, insurance_id: insurance.id }
			},
			AUDIT_CTX
		);
		expect(archivedCreate.error?.code).toBe('P0001');
		expect(mapAuthorizationRpcError(archivedCreate.error!)).toMatchObject({
			status: 409,
			code: 'archived_patient'
		});

		// Restore patient for audit-context fallback and missing-context checks
		await dbAdmin.from('patients').update({ is_active: true }).eq('id', patient.id);

		// 4. Malformed IP invokes x-forwarded-for fallback and preserves User-Agent
		const { data: sessionData } = await adminDb.auth.getSession();
		const accessToken = sessionData.session!.access_token;

		const fallbackClient = createClient<Database>(
			process.env.PUBLIC_SUPABASE_URL!,
			process.env.PUBLIC_SUPABASE_ANON_KEY!,
			{
				auth: { persistSession: false, autoRefreshToken: false },
				global: {
					headers: {
						Authorization: `Bearer ${accessToken}`,
						'x-forwarded-for': '198.51.100.77, 10.0.0.1',
						'user-agent': 'FallbackHeaderUA/1.0'
					}
				}
			}
		);
		const fallbackCreate = await createAuthorization(
			fallbackClient,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: { facility_id: facility.id, insurance_id: insurance.id }
			},
			{ ipAddress: '10.0.0.1/24', userAgent: null }
		);
		expect(fallbackCreate.error).toBeNull();
		const fallbackAudit = await dbAdmin
			.from('audit_log')
			.select('ip_address, user_agent')
			.eq('resource_type', 'dialysis_authorization')
			.eq('resource_id', String(fallbackCreate.data!))
			.single();
		expect(fallbackAudit.error).toBeNull();
		expect(fallbackAudit.data).toEqual({
			ip_address: '198.51.100.77',
			user_agent: 'FallbackHeaderUA/1.0'
		});

		// 5. Missing both IP and User-Agent after fallback aborts mutation and rolls back writes
		const emptyContextClient = createClient<Database>(
			process.env.PUBLIC_SUPABASE_URL!,
			process.env.PUBLIC_SUPABASE_ANON_KEY!,
			{
				auth: { persistSession: false, autoRefreshToken: false },
				global: {
					headers: {
						Authorization: `Bearer ${accessToken}`,
						'x-forwarded-for': 'not-an-ip',
						'user-agent': '   '
					}
				}
			}
		);
		const missingCtxCreate = await createAuthorization(
			emptyContextClient,
			{
				patient: {
					mode: 'new',
					firstName: 'Rollback',
					lastName: `NoAuditCtx-${tag}`,
					dateOfBirth: '1985-03-03'
				},
				fields: { facility_id: facility.id, insurance_id: insurance.id }
			},
			{ ipAddress: 'not-an-ip', userAgent: '   ' }
		);
		expect(missingCtxCreate.error?.code).toBe('P0001');
		expect(mapAuthorizationRpcError(missingCtxCreate.error!)).toMatchObject({
			status: 500,
			code: 'audit_context_unavailable'
		});
		const rolledBackPatient = await dbAdmin
			.from('patients')
			.select('id')
			.eq('last_name', `NoAuditCtx-${tag}`);
		expect(rolledBackPatient.data).toEqual([]);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('approval, edit, reset, close, reopen, and delete preserve independent authorization lifecycles', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);
		const fields = { facility_id: facility.id, insurance_id: insurance.id };
		const create = async (extra = {}) => {
			const result = await createAuthorization(
				adminDb,
				{ patient: { mode: 'existing', patientId: patient.id }, fields: { ...fields, ...extra } },
				AUDIT_CTX
			);
			expect(result.error).toBeNull();
			return result.data!;
		};
		const read = async (id: number) => {
			const result = await getAuthorization(adminDb, id, TODAY);
			expect(result.error).toBeNull();
			return result.data!.authorization;
		};
		const version = async (id: number) => ({ id, expectedUpdatedAt: (await read(id)).updated_at });
		const audit = async (ids: number[]) => {
			const { data, error } = await dbAdmin
				.from('audit_log')
				.select('resource_id, request_id, action, details')
				.eq('resource_type', 'dialysis_authorization')
				.in('resource_id', ids.map(String));
			expect(error).toBeNull();
			return data!;
		};
		const month = {
			monthStart: '2026-12-01',
			nextMonthStart: '2027-01-01',
			facilityId: facility.id
		};
		const january = { ...month, monthStart: '2027-01-01', nextMonthStart: '2027-02-01' };
		const id = await create({ notes: 'Retro approval' });
		const otherId = await create();
		const unrelated = await read(otherId);

		const firstRequest = await requestAuthorizationRenewal(adminDb, await version(id), AUDIT_CTX);
		expect(firstRequest.error).toBeNull();
		expect((await read(id)).progress).toBe('requested');
		expect(
			(await undoAuthorizationRequest(adminDb, await version(id), AUDIT_CTX)).error
		).toBeNull();
		const repeatUndo = await undoAuthorizationRequest(adminDb, await version(id), AUDIT_CTX);
		expect(mapAuthorizationRpcError(repeatUndo.error!)).toMatchObject({
			status: 409,
			code: 'invalid_transition'
		});
		expect(
			(await requestAuthorizationRenewal(adminDb, await version(id), AUDIT_CTX)).error
		).toBeNull();

		const before = await read(id);
		const submitted = { id, expectedUpdatedAt: before.updated_at, fields };
		const received = await receiveAuthorizationRenewal(adminDb, submitted, AUDIT_CTX);
		expect(received.error).toBeNull();
		const newId = received.data!;
		const old = await read(id);
		expect(old).toMatchObject({
			is_closed: false,
			progress: 'received',
			notes: 'Retro approval',
			auth_number: null,
			qty: null,
			start_date: null,
			end_date: null,
			renew_on: null,
			renewal_requested_at: before.renewal_requested_at
		});
		expect(Date.parse(old.renewal_received_at!)).toBeGreaterThanOrEqual(
			Date.parse(before.renewal_requested_at!)
		);
		expect(await read(newId)).toMatchObject({
			patient_id: patient.id,
			is_closed: false,
			progress: 'not_requested',
			start_date: null,
			end_date: null,
			renew_on: null,
			renewal_requested_at: null,
			renewal_received_at: null
		});
		expect(old).not.toHaveProperty('successor_id');
		expect(await read(newId)).not.toHaveProperty('renewed_from_id');
		const logs = await audit([id, newId]);
		const receiveEvent = logs.find(
			(event) => (event.details as { operation?: string }).operation === 'receive'
		);
		expect(receiveEvent).toMatchObject({
			resource_id: String(id),
			action: 'update',
			details: { operation: 'receive' }
		});
		expect(logs.filter((event) => event.request_id === receiveEvent?.request_id)).toEqual(
			expect.arrayContaining([
				receiveEvent,
				expect.objectContaining({ resource_id: String(newId), action: 'create', details: {} })
			])
		);
		expect(logs.filter((event) => event.request_id === receiveEvent?.request_id)).toHaveLength(2);

		for (const [expectedUpdatedAt, code] of [
			[before.updated_at, 'stale_record'],
			[old.updated_at, 'already_received']
		]) {
			const replay = await receiveAuthorizationRenewal(
				adminDb,
				{ ...submitted, expectedUpdatedAt },
				AUDIT_CTX
			);
			expect(mapAuthorizationRpcError(replay.error!)).toMatchObject({ status: 409, code });
		}
		expect(await audit([id, newId])).toHaveLength(logs.length);
		const deleteOld = await deleteAuthorization(adminDb, await version(id), AUDIT_CTX);
		expect(mapAuthorizationRpcError(deleteOld.error!)).toMatchObject({
			status: 409,
			code: 'renewal_receipt_exists'
		});
		expect((await deleteAuthorization(adminDb, await version(newId), AUDIT_CTX)).error).toBeNull();

		const datedId = await create({
			auth_number: `RECEIVED-${tag}`,
			qty: 12,
			start_date: '2026-10-01',
			end_date: '2026-12-15',
			renew_on: '2026-12-10'
		});
		const matchingId = await create({
			auth_number: `CONTROL-${tag}`,
			start_date: '2026-10-01',
			end_date: '2026-12-15',
			renew_on: '2026-12-10'
		});
		const direct = await receiveAuthorizationRenewal(
			adminDb,
			{ ...(await version(datedId)), fields },
			AUDIT_CTX
		);
		expect(direct.error).toBeNull();
		const dated = await read(datedId);
		expect(dated.renewal_received_at).not.toBeNull();
		expect(dated.renewal_requested_at).toBe(dated.renewal_received_at);
		expect(dated).toMatchObject({ is_closed: false, status: 'expired', is_overdue: false });
		const search = await listAuthorizations(adminDb, { patientId: patient.id }, TODAY);
		expect(search.data?.rows.find((row) => row.id === datedId)?.is_overdue).toBe(false);
		expect(search.data?.rows.find((row) => row.id === matchingId)?.is_overdue).toBe(true);
		expect((await listRenewals(adminDb, month, TODAY)).data?.datedRows).toEqual([
			expect.objectContaining({ id: datedId, renewal_status: 'renewed', is_overdue: false }),
			expect.objectContaining({ id: matchingId, renewal_status: 'not_requested', is_overdue: true })
		]);
		expect(
			(await listRenewals(adminDb, january, TODAY)).data?.datedRows.map((row) => row.id)
		).toEqual([matchingId]);

		const invalidDate = await adminDb.rpc('update_authorization', {
			p_id: datedId,
			p_expected_updated_at: dated.updated_at,
			p_fields: { start_date: null },
			p_ip_address: AUDIT_CTX.ipAddress,
			p_user_agent: AUDIT_CTX.userAgent
		});
		expect(mapAuthorizationRpcError(invalidDate.error!)).toMatchObject({ status: 400 });
		expect((await read(datedId)).updated_at).toBe(dated.updated_at);
		for (const patch of [
			{ auth_number: '   ', qty: null, renew_on: null },
			{ start_date: null, end_date: null }
		]) {
			const result = await adminDb.rpc('update_authorization', {
				p_id: datedId,
				p_expected_updated_at: (await read(datedId)).updated_at,
				p_fields: patch,
				p_ip_address: AUDIT_CTX.ipAddress,
				p_user_agent: AUDIT_CTX.userAgent
			});
			expect(result.error).toBeNull();
			const updated = await read(datedId);
			expect(updated).toMatchObject({
				...patch,
				auth_number: null,
				is_closed: false,
				renewal_requested_at: dated.renewal_requested_at,
				renewal_received_at: dated.renewal_received_at
			});
			if ('renew_on' in patch)
				expect(updated).toMatchObject({ status: 'expired', end_date: '2026-12-15' });
		}
		expect(
			(await listRenewals(adminDb, january, TODAY)).data?.noRenewalDateRows.map((row) => row.id)
		).toContain(datedId);

		for (const renewingId of [id, datedId]) {
			const current = await read(renewingId);
			const beforeCloseAudit = await audit([renewingId]);
			const close = await setAuthorizationClosed(
				adminDb,
				{ id: renewingId, expectedUpdatedAt: current.updated_at, closed: true },
				AUDIT_CTX
			);
			expect(close.error).toBeNull();
			const afterClose = await read(renewingId);
			expect(afterClose).toMatchObject({ is_closed: true, progress: 'received' });
			expect(
				(await printRenewals(adminDb, month, TODAY)).data?.rows.map((row) => row.id)
			).not.toContain(renewingId);
			const stale = await setAuthorizationClosed(
				adminDb,
				{ id: renewingId, expectedUpdatedAt: current.updated_at, closed: false },
				AUDIT_CTX
			);
			expect(mapAuthorizationRpcError(stale.error!)).toMatchObject({
				status: 409,
				code: 'stale_record'
			});
			expect(
				(
					await setAuthorizationClosed(
						adminDb,
						{ ...(await version(renewingId)), closed: false },
						AUDIT_CTX
					)
				).error
			).toBeNull();
			expect(await read(renewingId)).toMatchObject({
				is_closed: false,
				renewal_requested_at: current.renewal_requested_at,
				renewal_received_at: current.renewal_received_at
			});
			expect(
				(await printRenewals(adminDb, month, TODAY)).data?.rows.map((row) => row.id)
			).toContain(renewingId);
			expect(await audit([renewingId])).toHaveLength(beforeCloseAudit.length + 2);
		}

		expect(
			(await setAuthorizationClosed(adminDb, { ...(await version(id)), closed: true }, AUDIT_CTX))
				.error
		).toBeNull();
		for (const authNumber of [`CORRECTED-${tag}`, '   ']) {
			const corrected = await correctAuthorization(
				adminDb,
				{ ...(await version(id)), fields: { auth_number: authNumber } },
				AUDIT_CTX
			);
			expect(corrected.error).toBeNull();
			expect((await read(id)).auth_number).toBe(authNumber.trim() || null);
		}
		const afterCorrection = await read(id);
		expect(afterCorrection.renewal_received_at).toBe(old.renewal_received_at);
		const beforeResetAudit = await audit([id]);
		expect(
			(await resetAuthorizationRenewalToRequested(adminDb, await version(id), AUDIT_CTX)).error
		).toBeNull();
		expect(await read(id)).toMatchObject({
			is_closed: true,
			progress: 'requested',
			renewal_requested_at: old.renewal_requested_at,
			renewal_received_at: null
		});
		const afterResetAudit = await audit([id]);
		expect(afterResetAudit).toHaveLength(beforeResetAudit.length + 1);
		expect(afterResetAudit).toContainEqual(
			expect.objectContaining({ action: 'update', details: { operation: 'reset_to_requested' } })
		);
		const repeat = await resetAuthorizationRenewalToRequested(
			adminDb,
			await version(id),
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(repeat.error!)).toMatchObject({
			status: 409,
			code: 'not_renewed'
		});
		expect(
			(await setAuthorizationClosed(adminDb, { ...(await version(id)), closed: false }, AUDIT_CTX))
				.error
		).toBeNull();
		const renewedAgain = await receiveAuthorizationRenewal(
			adminDb,
			{ ...(await version(id)), fields },
			AUDIT_CTX
		);
		expect(renewedAgain.error).toBeNull();
		expect(renewedAgain.data).not.toBe(newId);
		expect((await read(direct.data!)).progress).toBe('not_requested');
		expect(await read(otherId)).toEqual(unrelated);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('direct RPC permission checks enforce anonymous lockout, tracker read grants, patient.create, and delete grants', async ({
	dbAdmin,
	readerDb,
	deniedDb
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');
	const anonDb = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false }
		}
	);

	try {
		const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);

		// Verify PostgreSQL function privileges revoke EXECUTE from anon for all read/mutation RPCs
		for (const signature of AUTHORIZATION_RPC_SIGNATURES) {
			const anonCanExecute = runTestDbSql(
				`SELECT has_function_privilege('anon', '${signature}', 'EXECUTE');`
			);
			expect(anonCanExecute, `anon should not have EXECUTE on ${signature}`).toBe('f');
		}

		for (const signature of AUTHORIZATION_RPC_SIGNATURES) {
			expect(
				runTestDbSql(`SELECT has_function_privilege('authenticated', '${signature}', 'EXECUTE')`)
			).toBe('t');
			expect(
				runTestDbSql(`SELECT has_function_privilege('service_role', '${signature}', 'EXECUTE')`)
			).toBe('f');
		}
		for (const signature of [
			'public.list_authorization_renewals(date, date, bigint, bigint, text, text, date, boolean, integer, integer)',
			'public.print_authorization_renewals(date, date, bigint, bigint, text, text, date, boolean)',
			'authorization_internal.renewal_worklist_rows(date, date, bigint, bigint, text, text, date, boolean)',
			'public.undo_authorization_receipt(bigint, timestamptz, bigint, timestamptz, text, text)'
		]) {
			expect(runTestDbSql(`SELECT to_regprocedure('${signature}') IS NULL`)).toBe('t');
		}
		expect(
			runTestDbSql(`SELECT count(*) FROM information_schema.columns
			WHERE table_schema = 'public' AND table_name = 'authorizations'
			AND column_name IN ('renewed_from_id', 'renewal_archived_at')`)
		).toBe('0');
		expect(
			runTestDbSql(`SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.authorizations'::regclass
			AND conname IN ('authorizations_previous_same_patient', 'authorizations_not_self_renewal', 'authorizations_patient_record_unique')`)
		).toBe('0');
		expect(runTestDbSql("SELECT to_regclass('public.authorizations_one_successor') IS NULL")).toBe(
			't'
		);

		// Anonymous calls rejected (42501)
		const anonSearch = await listAuthorizations(anonDb, {}, TODAY);
		expect(anonSearch.error?.code).toBe('42501');

		const anonDetail = await getAuthorization(anonDb, 1, TODAY);
		expect(anonDetail.error?.code).toBe('42501');

		const anonRenewals = await listRenewals(
			anonDb,
			{ monthStart: '2026-12-01', nextMonthStart: '2027-01-01' },
			TODAY
		);
		expect(anonRenewals.error?.code).toBe('42501');

		const anonCreate = await createAuthorization(
			anonDb,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: { facility_id: facility.id, insurance_id: insurance.id }
			},
			AUDIT_CTX
		);
		expect(anonCreate.error?.code).toBe('42501');

		// Standard readerDb (lacks authorization.read) and deniedDb rejected (42501)
		expect((await listAuthorizations(readerDb, {}, TODAY)).error?.code).toBe('42501');
		expect((await listAuthorizations(deniedDb, {}, TODAY)).error?.code).toBe('42501');

		// Missing insurance.read denies tracker read
		const missingInsuranceUser = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read'
		]);
		expect((await listAuthorizations(missingInsuranceUser.client, {}, TODAY)).error?.code).toBe(
			'42501'
		);

		// Coordinator without patient.create and without authorization.delete
		const coordinator = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read',
			'insurance.read',
			'authorization.create',
			'authorization.update'
		]);

		// Inline patient creation denied without patient.create
		const deniedInline = await createAuthorization(
			coordinator.client,
			{
				patient: {
					mode: 'new',
					firstName: 'Blocked',
					lastName: `Inline-${tag}`,
					dateOfBirth: '1988-01-01'
				},
				fields: { facility_id: facility.id, insurance_id: insurance.id }
			},
			AUDIT_CTX
		);
		expect(deniedInline.error?.code).toBe('42501');

		// Existing-patient create and receive succeed with create and update grants.
		const createdA = await createAuthorization(
			coordinator.client,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `COORD-${tag}`,
					qty: 12,
					start_date: '2026-12-01',
					end_date: '2026-12-31',
					renew_on: '2026-12-15'
				}
			},
			AUDIT_CTX
		);
		expect(createdA.error).toBeNull();
		const idA = createdA.data!;
		let detailA = (await getAuthorization(coordinator.client, idA, TODAY)).data!.authorization;

		const deniedDelete = await deleteAuthorization(
			coordinator.client,
			{ id: idA, expectedUpdatedAt: detailA.updated_at },
			AUDIT_CTX
		);
		expect(deniedDelete.error?.code).toBe('42501');

		const receivedB = await receiveAuthorizationRenewal(
			coordinator.client,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				fields: { facility_id: facility.id, insurance_id: insurance.id }
			},
			AUDIT_CTX
		);
		expect(receivedB.error).toBeNull();
		detailA = (await getAuthorization(coordinator.client, idA, TODAY)).data!.authorization;
		const version = { id: idA, expectedUpdatedAt: detailA.updated_at };
		expect(
			(await resetAuthorizationRenewalToRequested(readerDb, version, AUDIT_CTX)).error?.code
		).toBe('42501');
		expect(
			(await setAuthorizationClosed(readerDb, { ...version, closed: false }, AUDIT_CTX)).error?.code
		).toBe('42501');
		expect(
			(await resetAuthorizationRenewalToRequested(coordinator.client, version, AUDIT_CTX)).error
		).toBeNull();

		const updateOnly = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read',
			'insurance.read',
			'authorization.update'
		]);
		const resetDetail = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;
		expect(
			(
				await receiveAuthorizationRenewal(
					updateOnly.client,
					{
						id: idA,
						expectedUpdatedAt: resetDetail.updated_at,
						fields: { facility_id: facility.id, insurance_id: insurance.id }
					},
					AUDIT_CTX
				)
			).error?.code
		).toBe('42501');
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('concurrent receive_authorization_renewal and optimistic concurrency edit vs update/undo prevent lost updates', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDbA = await userClient('admin');
	const adminDbB = await userClient('admin');

	try {
		const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);

		// 1. Two simultaneous receive_authorization_renewal calls create exactly one authorization
		const predCreate = await createAuthorization(
			adminDbA,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `RACE-PRED-${tag}`,
					qty: 36,
					start_date: '2026-10-01',
					end_date: '2026-12-31',
					renew_on: '2026-12-10'
				}
			},
			AUDIT_CTX
		);
		expect(predCreate.error).toBeNull();
		const predId = predCreate.data!;
		const predDetail = (await getAuthorization(adminDbA, predId, TODAY)).data!.authorization;

		const [receiveOne, receiveTwo] = await Promise.all([
			receiveAuthorizationRenewal(
				adminDbA,
				{
					id: predId,
					expectedUpdatedAt: predDetail.updated_at,
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: `RACE-SUCC-1-${tag}`,
						qty: 24,
						start_date: '2027-01-01',
						end_date: '2027-03-31',
						renew_on: '2027-03-10'
					}
				},
				AUDIT_CTX
			),
			receiveAuthorizationRenewal(
				adminDbB,
				{
					id: predId,
					expectedUpdatedAt: predDetail.updated_at,
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: `RACE-SUCC-2-${tag}`,
						qty: 24,
						start_date: '2027-01-01',
						end_date: '2027-03-31',
						renew_on: '2027-03-10'
					}
				},
				AUDIT_CTX
			)
		]);

		const receiveResults = [receiveOne, receiveTwo];
		const receiveSuccesses = receiveResults.filter((r) => r.error === null);
		const receiveFailures = receiveResults.filter((r) => r.error !== null);
		expect(receiveSuccesses).toHaveLength(1);
		expect(receiveFailures).toHaveLength(1);
		const mappedReceiveFailure = mapAuthorizationRpcError(receiveFailures[0].error!);
		expect(mappedReceiveFailure.status).toBe(409);
		expect(['stale_record']).toContain(mappedReceiveFailure.code);

		const createdAuthorizations = await dbAdmin
			.from('authorizations')
			.select('id, auth_number')
			.eq('patient_id', patient.id)
			.neq('id', predId)
			.is('deleted_at', null);
		expect(createdAuthorizations.error).toBeNull();
		expect(createdAuthorizations.data).toHaveLength(1);
		expect(createdAuthorizations.data![0].id).toBe(receiveSuccesses[0].data);

		const received = (await getAuthorization(adminDbA, predId, TODAY)).data!.authorization;
		const version = { id: predId, expectedUpdatedAt: received.updated_at };
		const [reset, close] = await Promise.all([
			resetAuthorizationRenewalToRequested(adminDbA, version, AUDIT_CTX),
			setAuthorizationClosed(adminDbB, { ...version, closed: true }, AUDIT_CTX)
		]);
		expect(Number(reset.error === null) + Number(close.error === null)).toBe(1);
		expect(mapAuthorizationRpcError((reset.error ?? close.error)!)).toMatchObject({
			status: 409,
			code: 'stale_record'
		});
		const raced = (await getAuthorization(adminDbA, predId, TODAY)).data!.authorization;
		expect(raced).toMatchObject({
			is_closed: close.error === null,
			renewal_received_at: reset.error === null ? null : received.renewal_received_at
		});

		// 2. Simultaneous edit vs update respects optimistic concurrency (stale_record, no lost update)
		const editTargetCreate = await createAuthorization(
			adminDbA,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `OPT-EDIT-${tag}`,
					qty: 18,
					start_date: '2026-10-01',
					end_date: '2026-12-31',
					renew_on: '2026-12-10',
					notes: 'Initial note'
				}
			},
			AUDIT_CTX
		);
		expect(editTargetCreate.error).toBeNull();
		const editTargetId = editTargetCreate.data!;
		let editTargetDetail = (await getAuthorization(adminDbA, editTargetId, TODAY)).data!
			.authorization;

		const [updateOne, updateTwo] = await Promise.all([
			updateAuthorization(
				adminDbA,
				{
					id: editTargetId,
					expectedUpdatedAt: editTargetDetail.updated_at,
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: `OPT-EDIT-${tag}`,
						qty: 18,
						start_date: '2026-10-01',
						end_date: '2026-12-31',
						renew_on: '2026-12-10',
						notes: 'Concurrent Edit A'
					}
				},
				AUDIT_CTX
			),
			updateAuthorization(
				adminDbB,
				{
					id: editTargetId,
					expectedUpdatedAt: editTargetDetail.updated_at,
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: `OPT-EDIT-${tag}`,
						qty: 18,
						start_date: '2026-10-01',
						end_date: '2026-12-31',
						renew_on: '2026-12-10',
						notes: 'Concurrent Edit B'
					}
				},
				AUDIT_CTX
			)
		]);

		const updateResults = [
			{ label: 'Concurrent Edit A', res: updateOne },
			{ label: 'Concurrent Edit B', res: updateTwo }
		];
		const updateWinners = updateResults.filter((x) => x.res.error === null);
		const updateLosers = updateResults.filter((x) => x.res.error !== null);
		expect(updateWinners).toHaveLength(1);
		expect(updateLosers).toHaveLength(1);
		expect(mapAuthorizationRpcError(updateLosers[0].res.error!)).toMatchObject({
			status: 409,
			code: 'stale_record'
		});
		editTargetDetail = (await getAuthorization(adminDbA, editTargetId, TODAY)).data!.authorization;
		expect(editTargetDetail.notes).toBe(updateWinners[0].label);

		// 3. Simultaneous edit vs undo_request respects optimistic concurrency (stale_record, no lost update)
		const reqForRace = await requestAuthorizationRenewal(
			adminDbA,
			{ id: editTargetId, expectedUpdatedAt: editTargetDetail.updated_at },
			AUDIT_CTX
		);
		expect(reqForRace.error).toBeNull();
		editTargetDetail = (await getAuthorization(adminDbA, editTargetId, TODAY)).data!.authorization;
		const noteBeforeUndoRace = editTargetDetail.notes;

		const [raceEdit, raceUndo] = await Promise.all([
			updateAuthorization(
				adminDbA,
				{
					id: editTargetId,
					expectedUpdatedAt: editTargetDetail.updated_at,
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: `OPT-EDIT-${tag}`,
						qty: 18,
						start_date: '2026-10-01',
						end_date: '2026-12-31',
						renew_on: '2026-12-10',
						notes: 'Edit vs Undo Winner'
					}
				},
				AUDIT_CTX
			),
			undoAuthorizationRequest(
				adminDbB,
				{ id: editTargetId, expectedUpdatedAt: editTargetDetail.updated_at },
				AUDIT_CTX
			)
		]);

		const editWon = raceEdit.error === null;
		const undoWon = raceUndo.error === null;
		expect(Number(editWon) + Number(undoWon)).toBe(1);
		const loserError = editWon ? raceUndo.error! : raceEdit.error!;
		expect(mapAuthorizationRpcError(loserError)).toMatchObject({
			status: 409,
			code: 'stale_record'
		});

		const afterUndoRace = (await getAuthorization(adminDbA, editTargetId, TODAY)).data!
			.authorization;
		if (editWon) {
			expect(afterUndoRace.notes).toBe('Edit vs Undo Winner');
			expect(afterUndoRace.progress).toBe('requested');
		} else {
			expect(afterUndoRace.notes).toBe(noteBeforeUndoRace);
			expect(afterUndoRace.progress).toBe('not_requested');
		}
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('inactive patients retain request, undo, reset, and close actions while approval is forbidden', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');
	try {
		const { patient, facility, insurance } = await createFixtures(dbAdmin, tracker);
		const fields = { facility_id: facility.id, insurance_id: insurance.id };
		const seeded = await dbAdmin
			.from('authorizations')
			.insert([
				{ ...fields, patient_id: patient.id },
				{ ...fields, patient_id: patient.id, renew_on: '2026-12-10' },
				{
					...fields,
					patient_id: patient.id,
					renewal_requested_at: '2026-12-01T00:00:00Z',
					renewal_received_at: '2026-12-02T00:00:00Z'
				}
			])
			.select('id, updated_at')
			.order('id');
		expect(seeded.error).toBeNull();
		expect(
			(await dbAdmin.from('patients').update({ is_active: false }).eq('id', patient.id)).error
		).toBeNull();
		const [undated, dated, renewed] = seeded.data!;
		for (const record of [undated, dated]) {
			const result = await requestAuthorizationRenewal(
				adminDb,
				{ id: record.id, expectedUpdatedAt: record.updated_at },
				AUDIT_CTX
			);
			expect(result.error).toBeNull();
			const pending = (await getAuthorization(adminDb, record.id, TODAY)).data!.authorization;
			expect(pending).toMatchObject({ progress: 'requested', patient_is_active: false });
			const undo = await undoAuthorizationRequest(
				adminDb,
				{ id: record.id, expectedUpdatedAt: pending.updated_at },
				AUDIT_CTX
			);
			expect(undo.error).toBeNull();
			const open = (await getAuthorization(adminDb, record.id, TODAY)).data!.authorization;
			const approval = await receiveAuthorizationRenewal(
				adminDb,
				{ id: record.id, expectedUpdatedAt: open.updated_at, fields },
				AUDIT_CTX
			);
			expect(mapAuthorizationRpcError(approval.error!)).toMatchObject({
				status: 409,
				code: 'archived_patient'
			});
		}
		const reset = await resetAuthorizationRenewalToRequested(
			adminDb,
			{ id: renewed.id, expectedUpdatedAt: renewed.updated_at },
			AUDIT_CTX
		);
		expect(reset.error).toBeNull();
		const requested = (await getAuthorization(adminDb, renewed.id, TODAY)).data!.authorization;
		expect(requested).toMatchObject({
			progress: 'requested',
			is_closed: false,
			renewal_received_at: null
		});
		const closed = await setAuthorizationClosed(
			adminDb,
			{ id: renewed.id, expectedUpdatedAt: requested.updated_at, closed: true },
			AUDIT_CTX
		);
		expect(closed.error).toBeNull();
		expect((await getAuthorization(adminDb, renewed.id, TODAY)).data!.authorization).toMatchObject({
			is_closed: true,
			renewal_requested_at: requested.renewal_requested_at
		});
		expect(
			(await dbAdmin.from('authorizations').select('id').eq('patient_id', patient.id)).data
		).toHaveLength(3);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

const rollbackTest = test.extend<{
	authorizationAuditSchemaFault: {
		breakCreateSchema: () => void;
		restoreCreateSchema: () => void;
	};
}>({
	authorizationAuditSchemaFault: async ({}, use) => {
		const breakCreateSchema = () => {
			runTestDbSql(
				`UPDATE public.event_payload_schema
				 SET required_keys = ARRAY['forced_rollback_probe']::text[]
				 WHERE stream = 'audit' AND event_key = 'create|dialysis_authorization';`
			);
		};
		const restoreCreateSchema = () => {
			restoreAuthorizationCreateAuditSchema();
		};
		try {
			await use({ breakCreateSchema, restoreCreateSchema });
		} finally {
			restoreCreateSchema();
		}
	}
});

rollbackTest(
	'audit write_event failure after writes rolls back inline create and renewal approval and increments app health counter',
	async ({ dbAdmin, page, request, authorizationAuditSchemaFault }) => {
		const tracker = createTracker();
		const adminDb = await userClient('admin');

		try {
			const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);
			const rollbackLastName = `AuditRollback-${tag}`;
			const rollbackAuthNumber = `RB-${tag}`;
			const appRollbackLastName = `AppAuditRollback-${tag}`;
			const appRollbackAuthNumber = `ARB-${tag}`;

			const patientAuditCountBefore = Number(
				runTestDbSql(
					`SELECT count(*) FROM public.audit_log
					 WHERE action = 'create' AND resource_type = 'patient';`
				)
			);

			const base = await createAuthorization(
				adminDb,
				{
					patient: { mode: 'existing', patientId: patient.id },
					fields: { facility_id: facility.id, insurance_id: insurance.id }
				},
				AUDIT_CTX
			);
			expect(base.error).toBeNull();
			const before = (await getAuthorization(adminDb, base.data!, TODAY)).data!.authorization;

			// Force the second write_event ('create|dialysis_authorization') inside create_authorization
			// to fail AFTER public.patients insert, public.authorizations insert, and patient audit write.
			authorizationAuditSchemaFault.breakCreateSchema();

			const failedCreate = await createAuthorization(
				adminDb,
				{
					patient: {
						mode: 'new',
						firstName: 'Rollback',
						lastName: rollbackLastName,
						dateOfBirth: '1984-04-04'
					},
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: rollbackAuthNumber
					}
				},
				AUDIT_CTX
			);
			expect(failedCreate.error).not.toBeNull();
			expect(failedCreate.error?.code).toBe('22023');
			expect(failedCreate.error?.hint).toBe('audit_write_failed');
			expect(mapAuthorizationRpcError(failedCreate.error!)).toMatchObject({
				status: 500,
				code: 'audit_write_failed'
			});

			// Both the inline patient row and the authorization row must have rolled back
			const persistedPatients = await dbAdmin
				.from('patients')
				.select('id')
				.eq('last_name', rollbackLastName);
			expect(persistedPatients.error).toBeNull();
			expect(persistedPatients.data).toEqual([]);

			const persistedAuths = await dbAdmin
				.from('authorizations')
				.select('id')
				.eq('auth_number', rollbackAuthNumber);
			expect(persistedAuths.error).toBeNull();
			expect(persistedAuths.data).toEqual([]);

			// Earlier patient create audit row inside the same RPC must also have rolled back
			const patientAuditCountAfter = Number(
				runTestDbSql(
					`SELECT count(*) FROM public.audit_log
					 WHERE action = 'create' AND resource_type = 'patient';`
				)
			);
			expect(patientAuditCountAfter).toBe(patientAuditCountBefore);
			const approval = await receiveAuthorizationRenewal(
				adminDb,
				{
					id: before.id,
					expectedUpdatedAt: before.updated_at,
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: rollbackAuthNumber
					}
				},
				AUDIT_CTX
			);
			expect(approval.error).not.toBeNull();
			expect(approval.error?.code).toBe('22023');
			expect(approval.error?.hint).toBe('audit_write_failed');
			expect(mapAuthorizationRpcError(approval.error!)).toMatchObject({
				status: 500,
				code: 'audit_write_failed'
			});
			expect((await getAuthorization(adminDb, before.id, TODAY)).data?.authorization).toEqual(
				before
			);
			expect(
				(await dbAdmin.from('authorizations').select('id').eq('patient_id', patient.id)).data
			).toEqual([{ id: before.id }]);
			expect(
				(
					await dbAdmin
						.from('audit_log')
						.select('action')
						.eq('resource_type', 'dialysis_authorization')
						.eq('resource_id', String(before.id))
				).data
			).toEqual([{ action: 'create' }]);

			// Exercise the same schema fault through the running app's authorization create action
			// and verify the process health counter increases by exactly one.
			await signIn(page, 'admin');
			const healthBeforeRes = await request.get('/api/health', { maxRedirects: 0 });
			expect(healthBeforeRes.status()).toBe(200);
			const healthBefore = (await healthBeforeRes.json()) as {
				status: string;
				auditWriteFailures: number;
				appEventWriteFailures: number;
				loginThrottleReadFailures: number;
			};

			const appActionRes = await page.request.post('/authorizations/new?/create', {
				headers: {
					Origin: 'http://127.0.0.1:4173',
					'x-sveltekit-action': 'true'
				},
				form: {
					patient_mode: 'new',
					'new_patient.first_name': 'AppRollback',
					'new_patient.last_name': appRollbackLastName,
					'new_patient.date_of_birth': '1984-04-04',
					facility_id: String(facility.id),
					insurance_id: String(insurance.id),
					auth_number: appRollbackAuthNumber
				}
			});
			const appActionPayload = (await appActionRes.json()) as {
				type: string;
				status: number;
				data: string;
			};
			expect(appActionPayload.type).toBe('failure');
			expect(appActionPayload.status).toBe(500);
			expect(appActionPayload.data).toContain('audit_write_failed');
			expect(appActionPayload.data).not.toContain('forced_rollback_probe');

			const healthAfterFaultRes = await request.get('/api/health', { maxRedirects: 0 });
			expect(healthAfterFaultRes.status()).toBe(200);
			const healthAfterFault = (await healthAfterFaultRes.json()) as {
				auditWriteFailures: number;
			};
			expect(healthAfterFault.auditWriteFailures).toBe(healthBefore.auditWriteFailures + 1);

			// Inline patient and authorization from the app action must also have rolled back
			const appPersistedPatients = await dbAdmin
				.from('patients')
				.select('id')
				.eq('last_name', appRollbackLastName);
			expect(appPersistedPatients.error).toBeNull();
			expect(appPersistedPatients.data).toEqual([]);

			const appPersistedAuths = await dbAdmin
				.from('authorizations')
				.select('id')
				.eq('auth_number', appRollbackAuthNumber);
			expect(appPersistedAuths.error).toBeNull();
			expect(appPersistedAuths.data).toEqual([]);

			// Restore schema and verify an ordinary mutation error leaves auditWriteFailures unchanged
			authorizationAuditSchemaFault.restoreCreateSchema();
			const restoredRequiredKeys = runTestDbSql(
				`SELECT array_to_string(required_keys, ',') FROM public.event_payload_schema
				 WHERE stream = 'audit' AND event_key = 'create|dialysis_authorization';`
			);
			expect(restoredRequiredKeys).toBe('');

			const ordinaryErrorRes = await page.request.post('/authorizations/new?/create', {
				headers: {
					Origin: 'http://127.0.0.1:4173',
					'x-sveltekit-action': 'true'
				},
				form: {
					patient_mode: 'existing',
					patient_id: '999999999',
					facility_id: String(facility.id),
					insurance_id: String(insurance.id),
					auth_number: `ORD-${tag}`
				}
			});
			const ordinaryPayload = (await ordinaryErrorRes.json()) as {
				type: string;
				status: number;
				data: string;
			};
			expect(ordinaryPayload.type).toBe('failure');
			expect(ordinaryPayload.status).toBe(400);
			expect(ordinaryPayload.data).toContain('validation_error');
			expect(ordinaryPayload.data).not.toContain('audit_write_failed');

			const healthAfterOrdinaryRes = await request.get('/api/health', { maxRedirects: 0 });
			expect(healthAfterOrdinaryRes.status()).toBe(200);
			const healthAfterOrdinary = (await healthAfterOrdinaryRes.json()) as {
				auditWriteFailures: number;
			};
			expect(healthAfterOrdinary.auditWriteFailures).toBe(healthAfterFault.auditWriteFailures);
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	}
);

test('renewal RPCs share date boundaries and workflow filters across independent pages', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const first = await createFixtures(dbAdmin, tracker);
		const other = await createFixtures(dbAdmin, tracker);
		const inactive = await dbAdmin
			.from('patients')
			.update({ is_active: false })
			.eq('id', other.patient.id);
		expect(inactive.error).toBeNull();
		const base = {
			patient_id: first.patient.id,
			facility_id: first.facility.id,
			insurance_id: first.insurance.id,
			is_closed: false
		};
		const requested = { renewal_requested_at: '2026-10-10T00:00:00Z' };
		const renewed = { ...requested, renewal_received_at: '2026-10-11T00:00:00Z' };
		const keys = [
			'earlier',
			'earlier-renewed',
			'start',
			'start-tie',
			'due-today',
			'next-start',
			'undated',
			'undated-requested',
			'undated-renewed',
			'closed',
			'deleted',
			'other-facility-date',
			'other-facility-undated',
			'other-insurance-date',
			'other-insurance-undated'
		];
		const created = await dbAdmin
			.from('authorizations')
			.insert(
				[
					{ ...base, ...requested, renew_on: '2026-11-30' },
					{ ...base, ...renewed, renew_on: '2026-11-30' },
					{ ...base, ...renewed, renew_on: '2026-12-01' },
					{ ...base, ...requested, renew_on: '2026-12-01' },
					{ ...base, renew_on: TODAY },
					{ ...base, renew_on: '2027-01-01' },
					base,
					{ ...base, ...requested, patient_id: other.patient.id },
					{ ...base, ...renewed },
					{ ...base, ...renewed, is_closed: true },
					{ ...base, deleted_at: '2026-11-30T00:00:00Z', renew_on: '2026-12-10' },
					{ ...base, ...requested, facility_id: other.facility.id, renew_on: '2026-12-04' },
					{ ...base, ...requested, facility_id: other.facility.id },
					{ ...base, ...requested, insurance_id: other.insurance.id, renew_on: '2026-12-04' },
					{ ...base, ...requested, insurance_id: other.insurance.id }
				].map((row, idx) => ({ ...row, auth_number: keys[idx] }))
			)
			.select('id, auth_number, updated_at');
		expect(created.error).toBeNull();
		const args = {
			p_month_start: '2026-12-01',
			p_next_month_start: '2027-01-01',
			p_today: TODAY,
			p_facility_id: first.facility.id,
			p_insurance_id: first.insurance.id
		};
		const list = await listRenewals(
			adminDb,
			{
				monthStart: args.p_month_start,
				nextMonthStart: args.p_next_month_start,
				facilityId: first.facility.id,
				insuranceId: first.insurance.id
			},
			TODAY
		);
		expect(list.error).toBeNull();
		expect(list.data!.datedRows.map((row) => row.auth_number)).toEqual([
			'earlier',
			'start',
			'start-tie',
			'due-today'
		]);
		expect(list.data!.datedRows.map((row) => row.is_overdue)).toEqual([true, false, true, false]);
		const inactiveRow = list.data!.noRenewalDateRows.find(
			(row) => row.auth_number === 'undated-requested'
		);
		expect(inactiveRow).toMatchObject({
			patient_is_active: false,
			renewal_status: 'requested',
			is_overdue: false
		});
		expect(list.data!.noRenewalDateTotal).toBe(3);

		const direct = await adminDb.rpc('list_authorization_renewals', {
			...args,
			p_renewal_status: 'requested',
			p_limit: 1,
			p_offset: 1,
			p_no_date_offset: 0
		});
		expect(direct.error).toBeNull();
		expect(direct.data).toMatchObject({
			datedRows: [
				expect.objectContaining({ auth_number: 'start-tie', renewal_status: 'requested' })
			],
			datedTotal: 2,
			noRenewalDateRows: [expect.objectContaining({ auth_number: 'undated-requested' })],
			noRenewalDateTotal: 1
		});
		const secondUndatedPage = await adminDb.rpc('list_authorization_renewals', {
			...args,
			p_renewal_status: 'requested',
			p_limit: 1,
			p_offset: 0,
			p_no_date_offset: 1
		});
		expect(secondUndatedPage.data).toMatchObject({
			datedRows: [expect.objectContaining({ auth_number: 'earlier' })],
			datedTotal: 2,
			noRenewalDateRows: [],
			noRenewalDateTotal: 1
		});

		for (const [bounds, includeEarlier, expected] of [
			[args, false, ['start', 'start-tie', 'due-today']],
			[
				{ ...args, p_month_start: '2027-01-01', p_next_month_start: '2027-02-01' },
				false,
				['next-start']
			],
			[
				{ ...args, p_month_start: '2027-01-01', p_next_month_start: '2027-02-01' },
				true,
				['earlier', 'start-tie', 'due-today', 'next-start']
			]
		] as const) {
			const response = await adminDb.rpc('list_authorization_renewals', {
				...bounds,
				p_include_earlier: includeEarlier
			});
			expect(response.error).toBeNull();
			expect(response.data).toMatchObject({
				datedRows: expected.map((name) => expect.objectContaining({ auth_number: name })),
				datedTotal: expected.length,
				noRenewalDateTotal: 3
			});
		}

		for (const [scope, matched] of [
			[{ p_facility_id: other.facility.id }, ['other-facility-date', 'other-facility-undated']],
			[{ p_insurance_id: other.insurance.id }, ['other-insurance-date', 'other-insurance-undated']],
			[{}, ['earlier', 'start-tie', 'undated-requested']]
		] as const) {
			const filters = { ...args, ...scope, p_renewal_status: 'requested' };
			const all = await adminDb.rpc('list_authorization_renewals', filters);
			expect(all.error).toBeNull();
			expect(all.data).toMatchObject({
				datedRows: matched
					.slice(0, -1)
					.map((auth_number) => expect.objectContaining({ auth_number })),
				noRenewalDateRows: [expect.objectContaining({ auth_number: matched.at(-1) })]
			});
			const printed = await adminDb.rpc('print_authorization_renewals', filters);
			expect(printed.error).toBeNull();
			expect(printed.data).toMatchObject({
				count: matched.length,
				rows: matched.map((auth_number) =>
					expect.objectContaining({ auth_number, renewal_status: 'requested' })
				)
			});
		}

		const dated = created.data!.find((row) => row.auth_number === 'start')!;
		const undated = created.data!.find((row) => row.auth_number === 'undated-renewed')!;
		expect(
			(
				await resetAuthorizationRenewalToRequested(
					adminDb,
					{ id: dated.id, expectedUpdatedAt: dated.updated_at },
					AUDIT_CTX
				)
			).error
		).toBeNull();
		expect(
			(
				await resetAuthorizationRenewalToRequested(
					adminDb,
					{ id: undated.id, expectedUpdatedAt: undated.updated_at },
					AUDIT_CTX
				)
			).error
		).toBeNull();
		const january = await listRenewals(
			adminDb,
			{
				monthStart: '2027-01-01',
				nextMonthStart: '2027-02-01',
				facilityId: first.facility.id,
				insuranceId: first.insurance.id,
				renewalStatus: 'requested'
			},
			TODAY
		);
		expect(january.data?.datedRows.map((row) => row.auth_number)).toEqual([
			'earlier',
			'start',
			'start-tie'
		]);
		expect(january.data?.noRenewalDateRows.map((row) => row.auth_number).sort()).toEqual([
			'undated-renewed',
			'undated-requested'
		]);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('print_authorization_renewals enforces privileges, minimal projection, empty result, filter parity, and returns 1001+ rows in one aggregate', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);
		const viewer = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read',
			'insurance.read'
		]);
		const missingInsuranceRead = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read'
		]);

		// Missing read grant is denied with 42501 forbidden
		const deniedRes = await printRenewals(
			missingInsuranceRead.client,
			{
				monthStart: '2026-12-01',
				nextMonthStart: '2027-01-01',
				facilityId: facility.id,
				includeEarlier: true
			},
			TODAY
		);
		expect(deniedRes.error?.code).toBe('42501');

		// Empty result returns empty array and zero count
		const emptyRes = await printRenewals(
			viewer.client,
			{
				monthStart: '2026-12-01',
				nextMonthStart: '2027-01-01',
				facilityId: facility.id,
				includeEarlier: true
			},
			TODAY
		);
		expect(emptyRes.error).toBeNull();
		expect(emptyRes.data).toEqual({ rows: [], count: 0 });

		// Create 1,001 eligible authorizations for the isolated facility to exceed PostgREST max_rows=1000
		const batchRows = Array.from({ length: 1001 }, (_, idx) => ({
			patient_id: patient.id,
			facility_id: facility.id,
			insurance_id: insurance.id,
			auth_number: idx >= 899 ? null : `00${String(idx + 1).padStart(4, '0')}-${tag}`,
			member_id: `SECRET-MEM-${idx}`,
			qty: idx >= 899 ? null : 36,
			start_date: idx >= 899 ? null : '2026-11-01',
			end_date: idx >= 899 ? null : '2026-12-31',
			renew_on: idx >= 899 ? null : idx === 0 ? '2026-11-20' : '2026-12-18',
			request_method: 'Fax',
			notes: `Sensitive note ${idx}`,
			is_closed: false
		}));

		for (let i = 0; i < batchRows.length; i += 250) {
			const insertRes = await dbAdmin.from('authorizations').insert(batchRows.slice(i, i + 250));
			if (insertRes.error) throw insertRes.error;
		}

		// Insert soft-deleted and closed controls.
		const excludedRes = await dbAdmin.from('authorizations').insert([
			{
				patient_id: patient.id,
				facility_id: facility.id,
				insurance_id: insurance.id,
				auth_number: null,
				qty: 12,
				start_date: '2026-11-01',
				end_date: '2026-12-31',
				renew_on: '2026-12-10',
				deleted_at: '2026-12-15T00:00:00Z',
				is_closed: false
			},
			{
				patient_id: patient.id,
				facility_id: facility.id,
				insurance_id: insurance.id,
				auth_number: `CLOSED-${tag}`,
				qty: 12,
				start_date: '2026-11-01',
				end_date: '2026-12-31',
				renew_on: '2026-12-10',
				is_closed: true
			}
		]);
		if (excludedRes.error) throw excludedRes.error;

		// Complete print returns all 1,001 matching rows with matching count
		const fullPrint = await printRenewals(
			viewer.client,
			{
				monthStart: '2026-12-01',
				nextMonthStart: '2027-01-01',
				facilityId: facility.id,
				insuranceId: insurance.id,
				includeEarlier: true
			},
			TODAY
		);
		expect(fullPrint.error).toBeNull();
		expect(fullPrint.countMismatch).toBeUndefined();
		expect(fullPrint.data?.count).toBe(1001);
		expect(fullPrint.data?.rows).toHaveLength(1001);

		// First row is the overdue Nov 20 row (section 0 before Dec 18 rows)
		const first = fullPrint.data!.rows[0] as unknown as Record<string, unknown>;
		expect(first.renew_on).toBe('2026-11-20');
		expect(first.is_overdue).toBe(true);
		expect(first.auth_number).toBe(`000001-${tag}`);
		expect(fullPrint.data!.rows.filter((row) => row.renew_on === null)).toHaveLength(102);
		expect(fullPrint.data!.rows.at(-1)).toMatchObject({
			renew_on: null,
			auth_number: null,
			qty: null,
			start_date: null,
			end_date: null,
			renewal_status: 'not_requested',
			is_overdue: false
		});

		// Minimal print projection excludes DOB, member_id, notes, request_method, and admin metadata
		for (const forbiddenKey of [
			'date_of_birth',
			'patient_date_of_birth',
			'member_id',
			'notes',
			'request_method',
			'created_at',
			'updated_at',
			'deleted_at',
			'renewal_requested_at',
			'renewal_received_at',
			'renewed_from_id',
			'status',
			'progress'
		]) {
			expect(first).not.toHaveProperty(forbiddenKey);
		}

		// Collect every ID from listRenewals across pages and verify exact ID parity with printRenewals
		const allFullListIds: number[] = [];
		for (let page = 1; page <= 9; page++) {
			const pageRes = await listRenewals(
				viewer.client,
				{
					monthStart: '2026-12-01',
					nextMonthStart: '2027-01-01',
					facilityId: facility.id,
					insuranceId: insurance.id,
					includeEarlier: true,
					page,
					noDatePage: page,
					pageSize: 100
				},
				TODAY
			);
			expect(pageRes.error).toBeNull();
			expect(pageRes.data?.datedTotal).toBe(899);
			expect(pageRes.data?.noRenewalDateTotal).toBe(102);
			allFullListIds.push(
				...[...pageRes.data!.datedRows, ...pageRes.data!.noRenewalDateRows].map((r) => r.id)
			);
		}
		const fullPrintIds = fullPrint.data!.rows.map((r) => r.id).sort((a, b) => a - b);
		expect(allFullListIds.sort((a, b) => a - b)).toEqual(fullPrintIds);

		// Excluding earlier drops the 1 Nov row -> 1,000 rows with exact ID parity against listRenewals
		const monthOnlyPrint = await printRenewals(
			adminDb,
			{
				monthStart: '2026-12-01',
				nextMonthStart: '2027-01-01',
				facilityId: facility.id,
				includeEarlier: false
			},
			TODAY
		);
		expect(monthOnlyPrint.error).toBeNull();
		expect(monthOnlyPrint.data?.count).toBe(1000);

		const allMonthOnlyListIds: number[] = [];
		for (let page = 1; page <= 9; page++) {
			const pageRes = await listRenewals(
				adminDb,
				{
					monthStart: '2026-12-01',
					nextMonthStart: '2027-01-01',
					facilityId: facility.id,
					includeEarlier: false,
					page,
					noDatePage: page,
					pageSize: 100
				},
				TODAY
			);
			expect(pageRes.error).toBeNull();
			expect(pageRes.data?.datedTotal).toBe(898);
			expect(pageRes.data?.noRenewalDateTotal).toBe(102);
			allMonthOnlyListIds.push(
				...[...pageRes.data!.datedRows, ...pageRes.data!.noRenewalDateRows].map((r) => r.id)
			);
		}
		const monthOnlyPrintIds = monthOnlyPrint.data!.rows.map((r) => r.id).sort((a, b) => a - b);
		expect(allMonthOnlyListIds.sort((a, b) => a - b)).toEqual(monthOnlyPrintIds);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('search_authorizations defaults to all records ordered by start_date DESC NULLS LAST, id DESC and seeds authorizations_default_view', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);

		// Verify preference seed exists with data_type = 'json'
		const seededPref = await dbAdmin
			.from('preferences')
			.select('id, name, data_type')
			.eq('name', 'authorizations_default_view')
			.single();
		expect(seededPref.error).toBeNull();
		expect(seededPref.data).toMatchObject({
			name: 'authorizations_default_view',
			data_type: 'json'
		});

		const createRow = async (fields: {
			auth_number?: string | null;
			start_date?: string | null;
			end_date?: string | null;
			renew_on?: string | null;
		}) => {
			const res = await createAuthorization(
				adminDb,
				{
					patient: { mode: 'existing', patientId: patient.id },
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: fields.auth_number ?? null,
						start_date: fields.start_date ?? null,
						end_date: fields.end_date ?? null,
						renew_on: fields.renew_on ?? null
					}
				},
				AUDIT_CTX
			);
			expect(res.error).toBeNull();
			return res.data!;
		};

		// Insert undated, older, and same-date rows in ascending ID order
		const undatedFirstId = await createRow({ auth_number: null });
		const undatedSecondId = await createRow({ auth_number: null });
		const olderClosedId = await createRow({
			auth_number: `OLD-${tag}`,
			start_date: '2026-10-01',
			end_date: '2026-12-31',
			renew_on: '2026-12-10'
		});
		const sameDateFirstId = await createRow({
			auth_number: `SAME-1-${tag}`,
			start_date: '2026-12-01',
			end_date: '2027-02-28',
			renew_on: '2027-02-01'
		});
		const sameDateSecondId = await createRow({
			auth_number: `SAME-2-${tag}`,
			start_date: '2026-12-01',
			end_date: '2027-01-31',
			renew_on: '2027-01-15'
		});
		const newestOpenId = await createRow({
			auth_number: `NEW-${tag}`,
			start_date: '2027-01-05',
			end_date: '2027-03-31',
			renew_on: '2027-03-10'
		});

		// Close olderClosedId so we verify default includes closed records
		const olderDetail = await getAuthorization(adminDb, olderClosedId, TODAY);
		expect(olderDetail.error).toBeNull();
		const closeRes = await setAuthorizationClosed(
			adminDb,
			{
				id: olderClosedId,
				expectedUpdatedAt: olderDetail.data!.authorization.updated_at,
				closed: true
			},
			AUDIT_CTX
		);
		expect(closeRes.error).toBeNull();

		const expectedOrder = [
			newestOpenId, // 2027-01-05
			sameDateSecondId, // 2026-12-01, higher id
			sameDateFirstId, // 2026-12-01, lower id
			olderClosedId, // 2026-10-01 (closed)
			undatedSecondId, // NULL start_date, higher id
			undatedFirstId // NULL start_date, lower id
		];

		// Direct RPC calls: omitted, null, blank p_closed all default to 'all'
		for (const args of [
			{ p_facility_id: facility.id, p_today: TODAY, p_limit: 25, p_offset: 0 },
			{ p_facility_id: facility.id, p_closed: null, p_today: TODAY, p_limit: 25, p_offset: 0 },
			{ p_facility_id: facility.id, p_closed: '   ', p_today: TODAY, p_limit: 25, p_offset: 0 }
		]) {
			const res = await adminDb.rpc('search_authorizations', args as any);
			expect(res.error).toBeNull();
			const parsed = res.data as unknown as { rows: { id: number }[]; total: number };
			expect(parsed.total).toBe(6);
			expect(parsed.rows.map((r) => r.id)).toEqual(expectedOrder);
		}

		// Invalid p_closed returns 22023 validation_error on closed
		const invalidClosed = await adminDb.rpc('search_authorizations', {
			p_facility_id: facility.id,
			p_closed: 'invalid',
			p_today: TODAY
		});
		expect(invalidClosed.error).toMatchObject({
			code: '22023',
			hint: 'validation_error',
			details: 'closed'
		});

		// Explicit p_closed = 'open' excludes closed; 'closed' isolates closed
		const openOnly = await listAuthorizations(
			adminDb,
			{ facilityId: facility.id, closed: 'open', pageSize: 25 },
			TODAY
		);
		expect(openOnly.error).toBeNull();
		expect(openOnly.data!.rows.map((r) => r.id)).toEqual(
			expectedOrder.filter((id) => id !== olderClosedId)
		);

		const closedOnly = await listAuthorizations(
			adminDb,
			{ facilityId: facility.id, closed: 'closed', pageSize: 25 },
			TODAY
		);
		expect(closedOnly.error).toBeNull();
		expect(closedOnly.data!.rows.map((r) => r.id)).toEqual([olderClosedId]);

		// Same-date id DESC ties stay consistent across page boundaries (pageSize = 2)
		const page1 = await listAuthorizations(
			adminDb,
			{ facilityId: facility.id, page: 1, pageSize: 2 },
			TODAY
		);
		const page2 = await listAuthorizations(
			adminDb,
			{ facilityId: facility.id, page: 2, pageSize: 2 },
			TODAY
		);
		const page3 = await listAuthorizations(
			adminDb,
			{ facilityId: facility.id, page: 3, pageSize: 2 },
			TODAY
		);
		expect(page1.data!.rows.map((r) => r.id)).toEqual([newestOpenId, sameDateSecondId]);
		expect(page2.data!.rows.map((r) => r.id)).toEqual([sameDateFirstId, olderClosedId]);
		expect(page3.data!.rows.map((r) => r.id)).toEqual([undatedSecondId, undatedFirstId]);

		// Patient-filtered default order matches unfiltered default order (no patient special case)
		const byPatient = await listAuthorizations(
			adminDb,
			{ patientId: patient.id, pageSize: 25 },
			TODAY
		);
		expect(byPatient.error).toBeNull();
		expect(byPatient.data!.rows.map((r) => r.id)).toEqual(expectedOrder);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});
