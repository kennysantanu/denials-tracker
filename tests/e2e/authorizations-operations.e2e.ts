import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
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
	undoAuthorizationReceipt,
	undoAuthorizationRequest,
	updateAuthorization
} from '../../src/lib/server/db/authorizations';
import { test, expect, userClient } from './fixtures';

const TODAY = '2026-12-16';
const AUDIT_CTX = {
	ipAddress: '203.0.113.42',
	userAgent: 'AuthorizationOpsE2E/1.0'
};

const AUTHORIZATION_RPC_SIGNATURES = [
	'public.search_authorizations(text, bigint, bigint, bigint, text, text, text, date, date, date, integer, integer, text, text)',
	'public.get_authorization_detail(bigint, date)',
	'public.list_authorization_renewals(date, date, bigint, bigint, text, text, date, boolean, integer, integer)',
	'public.print_authorization_renewals(date, date, bigint, bigint, text, text, date, boolean)',
	'public.create_authorization(bigint, jsonb, jsonb, text, text)',
	'public.update_authorization(bigint, timestamptz, jsonb, text, text)',
	'public.set_authorization_closed(bigint, timestamptz, boolean, text, text)',
	'public.delete_authorization(bigint, timestamptz, text, text)',
	'public.request_authorization_renewal(bigint, timestamptz, text, text)',
	'public.undo_authorization_request(bigint, timestamptz, text, text)',
	'public.receive_authorization_renewal(bigint, timestamptz, jsonb, text, text)',
	'public.undo_authorization_receipt(bigint, timestamptz, bigint, timestamptz, text, text)'
] as const;

function runTestDbSql(sql: string): string {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) {
		throw new Error('DATABASE_URL is not set');
	}
	const direct = spawnSync('psql', [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-tA', '-c', sql], {
		encoding: 'utf8'
	});
	if (!direct.error) {
		if (direct.status !== 0) {
			throw new Error(`psql failed (${direct.status}): ${direct.stderr}`);
		}
		return direct.stdout.trim();
	}
	if ((direct.error as NodeJS.ErrnoException).code !== 'ENOENT') {
		throw direct.error;
	}

	const root = process.cwd();
	const project = `denials-tracker-test-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
	const viaDocker = spawnSync(
		'docker',
		[
			'compose',
			'--project-name',
			project,
			'--env-file',
			resolve(root, '.env.test.local'),
			'-f',
			resolve(root, 'docker-compose.test.yml'),
			'exec',
			'-T',
			'db',
			'psql',
			'-U',
			'postgres',
			'-d',
			'postgres',
			'-v',
			'ON_ERROR_STOP=1',
			'-tA',
			'-c',
			sql
		],
		{ encoding: 'utf8' }
	);
	if (viaDocker.error) throw viaDocker.error;
	if (viaDocker.status !== 0) {
		throw new Error(`docker compose exec psql failed (${viaDocker.status}): ${viaDocker.stderr}`);
	}
	return viaDocker.stdout.trim();
}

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

async function deletePatientAuthorizationsLeafFirst(
	dbAdmin: SupabaseClient<Database>,
	patientId: number
) {
	while (true) {
		const { data: rows, error } = await dbAdmin
			.from('authorizations')
			.select('id, renewed_from_id')
			.eq('patient_id', patientId);
		if (error) throw error;
		if (!rows || rows.length === 0) break;

		const remaining = new Map(rows.map((r) => [r.id, r.renewed_from_id]));
		const referenced = new Set<number>();
		for (const predId of remaining.values()) {
			if (predId !== null && remaining.has(predId)) {
				referenced.add(predId);
			}
		}
		const leaves = [...remaining.keys()].filter((id) => !referenced.has(id));
		if (leaves.length === 0) {
			throw new Error(`Cycle resolving authorization cleanup for patient ${patientId}`);
		}
		for (let i = 0; i < leaves.length; i += 200) {
			const { error: delErr } = await dbAdmin
				.from('authorizations')
				.delete()
				.in('id', leaves.slice(i, i + 200));
			if (delErr) throw delErr;
		}
	}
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
		await deletePatientAuthorizationsLeafFirst(dbAdmin, patientId);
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

test('SQL status precedence, pending transition, search escaping, renewal exclusion, and history NULLS FIRST ordering', async ({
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
					renew_on: '2026-12-10' // Even with an overdue renew_on, pending stays pending & excluded from worklist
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

		// Pending record with past end_date: pending_approval must take precedence over expired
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
			end_date: '2027-01-16', // today + 31 -> active
			renew_on: '2027-01-10',
			qty: 9999
		});

		const expiringSoonId = await createDated({
			auth_number: `EXP30-${tag}`,
			start_date: '2026-12-01',
			end_date: '2027-01-15', // today + 30 -> expiring_soon
			renew_on: '2027-01-10',
			qty: 3
		});

		const endTodayId = await createDated({
			auth_number: `ENDTODAY-${tag}`,
			start_date: '2026-12-01',
			end_date: '2026-12-16', // end_date == today -> expiring_soon (not expired)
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
			end_date: '2027-01-10', // starts in future -> active (not expiring_soon)
			renew_on: null // non-pending without renew_on -> excluded from date-based renewal list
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
			status: 'pending_approval',
			progress: 'not_requested',
			starts_in_future: false,
			is_overdue: false
		});
		expect(byId.get(pendingMissingAuthId)).toMatchObject({
			status: 'pending_approval',
			is_overdue: false
		});
		expect(byId.get(pendingMissingDatesId)).toMatchObject({
			status: 'pending_approval',
			is_overdue: false
		});
		expect(byId.get(pendingPastEndDateId)).toMatchObject({
			status: 'pending_approval',
			is_overdue: false
		});
		expect(byId.get(activeId)).toMatchObject({
			status: 'active',
			starts_in_future: false,
			is_overdue: false
		});
		expect(byId.get(expiringSoonId)).toMatchObject({ status: 'expiring_soon', is_overdue: false });
		expect(byId.get(endTodayId)).toMatchObject({ status: 'expiring_soon', is_overdue: false });
		expect(byId.get(renewalDueTodayId)).toMatchObject({
			status: 'renewal_due',
			is_overdue: false
		});
		expect(byId.get(expiredOverdueId)).toMatchObject({ status: 'expired', is_overdue: true });
		expect(byId.get(futureStartId)).toMatchObject({
			status: 'active',
			starts_in_future: true,
			is_overdue: false
		});

		// Verify closed precedence over pending_approval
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

		// Verify transition from pending_approval -> expiring_soon once auth_number is filled in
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
		expect(completedDetail.data!.authorization.status).toBe('expiring_soon');

		// Verify renewal worklist excludes pending records, closed records, and null renew_on records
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
		const renewalIds = decRenewals.data!.rows.map((r) => r.id);
		expect(renewalIds).toEqual([
			expiredOverdueId, // 2026-12-10
			renewalDueTodayId, // 2026-12-16
			endTodayId, // 2026-12-20
			pendingMissingAuthId // 2026-12-25 (now non-pending)
		]);
		expect(renewalIds).not.toContain(pendingMinimalId);
		expect(renewalIds).not.toContain(pendingMissingDatesId);
		expect(renewalIds).not.toContain(pendingPastEndDateId);
		expect(renewalIds).not.toContain(futureStartId);

		// Verify search by Last, First and literal escaped ILIKE (%, _, \)
		const byLastFirst = await listAuthorizations(
			adminDb,
			{
				search: `Dialysis-${tag}, Alex-${tag}`,
				facilityId: facility.id,
				status: 'pending_approval'
			},
			TODAY
		);
		expect(byLastFirst.error).toBeNull();
		expect(byLastFirst.data!.rows.map((r) => r.id).sort((a, b) => a - b)).toEqual(
			[pendingMissingDatesId, pendingPastEndDateId].sort((a, b) => a - b)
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

		// Verify get_authorization_detail embeds NULLS FIRST history ordering (end_date DESC NULLS FIRST, id DESC, excluding self)
		const detailForActive = await getAuthorization(adminDb, activeId, TODAY);
		expect(detailForActive.error).toBeNull();
		const detailHistoryIds = detailForActive.data!.history.map((h) => h.id);
		expect(detailHistoryIds).toEqual([
			pendingMissingDatesId,
			pendingMinimalId,
			expiringSoonId, // 2027-01-15
			futureStartId, // 2027-01-10
			renewalDueTodayId, // 2026-12-31
			pendingMissingAuthId, // 2026-12-20
			endTodayId, // 2026-12-16
			expiredOverdueId, // 2026-12-15
			pendingPastEndDateId // 2026-12-01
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
		expect(detail.data!.authorization.status).toBe('pending_approval');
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

test('renewal lifecycle, received blank-field 400 validation, undo receipt recovery, and multi-generation safeguard', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);

		// Create pending A first; receipt must fail while A is incomplete
		const createA = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `A-${tag}`
				}
			},
			AUDIT_CTX
		);
		expect(createA.error).toBeNull();
		const idA = createA.data!;
		let detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;

		const requestPendingMissingDates = await requestAuthorizationRenewal(
			adminDb,
			{ id: idA, expectedUpdatedAt: detailA.updated_at },
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(requestPendingMissingDates.error!)).toMatchObject({
			status: 409,
			code: 'invalid_transition'
		});

		const receiveIncomplete = await receiveAuthorizationRenewal(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				fields: { facility_id: facility.id, insurance_id: insurance.id }
			},
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(receiveIncomplete.error!)).toMatchObject({
			status: 409,
			code: 'incomplete_predecessor'
		});

		// Pending record with dates present but missing auth_number also rejects request_authorization_renewal
		const pendingNoAuthRes = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patient.id },
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					start_date: '2026-10-01',
					end_date: '2026-12-31',
					renew_on: '2026-12-10'
				}
			},
			AUDIT_CTX
		);
		expect(pendingNoAuthRes.error).toBeNull();
		const pendingNoAuthDetail = (await getAuthorization(adminDb, pendingNoAuthRes.data!, TODAY))
			.data!.authorization;
		const requestPendingNoAuth = await requestAuthorizationRenewal(
			adminDb,
			{ id: pendingNoAuthRes.data!, expectedUpdatedAt: pendingNoAuthDetail.updated_at },
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(requestPendingNoAuth.error!)).toMatchObject({
			status: 409,
			code: 'invalid_transition'
		});

		// Complete A's fields
		const completeA = await updateAuthorization(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `A-${tag}`,
					member_id: `MEM-A-${tag}`,
					qty: 36,
					start_date: '2026-10-01',
					end_date: '2026-12-31',
					renew_on: '2026-12-10',
					request_method: 'Online',
					notes: 'Initial approval'
				}
			},
			AUDIT_CTX
		);
		expect(completeA.error).toBeNull();
		detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;

		// Request A -> Undo request A -> second undo fails
		const reqA = await requestAuthorizationRenewal(
			adminDb,
			{ id: idA, expectedUpdatedAt: detailA.updated_at },
			AUDIT_CTX
		);
		expect(reqA.error).toBeNull();
		detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;
		expect(detailA.progress).toBe('requested');

		const undoReqA = await undoAuthorizationRequest(
			adminDb,
			{ id: idA, expectedUpdatedAt: detailA.updated_at },
			AUDIT_CTX
		);
		expect(undoReqA.error).toBeNull();
		detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;
		expect(detailA.progress).toBe('not_requested');

		const secondUndoReq = await undoAuthorizationRequest(
			adminDb,
			{ id: idA, expectedUpdatedAt: detailA.updated_at },
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(secondUndoReq.error!)).toMatchObject({
			status: 409,
			code: 'invalid_transition'
		});

		// Receive B from A WITHOUT prior request -> populates request & receipt with single DB timestamp
		const receiveB = await receiveAuthorizationRenewal(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `B-${tag}`,
					member_id: `MEM-B-${tag}`,
					qty: 36,
					start_date: '2027-01-01',
					end_date: '2027-03-31',
					renew_on: '2027-03-10',
					request_method: 'Fax'
				}
			},
			AUDIT_CTX
		);
		expect(receiveB.error).toBeNull();
		const idB = receiveB.data!;

		detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;
		let detailB = (await getAuthorization(adminDb, idB, TODAY)).data!.authorization;
		expect(detailA.is_closed).toBe(true);
		expect(detailA.progress).toBe('received');
		expect(detailA.renewal_requested_at).toBe(detailA.renewal_received_at);
		expect(detailA.successor_id).toBe(idB);
		expect(detailA.successor_updated_at).toBe(detailB.updated_at);
		expect(detailB.renewed_from_id).toBe(idA);

		// Clearing auth_number to blank on received record A must return 400 (22023 + validation_error), not 23514
		const clearAuthOnReceived = await correctAuthorization(
			adminDb,
			{ id: idA, expectedUpdatedAt: detailA.updated_at, fields: { auth_number: '   ' } },
			AUDIT_CTX
		);
		expect(clearAuthOnReceived.error?.code).toBe('22023');
		expect(clearAuthOnReceived.error?.hint).toBe('validation_error');
		expect(mapAuthorizationRpcError(clearAuthOnReceived.error!)).toMatchObject({
			status: 400,
			code: 'validation_error',
			field: 'auth_number'
		});

		// Clearing member_id on received record A is allowed and stores NULL
		const clearMemberOnReceived = await correctAuthorization(
			adminDb,
			{ id: idA, expectedUpdatedAt: detailA.updated_at, fields: { member_id: '' } },
			AUDIT_CTX
		);
		expect(clearMemberOnReceived.error).toBeNull();
		detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;
		expect(detailA.member_id).toBeNull();

		// Locked field on received record rejected (22023); allowed notes correction succeeds
		const editQtyOnReceived = await adminDb.rpc('update_authorization', {
			p_id: idA,
			p_expected_updated_at: detailA.updated_at,
			p_fields: { qty: 12 },
			p_ip_address: AUDIT_CTX.ipAddress,
			p_user_agent: AUDIT_CTX.userAgent
		});
		expect(editQtyOnReceived.error?.code).toBe('22023');

		const correctNotesA = await correctAuthorization(
			adminDb,
			{ id: idA, expectedUpdatedAt: detailA.updated_at, fields: { notes: 'Verified fax copy' } },
			AUDIT_CTX
		);
		expect(correctNotesA.error).toBeNull();
		detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;

		// Ordinary delete on linked successor B is rejected; ordinary reopen on received A is rejected
		const deleteLinkedB = await deleteAuthorization(
			adminDb,
			{ id: idB, expectedUpdatedAt: detailB.updated_at },
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(deleteLinkedB.error!)).toMatchObject({
			status: 409,
			code: 'linked_successor'
		});

		const reopenReceivedA = await setAuthorizationClosed(
			adminDb,
			{ id: idA, expectedUpdatedAt: detailA.updated_at, closed: false },
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(reopenReceivedA.error!)).toMatchObject({
			status: 409,
			code: 'received_predecessor'
		});

		// Multi-generation safeguard: Receive pending C from B (A -> B -> C)
		const receiveC = await receiveAuthorizationRenewal(
			adminDb,
			{
				id: idB,
				expectedUpdatedAt: detailB.updated_at,
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id // successor starts pending!
				}
			},
			AUDIT_CTX
		);
		expect(receiveC.error).toBeNull();
		const idC = receiveC.data!;

		detailB = (await getAuthorization(adminDb, idB, TODAY)).data!.authorization;
		const detailC = (await getAuthorization(adminDb, idC, TODAY)).data!.authorization;
		expect(detailC.status).toBe('pending_approval');

		// Cannot undo receipt on A -> B while C is live
		const undoAWhileCLive = await undoAuthorizationReceipt(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				successorId: idB,
				successorExpectedUpdatedAt: detailB.updated_at
			},
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(undoAWhileCLive.error!)).toMatchObject({
			status: 409,
			code: 'successor_received'
		});

		// Reverse latest receipt first (B -> C)
		const undoBC = await undoAuthorizationReceipt(
			adminDb,
			{
				id: idB,
				expectedUpdatedAt: detailB.updated_at,
				successorId: idC,
				successorExpectedUpdatedAt: detailC.updated_at
			},
			AUDIT_CTX
		);
		expect(undoBC.error).toBeNull();
		detailB = (await getAuthorization(adminDb, idB, TODAY)).data!.authorization;
		expect(detailB.is_closed).toBe(false);
		expect(detailB.progress).toBe('requested');

		// Cannot undo A -> B while B still has renewal_requested_at set
		const undoAWhileBRequested = await undoAuthorizationReceipt(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				successorId: idB,
				successorExpectedUpdatedAt: detailB.updated_at
			},
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(undoAWhileBRequested.error!)).toMatchObject({
			status: 409,
			code: 'successor_requested'
		});

		// Undo B's request, then undo receipt A -> B
		const undoReqB = await undoAuthorizationRequest(
			adminDb,
			{ id: idB, expectedUpdatedAt: detailB.updated_at },
			AUDIT_CTX
		);
		expect(undoReqB.error).toBeNull();
		const staleTokenB = detailB.updated_at;
		detailB = (await getAuthorization(adminDb, idB, TODAY)).data!.authorization;

		// Stale successor token rejected
		const staleUndoAB = await undoAuthorizationReceipt(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				successorId: idB,
				successorExpectedUpdatedAt: staleTokenB
			},
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(staleUndoAB.error!)).toMatchObject({
			status: 409,
			code: 'stale_successor'
		});

		// Valid undo receipt A -> B succeeds
		const undoAB = await undoAuthorizationReceipt(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				successorId: idB,
				successorExpectedUpdatedAt: detailB.updated_at
			},
			AUDIT_CTX
		);
		expect(undoAB.error).toBeNull();

		// B is soft-deleted (hidden from authenticated detail, retained in service storage)
		expect((await getAuthorization(adminDb, idB, TODAY)).data).toBeNull();
		const storedB = await dbAdmin
			.from('authorizations')
			.select('deleted_at, renewed_from_id')
			.eq('id', idB)
			.single();
		expect(storedB.data?.deleted_at).toBeTruthy();
		expect(storedB.data?.renewed_from_id).toBe(idA);

		// A is reopened and retains renewal_requested_at; correlated undo_receipt audits exist
		detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;
		expect(detailA.is_closed).toBe(false);
		expect(detailA.progress).toBe('requested');

		const undoAuditRows = await dbAdmin
			.from('audit_log')
			.select('action, resource_type, resource_id, request_id, details')
			.in('resource_id', [String(idA), String(idB)])
			.eq('resource_type', 'dialysis_authorization')
			.contains('details', { operation: 'undo_receipt' });
		expect(undoAuditRows.error).toBeNull();
		const pairB = (undoAuditRows.data ?? []).filter(
			(r) => r.resource_id === String(idB) && r.action === 'delete'
		);
		const pairA = (undoAuditRows.data ?? []).filter(
			(r) => r.resource_id === String(idA) && r.action === 'update'
		);
		expect(pairB).toHaveLength(1);
		expect(pairA).toHaveLength(1);
		expect(pairB[0].request_id).toBe(pairA[0].request_id);

		// Receive corrected replacement D from A succeeds (partial unique index allows after soft-deleted B)
		const receiveD = await receiveAuthorizationRenewal(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `D-${tag}`,
					qty: 24,
					start_date: '2027-01-01',
					end_date: '2027-02-28',
					renew_on: '2027-02-10'
				}
			},
			AUDIT_CTX
		);
		expect(receiveD.error).toBeNull();
		const idD = receiveD.data!;
		detailA = (await getAuthorization(adminDb, idA, TODAY)).data!.authorization;
		expect(detailA.is_closed).toBe(true);
		expect(detailA.successor_id).toBe(idD);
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

		// Existing-patient create, receive succeed; delete & undo_receipt denied without authorization.delete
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
		const idB = receivedB.data!;
		detailA = (await getAuthorization(coordinator.client, idA, TODAY)).data!.authorization;
		const detailB = (await getAuthorization(coordinator.client, idB, TODAY)).data!.authorization;

		const deniedUndoReceipt = await undoAuthorizationReceipt(
			coordinator.client,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				successorId: idB,
				successorExpectedUpdatedAt: detailB.updated_at
			},
			AUDIT_CTX
		);
		expect(deniedUndoReceipt.error?.code).toBe('42501');

		// Admin can undo receipt and delete
		const adminUndo = await undoAuthorizationReceipt(
			adminDb,
			{
				id: idA,
				expectedUpdatedAt: detailA.updated_at,
				successorId: idB,
				successorExpectedUpdatedAt: detailB.updated_at
			},
			AUDIT_CTX
		);
		expect(adminUndo.error).toBeNull();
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

		// 1. Two simultaneous receive_authorization_renewal calls commit exactly one successor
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
		expect(['stale_record', 'duplicate_successor', 'invalid_transition']).toContain(
			mappedReceiveFailure.code
		);

		const liveSuccessors = await dbAdmin
			.from('authorizations')
			.select('id, auth_number')
			.eq('renewed_from_id', predId)
			.is('deleted_at', null);
		expect(liveSuccessors.error).toBeNull();
		expect(liveSuccessors.data).toHaveLength(1);
		expect(liveSuccessors.data![0].id).toBe(receiveSuccesses[0].data);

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

test('archived patient rejects request and receive while allowing undo_request and undo_receipt', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const { tag, patient, facility, insurance } = await createFixtures(dbAdmin, tracker);

		const makeComplete = async (suffix: string) => {
			const res = await createAuthorization(
				adminDb,
				{
					patient: { mode: 'existing', patientId: patient.id },
					fields: {
						facility_id: facility.id,
						insurance_id: insurance.id,
						auth_number: `ARCH-${suffix}-${tag}`,
						qty: 36,
						start_date: '2026-10-01',
						end_date: '2026-12-31',
						renew_on: '2026-12-10'
					}
				},
				AUDIT_CTX
			);
			expect(res.error).toBeNull();
			return res.data!;
		};

		const openId = await makeComplete('OPEN');
		const requestedId = await makeComplete('REQ');
		const receivedPredId = await makeComplete('RECV');

		let openDetail = (await getAuthorization(adminDb, openId, TODAY)).data!.authorization;
		let requestedDetail = (await getAuthorization(adminDb, requestedId, TODAY)).data!.authorization;
		let receivedPredDetail = (await getAuthorization(adminDb, receivedPredId, TODAY)).data!
			.authorization;

		expect(
			(
				await requestAuthorizationRenewal(
					adminDb,
					{ id: requestedId, expectedUpdatedAt: requestedDetail.updated_at },
					AUDIT_CTX
				)
			).error
		).toBeNull();
		requestedDetail = (await getAuthorization(adminDb, requestedId, TODAY)).data!.authorization;

		const receiveBeforeArchive = await receiveAuthorizationRenewal(
			adminDb,
			{
				id: receivedPredId,
				expectedUpdatedAt: receivedPredDetail.updated_at,
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `ARCH-SUCC-${tag}`,
					qty: 24,
					start_date: '2027-01-01',
					end_date: '2027-03-31',
					renew_on: '2027-03-10'
				}
			},
			AUDIT_CTX
		);
		expect(receiveBeforeArchive.error).toBeNull();
		const receivedSuccId = receiveBeforeArchive.data!;
		receivedPredDetail = (await getAuthorization(adminDb, receivedPredId, TODAY)).data!
			.authorization;
		const receivedSuccDetail = (await getAuthorization(adminDb, receivedSuccId, TODAY)).data!
			.authorization;

		// Archive patient
		const archiveRes = await dbAdmin
			.from('patients')
			.update({ is_active: false })
			.eq('id', patient.id);
		expect(archiveRes.error).toBeNull();

		// Request and receive must be rejected for archived patient
		const archivedRequest = await requestAuthorizationRenewal(
			adminDb,
			{ id: openId, expectedUpdatedAt: openDetail.updated_at },
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(archivedRequest.error!)).toMatchObject({
			status: 409,
			code: 'archived_patient'
		});

		const archivedReceive = await receiveAuthorizationRenewal(
			adminDb,
			{
				id: openId,
				expectedUpdatedAt: openDetail.updated_at,
				fields: {
					facility_id: facility.id,
					insurance_id: insurance.id,
					auth_number: `ARCH-BLOCKED-${tag}`
				}
			},
			AUDIT_CTX
		);
		expect(mapAuthorizationRpcError(archivedReceive.error!)).toMatchObject({
			status: 409,
			code: 'archived_patient'
		});
		const blockedSucc = await dbAdmin
			.from('authorizations')
			.select('id')
			.eq('renewed_from_id', openId);
		expect(blockedSucc.data).toEqual([]);

		// undo_request is allowed for an archived patient
		const archivedUndoReq = await undoAuthorizationRequest(
			adminDb,
			{ id: requestedId, expectedUpdatedAt: requestedDetail.updated_at },
			AUDIT_CTX
		);
		expect(archivedUndoReq.error).toBeNull();
		requestedDetail = (await getAuthorization(adminDb, requestedId, TODAY)).data!.authorization;
		expect(requestedDetail.progress).toBe('not_requested');

		// undo_receipt is allowed for an archived patient
		const archivedUndoReceipt = await undoAuthorizationReceipt(
			adminDb,
			{
				id: receivedPredId,
				expectedUpdatedAt: receivedPredDetail.updated_at,
				successorId: receivedSuccId,
				successorExpectedUpdatedAt: receivedSuccDetail.updated_at
			},
			AUDIT_CTX
		);
		expect(archivedUndoReceipt.error).toBeNull();
		receivedPredDetail = (await getAuthorization(adminDb, receivedPredId, TODAY)).data!
			.authorization;
		expect(receivedPredDetail.is_closed).toBe(false);
		expect(receivedPredDetail.progress).toBe('requested');
		expect((await getAuthorization(adminDb, receivedSuccId, TODAY)).data).toBeNull();
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('audit write_event failure after writes rolls back patient and authorization rows', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await userClient('admin');

	try {
		const { tag, facility, insurance } = await createFixtures(dbAdmin, tracker);
		const rollbackLastName = `AuditRollback-${tag}`;
		const rollbackAuthNumber = `RB-${tag}`;

		const patientAuditCountBefore = Number(
			runTestDbSql(
				`SELECT count(*) FROM public.audit_log
				 WHERE action = 'create' AND resource_type = 'patient';`
			)
		);

		try {
			// Force the second write_event ('create|dialysis_authorization') inside create_authorization
			// to fail AFTER public.patients insert, public.authorizations insert, and patient audit write.
			runTestDbSql(
				`UPDATE public.event_payload_schema
				 SET required_keys = ARRAY['forced_rollback_probe']::text[]
				 WHERE stream = 'audit' AND event_key = 'create|dialysis_authorization';`
			);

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
			expect(failedCreate.error?.hint).not.toBe('validation_error');
			expect(mapAuthorizationRpcError(failedCreate.error!)).toMatchObject({
				status: 500,
				code: 'database_error'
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
		} finally {
			// Always restore event_payload_schema cleanly
			runTestDbSql(
				`INSERT INTO public.event_payload_schema (
					stream, event_key, allowed_keys, required_keys, allow_extra, allow_nested
				) VALUES (
					'audit', 'create|dialysis_authorization', ARRAY[]::text[], ARRAY[]::text[], false, false
				)
				ON CONFLICT (stream, event_key) DO UPDATE SET
					allowed_keys = EXCLUDED.allowed_keys,
					required_keys = EXCLUDED.required_keys,
					allow_extra = EXCLUDED.allow_extra,
					allow_nested = EXCLUDED.allow_nested;`
			);
		}

		// Confirm schema restoration allows normal creation again
		const restoredRequiredKeys = runTestDbSql(
			`SELECT array_to_string(required_keys, ',') FROM public.event_payload_schema
			 WHERE stream = 'audit' AND event_key = 'create|dialysis_authorization';`
		);
		expect(restoredRequiredKeys).toBe('');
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
			auth_number: `00${String(idx + 1).padStart(4, '0')}-${tag}`,
			member_id: `SECRET-MEM-${idx}`,
			qty: 36,
			start_date: '2026-11-01',
			end_date: '2026-12-31',
			renew_on: idx === 0 ? '2026-11-20' : '2026-12-18',
			request_method: 'Fax',
			notes: `Sensitive note ${idx}`,
			is_closed: false
		}));

		for (let i = 0; i < batchRows.length; i += 250) {
			const insertRes = await dbAdmin.from('authorizations').insert(batchRows.slice(i, i + 250));
			if (insertRes.error) throw insertRes.error;
		}

		// Also insert a pending record and a closed record that must be excluded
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
			'renewed_from_id'
		]) {
			expect(first).not.toHaveProperty(forbiddenKey);
		}

		// Collect every ID from listRenewals across pages and verify exact ID parity with printRenewals
		const allFullListIds: number[] = [];
		for (let page = 1; page <= 11; page++) {
			const pageRes = await listRenewals(
				viewer.client,
				{
					monthStart: '2026-12-01',
					nextMonthStart: '2027-01-01',
					facilityId: facility.id,
					insuranceId: insurance.id,
					includeEarlier: true,
					page,
					pageSize: 100
				},
				TODAY
			);
			expect(pageRes.error).toBeNull();
			expect(pageRes.data?.total).toBe(1001);
			allFullListIds.push(...(pageRes.data?.rows.map((r) => r.id) ?? []));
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
		for (let page = 1; page <= 10; page++) {
			const pageRes = await listRenewals(
				adminDb,
				{
					monthStart: '2026-12-01',
					nextMonthStart: '2027-01-01',
					facilityId: facility.id,
					includeEarlier: false,
					page,
					pageSize: 100
				},
				TODAY
			);
			expect(pageRes.error).toBeNull();
			expect(pageRes.data?.total).toBe(1000);
			allMonthOnlyListIds.push(...(pageRes.data?.rows.map((r) => r.id) ?? []));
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
