import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '../../src/lib/supabase';
import { test, expect, credentials, userClient } from './fixtures';

interface CleanupTracker {
	authorizationIds: number[];
	facilityIds: number[];
	insuranceIds: number[];
	patientIds: number[];
	auditRequestIds: string[];
}

function createCleanupTracker(): CleanupTracker {
	return {
		authorizationIds: [],
		facilityIds: [],
		insuranceIds: [],
		patientIds: [],
		auditRequestIds: []
	};
}

async function createSyntheticPatient(
	dbAdmin: SupabaseClient<Database>,
	tracker: CleanupTracker,
	label = 'Primary'
) {
	const { data, error } = await dbAdmin
		.from('patients')
		.insert({
			first_name: `Synthetic-${label}`,
			last_name: `AuthTest-${randomUUID()}`,
			date_of_birth: '1985-05-15'
		})
		.select()
		.single();
	if (error) throw error;
	tracker.patientIds.push(data.id);
	return data;
}

async function createSyntheticInsurance(
	dbAdmin: SupabaseClient<Database>,
	tracker: CleanupTracker
) {
	const { data, error } = await dbAdmin
		.from('insurances')
		.insert({
			name: `Synthetic Insurance ${randomUUID()}`
		})
		.select()
		.single();
	if (error) throw error;
	tracker.insuranceIds.push(data.id);
	return data;
}

async function createSyntheticFacility(dbAdmin: SupabaseClient<Database>, tracker: CleanupTracker) {
	const { data, error } = await dbAdmin
		.from('facilities')
		.insert({
			name: `Synthetic Facility ${randomUUID()}`
		})
		.select()
		.single();
	if (error) throw error;
	tracker.facilityIds.push(data.id);
	return data;
}

async function cleanupTracked(dbAdmin: SupabaseClient<Database>, tracker: CleanupTracker) {
	// Delete authorizations in reverse creation order so successors are removed before predecessors
	// under authorizations_previous_same_patient (ON DELETE RESTRICT).
	for (const id of [...tracker.authorizationIds].reverse()) {
		const { error } = await dbAdmin.from('authorizations').delete().eq('id', id);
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

	if (tracker.patientIds.length > 0) {
		const { error } = await dbAdmin.from('patients').delete().in('id', tracker.patientIds);
		if (error) throw error;
	}

	if (tracker.auditRequestIds.length > 0) {
		const { error } = await dbAdmin
			.from('audit_log')
			.delete()
			.in('request_id', tracker.auditRequestIds);
		if (error) throw error;
	}
}

const EXPECTED_PERMISSIONS = [
	{ key: 'authorization.create', category: 'workflow', risk_level: 'medium' },
	{ key: 'authorization.delete', category: 'workflow', risk_level: 'high' },
	{ key: 'authorization.read', category: 'workflow', risk_level: 'medium' },
	{ key: 'authorization.update', category: 'workflow', risk_level: 'medium' },
	{ key: 'facility.manage', category: 'admin', risk_level: 'medium' }
] as const;

test('permission_catalog registers authorization and facility permissions and grants them to Administrator', async ({
	dbAdmin
}) => {
	const keys = EXPECTED_PERMISSIONS.map((p) => p.key);

	const catalog = await dbAdmin
		.from('permission_catalog')
		.select('key, category, risk_level, is_active, is_kpi_relevant, deprecated_at')
		.in('key', keys)
		.order('key');
	expect(catalog.error).toBeNull();
	expect(catalog.data).toEqual(
		EXPECTED_PERMISSIONS.map((p) => ({
			key: p.key,
			category: p.category,
			risk_level: p.risk_level,
			is_active: true,
			is_kpi_relevant: false,
			deprecated_at: null
		}))
	);

	const adminRole = await dbAdmin
		.from('roles')
		.select('id')
		.eq('role_name', 'Administrator')
		.single();
	expect(adminRole.error).toBeNull();

	const granted = await dbAdmin
		.from('role_permissions')
		.select('permission_key')
		.eq('role_id', adminRole.data!.id)
		.in('permission_key', keys)
		.order('permission_key');
	expect(granted.error).toBeNull();
	expect(granted.data?.map((row) => row.permission_key)).toEqual(keys);
});

test('direct authenticated inserts and updates on facilities and authorizations are denied while service role succeeds', async ({
	dbAdmin,
	editorDb
}) => {
	const tracker = createCleanupTracker();
	const adminDb = await userClient('admin');

	try {
		const editorFacilityInsert = await editorDb
			.from('facilities')
			.insert({ name: `Forbidden Facility ${randomUUID()}` });
		expect(editorFacilityInsert.error?.code).toBe('42501');

		const adminFacilityInsert = await adminDb
			.from('facilities')
			.insert({ name: `Forbidden Admin Facility ${randomUUID()}` });
		expect(adminFacilityInsert.error?.code).toBe('42501');

		const patient = await createSyntheticPatient(dbAdmin, tracker);
		const insurance = await createSyntheticInsurance(dbAdmin, tracker);
		const facility = await createSyntheticFacility(dbAdmin, tracker);

		const editorFacilityUpdate = await editorDb
			.from('facilities')
			.update({ name: 'Mutated Facility' })
			.eq('id', facility.id);
		expect(editorFacilityUpdate.error?.code).toBe('42501');

		const adminFacilityUpdate = await adminDb
			.from('facilities')
			.update({ name: 'Mutated Admin Facility' })
			.eq('id', facility.id);
		expect(adminFacilityUpdate.error?.code).toBe('42501');

		const editorAuthInsert = await editorDb.from('authorizations').insert({
			patient_id: patient.id,
			facility_id: facility.id,
			insurance_id: insurance.id
		});
		expect(editorAuthInsert.error?.code).toBe('42501');

		const adminAuthInsert = await adminDb.from('authorizations').insert({
			patient_id: patient.id,
			facility_id: facility.id,
			insurance_id: insurance.id
		});
		expect(adminAuthInsert.error?.code).toBe('42501');

		const serviceAuthInsert = await dbAdmin
			.from('authorizations')
			.insert({
				patient_id: patient.id,
				facility_id: facility.id,
				insurance_id: insurance.id,
				notes: 'Created by service role'
			})
			.select('id, notes')
			.single();
		expect(serviceAuthInsert.error).toBeNull();
		const auth = serviceAuthInsert.data!;
		tracker.authorizationIds.push(auth.id);

		const editorAuthUpdate = await editorDb
			.from('authorizations')
			.update({ notes: 'Mutated by editor' })
			.eq('id', auth.id);
		expect(editorAuthUpdate.error?.code).toBe('42501');

		const adminAuthUpdate = await adminDb
			.from('authorizations')
			.update({ notes: 'Mutated by admin' })
			.eq('id', auth.id);
		expect(adminAuthUpdate.error?.code).toBe('42501');

		const persistedFacility = await dbAdmin
			.from('facilities')
			.select('name')
			.eq('id', facility.id)
			.single();
		expect(persistedFacility.error).toBeNull();
		expect(persistedFacility.data?.name).toBe(facility.name);

		const persistedAuth = await dbAdmin
			.from('authorizations')
			.select('notes')
			.eq('id', auth.id)
			.single();
		expect(persistedAuth.error).toBeNull();
		expect(persistedAuth.data?.notes).toBe('Created by service role');
	} finally {
		await cleanupTracked(dbAdmin, tracker);
	}
});

test('RLS hides authorization rows from readerDb while a service-created row exists', async ({
	dbAdmin,
	readerDb,
	deniedDb
}) => {
	const tracker = createCleanupTracker();
	const adminDb = await userClient('admin');

	try {
		const patient = await createSyntheticPatient(dbAdmin, tracker);
		const insurance = await createSyntheticInsurance(dbAdmin, tracker);
		const facility = await createSyntheticFacility(dbAdmin, tracker);

		const inserted = await dbAdmin
			.from('authorizations')
			.insert({
				patient_id: patient.id,
				facility_id: facility.id,
				insurance_id: insurance.id
			})
			.select('id')
			.single();
		expect(inserted.error).toBeNull();
		const authId = inserted.data!.id;
		tracker.authorizationIds.push(authId);

		const readerView = await readerDb.from('authorizations').select('id').eq('id', authId);
		expect(readerView.error).toBeNull();
		expect(readerView.data).toEqual([]);

		const deniedView = await deniedDb.from('authorizations').select('id').eq('id', authId);
		expect(deniedView.error).toBeNull();
		expect(deniedView.data).toEqual([]);

		const readerFacilityView = await readerDb.from('facilities').select('id').eq('id', facility.id);
		expect(readerFacilityView.error).toBeNull();
		expect(readerFacilityView.data).toEqual([]);

		const adminView = await adminDb.from('authorizations').select('id').eq('id', authId);
		expect(adminView.error).toBeNull();
		expect(adminView.data).toEqual([{ id: authId }]);

		const softDelete = await dbAdmin
			.from('authorizations')
			.update({ deleted_at: new Date().toISOString() })
			.eq('id', authId);
		expect(softDelete.error).toBeNull();

		const adminAfterSoftDelete = await adminDb.from('authorizations').select('id').eq('id', authId);
		expect(adminAfterSoftDelete.error).toBeNull();
		expect(adminAfterSoftDelete.data).toEqual([]);
	} finally {
		await cleanupTracked(dbAdmin, tracker);
	}
});

test('authorizations database constraints enforce pending minimums, ranges, receipts, and renewal lineage', async ({
	dbAdmin
}) => {
	const tracker = createCleanupTracker();

	try {
		const patientA = await createSyntheticPatient(dbAdmin, tracker, 'A');
		const patientB = await createSyntheticPatient(dbAdmin, tracker, 'B');
		const insurance = await createSyntheticInsurance(dbAdmin, tracker);
		const facility = await createSyntheticFacility(dbAdmin, tracker);

		// 1. Pending authorization with only patient/facility/insurance saves
		const pending = await dbAdmin
			.from('authorizations')
			.insert({
				patient_id: patientA.id,
				facility_id: facility.id,
				insurance_id: insurance.id
			})
			.select('id, is_closed, deleted_at, qty, start_date, end_date, renew_on')
			.single();
		expect(pending.error).toBeNull();
		const predecessor = pending.data!;
		tracker.authorizationIds.push(predecessor.id);
		expect(predecessor).toMatchObject({
			is_closed: false,
			deleted_at: null,
			qty: null,
			start_date: null,
			end_date: null,
			renew_on: null
		});

		// 2. qty = 0 fails
		const zeroQty = await dbAdmin.from('authorizations').insert({
			patient_id: patientA.id,
			facility_id: facility.id,
			insurance_id: insurance.id,
			qty: 0
		});
		expect(zeroQty.error?.code).toBe('23514');
		expect(zeroQty.error?.message).toContain('authorizations_qty_valid');

		// 3. One-sided dates fail
		const startOnly = await dbAdmin.from('authorizations').insert({
			patient_id: patientA.id,
			facility_id: facility.id,
			insurance_id: insurance.id,
			start_date: '2026-01-01',
			end_date: null
		});
		expect(startOnly.error?.code).toBe('23514');
		expect(startOnly.error?.message).toContain('authorizations_dates_valid');

		const endOnly = await dbAdmin.from('authorizations').insert({
			patient_id: patientA.id,
			facility_id: facility.id,
			insurance_id: insurance.id,
			start_date: null,
			end_date: '2026-01-31'
		});
		expect(endOnly.error?.code).toBe('23514');
		expect(endOnly.error?.message).toContain('authorizations_dates_valid');

		// 4. start_date > end_date fails
		const reversedDates = await dbAdmin.from('authorizations').insert({
			patient_id: patientA.id,
			facility_id: facility.id,
			insurance_id: insurance.id,
			start_date: '2026-02-02',
			end_date: '2026-02-01'
		});
		expect(reversedDates.error?.code).toBe('23514');
		expect(reversedDates.error?.message).toContain('authorizations_dates_valid');

		// 5. Receipt without renewal_requested_at or without is_closed fails
		const receiptBase = {
			patient_id: patientA.id,
			facility_id: facility.id,
			insurance_id: insurance.id,
			auth_number: 'AUTH-1001',
			qty: 12,
			start_date: '2026-03-01',
			end_date: '2026-03-31',
			renew_on: '2026-03-20',
			renewal_received_at: '2026-03-22T12:00:00Z'
		};

		const receiptWithoutRequestedAt = await dbAdmin.from('authorizations').insert({
			...receiptBase,
			renewal_requested_at: null,
			is_closed: true
		});
		expect(receiptWithoutRequestedAt.error?.code).toBe('23514');
		expect(receiptWithoutRequestedAt.error?.message).toContain('authorizations_receipt_valid');

		const receiptWithoutClosed = await dbAdmin.from('authorizations').insert({
			...receiptBase,
			renewal_requested_at: '2026-03-20T12:00:00Z',
			is_closed: false
		});
		expect(receiptWithoutClosed.error?.code).toBe('23514');
		expect(receiptWithoutClosed.error?.message).toContain('authorizations_receipt_valid');

		const validReceipt = await dbAdmin
			.from('authorizations')
			.insert({
				...receiptBase,
				renewal_requested_at: '2026-03-20T12:00:00Z',
				is_closed: true
			})
			.select('id')
			.single();
		expect(validReceipt.error).toBeNull();
		tracker.authorizationIds.push(validReceipt.data!.id);

		// 6. Cross-patient renewed_from_id fails
		const crossPatientRenewal = await dbAdmin.from('authorizations').insert({
			patient_id: patientB.id,
			facility_id: facility.id,
			insurance_id: insurance.id,
			renewed_from_id: predecessor.id
		});
		expect(crossPatientRenewal.error?.code).toBe('23503');
		expect(crossPatientRenewal.error?.message).toContain('authorizations_previous_same_patient');

		// 7. Second live successor for same predecessor fails, succeeds after soft-deleting the first
		const firstSuccessor = await dbAdmin
			.from('authorizations')
			.insert({
				patient_id: patientA.id,
				facility_id: facility.id,
				insurance_id: insurance.id,
				renewed_from_id: predecessor.id
			})
			.select('id')
			.single();
		expect(firstSuccessor.error).toBeNull();
		tracker.authorizationIds.push(firstSuccessor.data!.id);

		const duplicateLiveSuccessor = await dbAdmin.from('authorizations').insert({
			patient_id: patientA.id,
			facility_id: facility.id,
			insurance_id: insurance.id,
			renewed_from_id: predecessor.id
		});
		expect(duplicateLiveSuccessor.error?.code).toBe('23505');
		expect(duplicateLiveSuccessor.error?.message).toContain('authorizations_one_successor');

		const softDeleteFirst = await dbAdmin
			.from('authorizations')
			.update({ deleted_at: new Date().toISOString() })
			.eq('id', firstSuccessor.data!.id);
		expect(softDeleteFirst.error).toBeNull();

		const secondSuccessor = await dbAdmin
			.from('authorizations')
			.insert({
				patient_id: patientA.id,
				facility_id: facility.id,
				insurance_id: insurance.id,
				renewed_from_id: predecessor.id
			})
			.select('id')
			.single();
		expect(secondSuccessor.error).toBeNull();
		tracker.authorizationIds.push(secondSuccessor.data!.id);
	} finally {
		await cleanupTracked(dbAdmin, tracker);
	}
});

interface AuditPairSpec {
	action: string;
	resourceType: string;
	validDetails: Record<string, Json>;
	requiredKeys: string[];
}

const AUDIT_PAIR_SPECS: AuditPairSpec[] = [
	{
		action: 'view',
		resourceType: 'dialysis_authorization',
		validDetails: { endpoint: '/api/authorizations', resultCount: 2 },
		requiredKeys: ['endpoint', 'resultCount']
	},
	{
		action: 'create',
		resourceType: 'dialysis_authorization',
		validDetails: {},
		requiredKeys: []
	},
	{
		action: 'update',
		resourceType: 'dialysis_authorization',
		validDetails: { operation: 'close' },
		requiredKeys: ['operation']
	},
	{
		action: 'delete',
		resourceType: 'dialysis_authorization',
		validDetails: { operation: 'soft_delete' },
		requiredKeys: ['operation']
	},
	{
		action: 'view',
		resourceType: 'facility',
		validDetails: { resultCount: 1 },
		requiredKeys: ['resultCount']
	},
	{
		action: 'create',
		resourceType: 'facility',
		validDetails: {},
		requiredKeys: []
	},
	{
		action: 'update',
		resourceType: 'facility',
		validDetails: {},
		requiredKeys: []
	}
];

test('write_event accepts all seven authorization and facility audit pairs and enforces their schemas', async ({
	dbAdmin
}) => {
	const tracker = createCleanupTracker();
	const adminId = credentials('admin').id;
	const rejectedRequestId = randomUUID();
	tracker.auditRequestIds.push(rejectedRequestId);

	try {
		for (const spec of AUDIT_PAIR_SPECS) {
			const eventKey = `${spec.action}|${spec.resourceType}`;
			const requestId = randomUUID();
			tracker.auditRequestIds.push(requestId);

			const validWrite = await dbAdmin.rpc('write_event', {
				p_stream: 'audit',
				p_actor_ref: adminId,
				p_request_id: requestId,
				p_ip: null,
				p_user_agent: null,
				p_payload: {
					action: spec.action,
					resource_type: spec.resourceType,
					resource_id: '100',
					details: spec.validDetails
				}
			});
			expect(validWrite.error, `valid write failed for ${eventKey}`).toBeNull();

			const persisted = await dbAdmin
				.from('audit_log')
				.select('action, resource_type, details')
				.eq('request_id', requestId)
				.single();
			expect(persisted.error).toBeNull();
			expect(persisted.data).toEqual({
				action: spec.action,
				resource_type: spec.resourceType,
				details: spec.validDetails
			});

			const extraKeyWrite = await dbAdmin.rpc('write_event', {
				p_stream: 'audit',
				p_actor_ref: adminId,
				p_request_id: rejectedRequestId,
				p_ip: null,
				p_user_agent: null,
				p_payload: {
					action: spec.action,
					resource_type: spec.resourceType,
					resource_id: '100',
					details: {
						...spec.validDetails,
						unexpected_key: 'disallowed'
					}
				}
			});
			expect(extraKeyWrite.error?.code, `extra key not rejected for ${eventKey}`).toBe('22023');
			expect(extraKeyWrite.error?.message).toContain(
				`Unexpected payload key "unexpected_key" for audit:${eventKey}`
			);

			for (const requiredKey of spec.requiredKeys) {
				const missingDetails: Record<string, Json> = { ...spec.validDetails };
				delete missingDetails[requiredKey];

				const missingKeyWrite = await dbAdmin.rpc('write_event', {
					p_stream: 'audit',
					p_actor_ref: adminId,
					p_request_id: rejectedRequestId,
					p_ip: null,
					p_user_agent: null,
					p_payload: {
						action: spec.action,
						resource_type: spec.resourceType,
						resource_id: '100',
						details: missingDetails
					}
				});
				expect(
					missingKeyWrite.error?.code,
					`missing key ${requiredKey} not rejected for ${eventKey}`
				).toBe('22023');
				expect(missingKeyWrite.error?.message).toContain(
					`Missing required payload key "${requiredKey}" for audit:${eventKey}`
				);
			}

			if (spec.requiredKeys.length > 0) {
				const nestedKey = spec.requiredKeys[0];
				const nestedWrite = await dbAdmin.rpc('write_event', {
					p_stream: 'audit',
					p_actor_ref: adminId,
					p_request_id: rejectedRequestId,
					p_ip: null,
					p_user_agent: null,
					p_payload: {
						action: spec.action,
						resource_type: spec.resourceType,
						resource_id: '100',
						details: {
							...spec.validDetails,
							[nestedKey]: { nested: true }
						}
					}
				});
				expect(nestedWrite.error?.code, `nested value not rejected for ${eventKey}`).toBe('22023');
				expect(nestedWrite.error?.message).toContain(
					`Nested object not allowed for payload key "${nestedKey}" in audit:${eventKey}`
				);
			}
		}
	} finally {
		await cleanupTracked(dbAdmin, tracker);
	}
});
