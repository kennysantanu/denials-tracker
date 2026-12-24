import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { test, expect, credentials, userClient } from './fixtures';

function anonClient() {
	return createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false }
		}
	);
}

test('service client writes audit and app events via write_event and persists correlation and actor columns', async ({
	dbAdmin
}) => {
	const editorId = credentials('editor').id;
	const unknownActorId = randomUUID();
	const requestId = randomUUID();
	const unknownActorRequestId = randomUUID();

	try {
		// 1. Audit stream with known profile actor
		const auditWrite = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: requestId,
			p_ip: '203.0.113.42',
			p_user_agent: 'AuditWriterE2E/1.0',
			p_payload: {
				action: 'view',
				resource_type: 'patient',
				resource_id: '42',
				details: { endpoint: '/api/patients/42', resultCount: 1 }
			}
		});
		expect(auditWrite.error).toBeNull();

		const auditRow = await dbAdmin
			.from('audit_log')
			.select(
				'user_id, actor_ref, request_id, ip_address, user_agent, action, resource_type, resource_id, details'
			)
			.eq('request_id', requestId)
			.single();
		expect(auditRow.error).toBeNull();
		expect(auditRow.data).toEqual({
			user_id: editorId,
			actor_ref: editorId,
			request_id: requestId,
			ip_address: '203.0.113.42',
			user_agent: 'AuditWriterE2E/1.0',
			action: 'view',
			resource_type: 'patient',
			resource_id: '42',
			details: { endpoint: '/api/patients/42', resultCount: 1 }
		});

		// 2. App stream correlated on the same request_id
		const appWrite = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: editorId,
			p_request_id: requestId,
			p_ip: '203.0.113.42',
			p_user_agent: 'AuditWriterE2E/1.0',
			p_payload: {
				event_name: 'denial.created',
				feature_area: 'denial',
				outcome: 'success',
				actor_role_ids: [1, 2],
				permission_source: 'new',
				resource_type: 'denial',
				resource_id: '99',
				duration_ms: 15,
				count: 1,
				metadata: { copied_from: '42' }
			}
		});
		expect(appWrite.error).toBeNull();

		const appRow = await dbAdmin
			.from('app_events')
			.select(
				'actor_user_id, actor_ref, request_id, ip_address, event_name, feature_area, outcome, actor_role_ids, permission_source, resource_type, resource_id, duration_ms, count, metadata'
			)
			.eq('request_id', requestId)
			.single();
		expect(appRow.error).toBeNull();
		expect(appRow.data).toEqual({
			actor_user_id: editorId,
			actor_ref: editorId,
			request_id: requestId,
			ip_address: '203.0.113.42',
			event_name: 'denial.created',
			feature_area: 'denial',
			outcome: 'success',
			actor_role_ids: [1, 2],
			permission_source: 'new',
			resource_type: 'denial',
			resource_id: '99',
			duration_ms: 15,
			count: 1,
			metadata: { copied_from: '42' }
		});

		// 3. Profile-less actor_ref resolves user_id to NULL while preserving actor_ref
		const orphanWrite = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: unknownActorId,
			p_request_id: unknownActorRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'login',
				resource_type: 'session',
				details: { email: 'orphan@example.com' }
			}
		});
		expect(orphanWrite.error).toBeNull();

		const orphanRow = await dbAdmin
			.from('audit_log')
			.select('user_id, actor_ref, request_id, ip_address')
			.eq('request_id', unknownActorRequestId)
			.single();
		expect(orphanRow.error).toBeNull();
		expect(orphanRow.data).toEqual({
			user_id: null,
			actor_ref: unknownActorId,
			request_id: unknownActorRequestId,
			ip_address: null
		});
	} finally {
		await dbAdmin.from('audit_log').delete().in('request_id', [requestId, unknownActorRequestId]);
		await dbAdmin.from('app_events').delete().eq('request_id', requestId);
	}
});

test('write_event rejects invalid stream, oversized payload, missing action, and bad outcome with 22023', async ({
	dbAdmin
}) => {
	const requestId = randomUUID();

	const invalidStream = await dbAdmin.rpc('write_event', {
		p_stream: 'invalid',
		p_actor_ref: null,
		p_request_id: requestId,
		p_ip: null,
		p_user_agent: null,
		p_payload: { action: 'view', resource_type: 'patient' }
	});
	expect(invalidStream.error?.code).toBe('22023');

	const oversizedPayload = await dbAdmin.rpc('write_event', {
		p_stream: 'audit',
		p_actor_ref: null,
		p_request_id: requestId,
		p_ip: null,
		p_user_agent: null,
		p_payload: {
			action: 'view',
			resource_type: 'patient',
			details: { blob: 'x'.repeat(70_000) }
		}
	});
	expect(oversizedPayload.error?.code).toBe('22023');

	const missingAction = await dbAdmin.rpc('write_event', {
		p_stream: 'audit',
		p_actor_ref: null,
		p_request_id: requestId,
		p_ip: null,
		p_user_agent: null,
		p_payload: {
			resource_type: 'patient'
		}
	});
	expect(missingAction.error?.code).toBe('22023');

	const badOutcome = await dbAdmin.rpc('write_event', {
		p_stream: 'app',
		p_actor_ref: null,
		p_request_id: requestId,
		p_ip: null,
		p_user_agent: null,
		p_payload: {
			event_name: 'denial.updated',
			feature_area: 'denial',
			outcome: 'bogus'
		}
	});
	expect(badOutcome.error?.code).toBe('22023');
});

test('anonymous and authenticated user clients cannot execute write_event', async ({
	editorDb
}) => {
	const anonDb = anonClient();
	const adminDb = await userClient('admin');
	const requestId = randomUUID();
	const args = {
		p_stream: 'audit',
		p_actor_ref: null,
		p_request_id: requestId,
		p_ip: null,
		p_user_agent: null,
		p_payload: { action: 'view', resource_type: 'patient' }
	};

	const anonResult = await anonDb.rpc('write_event', args);
	expect(anonResult.error?.code).toBe('42501');

	const editorResult = await editorDb.rpc('write_event', args);
	expect(editorResult.error?.code).toBe('42501');

	const adminResult = await adminDb.rpc('write_event', args);
	expect(adminResult.error?.code).toBe('42501');
});

test('direct inserts into audit_log and app_events are denied with 42501 for anon, authenticated, and service_role', async ({
	editorDb,
	dbAdmin
}) => {
	const anonDb = anonClient();
	const editorId = credentials('editor').id;
	const marker = `direct-insert-denied-${randomUUID()}`;
	const auditMarkers = [`${marker}-audit-anon`, `${marker}-audit-auth`, `${marker}-audit-service`];
	const appMarkers = [`${marker}-app-anon`, `${marker}-app-auth`, `${marker}-app-service`];

	try {
		// 1. anon direct insert into audit_log (without .select())
		const anonAudit = await anonDb.from('audit_log').insert({
			user_id: null,
			actor_ref: null,
			request_id: null,
			ip_address: null,
			action: 'view',
			resource_type: 'patient',
			resource_id: auditMarkers[0]
		});
		expect(anonAudit.error?.code).toBe('42501');

		// 2. authenticated (editor) direct insert into audit_log with payload valid under old policy
		const authAudit = await editorDb.from('audit_log').insert({
			user_id: editorId,
			actor_ref: null,
			request_id: null,
			ip_address: null,
			action: 'view',
			resource_type: 'patient',
			resource_id: auditMarkers[1]
		});
		expect(authAudit.error?.code).toBe('42501');

		// 3. service_role direct insert into audit_log
		const serviceAudit = await dbAdmin.from('audit_log').insert({
			user_id: editorId,
			actor_ref: null,
			request_id: null,
			ip_address: null,
			action: 'view',
			resource_type: 'patient',
			resource_id: auditMarkers[2]
		});
		expect(serviceAudit.error?.code).toBe('42501');

		// 4. anon direct insert into app_events (without .select())
		const anonApp = await anonDb.from('app_events').insert({
			event_name: 'denial.updated',
			feature_area: 'denial',
			outcome: 'success',
			actor_user_id: null,
			actor_ref: null,
			request_id: null,
			ip_address: null,
			resource_type: 'denial',
			resource_id: appMarkers[0]
		});
		expect(anonApp.error?.code).toBe('42501');

		// 5. authenticated (editor) direct insert into app_events with payload valid under old policy
		const authApp = await editorDb.from('app_events').insert({
			event_name: 'denial.updated',
			feature_area: 'denial',
			outcome: 'success',
			actor_user_id: editorId,
			actor_ref: null,
			request_id: null,
			ip_address: null,
			resource_type: 'denial',
			resource_id: appMarkers[1]
		});
		expect(authApp.error?.code).toBe('42501');

		// 6. service_role direct insert into app_events
		const serviceApp = await dbAdmin.from('app_events').insert({
			event_name: 'denial.updated',
			feature_area: 'denial',
			outcome: 'success',
			actor_user_id: editorId,
			actor_ref: null,
			request_id: null,
			ip_address: null,
			resource_type: 'denial',
			resource_id: appMarkers[2]
		});
		expect(serviceApp.error?.code).toBe('42501');

		// Verify zero rows persisted on either table for all markers
		const persistedAudit = await dbAdmin
			.from('audit_log')
			.select('id, resource_id')
			.in('resource_id', auditMarkers);
		expect(persistedAudit.error).toBeNull();
		expect(persistedAudit.data).toEqual([]);

		const persistedApp = await dbAdmin
			.from('app_events')
			.select('id, resource_id')
			.in('resource_id', appMarkers);
		expect(persistedApp.error).toBeNull();
		expect(persistedApp.data).toEqual([]);
	} finally {
		const auditCleanup = await dbAdmin.from('audit_log').delete().in('resource_id', auditMarkers);
		if (auditCleanup.error) throw auditCleanup.error;

		const appCleanup = await dbAdmin.from('app_events').delete().in('resource_id', appMarkers);
		if (appCleanup.error) throw appCleanup.error;
	}
});

test('service role can delete audit_log and app_events rows seeded via write_event', async ({
	dbAdmin
}) => {
	const editorId = credentials('editor').id;
	const auditRequestId = randomUUID();
	const appRequestId = randomUUID();

	try {
		const auditWrite = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: auditRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'view',
				resource_type: 'patient',
				resource_id: '42',
				details: { endpoint: '/api/patients/42', resultCount: 1 }
			}
		});
		expect(auditWrite.error).toBeNull();

		const appWrite = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: editorId,
			p_request_id: appRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'denial.updated',
				feature_area: 'denial',
				outcome: 'success',
				resource_type: 'denial',
				resource_id: '101',
				metadata: { is_closed: false }
			}
		});
		expect(appWrite.error).toBeNull();

		const seededAudit = await dbAdmin
			.from('audit_log')
			.select('id, request_id')
			.eq('request_id', auditRequestId);
		expect(seededAudit.error).toBeNull();
		expect(seededAudit.data).toHaveLength(1);

		const seededApp = await dbAdmin
			.from('app_events')
			.select('id, request_id')
			.eq('request_id', appRequestId);
		expect(seededApp.error).toBeNull();
		expect(seededApp.data).toHaveLength(1);

		const deleteAudit = await dbAdmin.from('audit_log').delete().eq('request_id', auditRequestId);
		expect(deleteAudit.error).toBeNull();

		const deleteApp = await dbAdmin.from('app_events').delete().eq('request_id', appRequestId);
		expect(deleteApp.error).toBeNull();

		const remainingAudit = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('request_id', auditRequestId);
		expect(remainingAudit.error).toBeNull();
		expect(remainingAudit.data).toEqual([]);

		const remainingApp = await dbAdmin
			.from('app_events')
			.select('id')
			.eq('request_id', appRequestId);
		expect(remainingApp.error).toBeNull();
		expect(remainingApp.data).toEqual([]);
	} finally {
		const auditCleanup = await dbAdmin.from('audit_log').delete().eq('request_id', auditRequestId);
		if (auditCleanup.error) throw auditCleanup.error;

		const appCleanup = await dbAdmin.from('app_events').delete().eq('request_id', appRequestId);
		if (appCleanup.error) throw appCleanup.error;
	}
});

test('write_event enforces per-event payload schemas for audit and app streams', async ({
	dbAdmin
}) => {
	const editorId = credentials('editor').id;
	const closedRequestId = randomUUID();
	const patientUpdateRequestId = randomUUID();
	const denialUpdatedRequestId = randomUUID();
	const denialClosedRequestId = randomUUID();
	const rejectedRequestId = randomUUID();

	try {
		// 1. Valid closed-schema audit event succeeds
		const closedValid = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: closedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'create',
				resource_type: 'role',
				resource_id: 'role-e2e',
				details: {
					role_name: 'QA Reviewer',
					canonical_keys: ['patients.read', 'denials.read']
				}
			}
		});
		expect(closedValid.error).toBeNull();

		const closedRow = await dbAdmin
			.from('audit_log')
			.select('action, resource_type, details')
			.eq('request_id', closedRequestId)
			.single();
		expect(closedRow.error).toBeNull();
		expect(closedRow.data).toEqual({
			action: 'create',
			resource_type: 'role',
			details: {
				role_name: 'QA Reviewer',
				canonical_keys: ['patients.read', 'denials.read']
			}
		});

		// 2. Unknown action/resource pair is rejected 22023 with the schema message
		const unknownPair = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'unknown_action',
				resource_type: 'unknown_resource',
				details: {}
			}
		});
		expect(unknownPair.error?.code).toBe('22023');
		expect(unknownPair.error?.message).toContain(
			'Unknown event payload schema: audit:unknown_action|unknown_resource'
		);

		// 3. Extra key on closed pair is rejected 22023
		const extraKey = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'create',
				resource_type: 'role',
				details: {
					role_name: 'QA Reviewer',
					canonical_keys: ['patients.read'],
					unexpected_key: 'disallowed'
				}
			}
		});
		expect(extraKey.error?.code).toBe('22023');

		// 4. Missing required key (omitted details and explicit details: null) is rejected 22023
		const missingRequired = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'login_failed',
				resource_type: 'session'
			}
		});
		expect(missingRequired.error?.code).toBe('22023');
		expect(missingRequired.error?.message).toContain(
			'Missing required payload key "email" for audit:login_failed|session'
		);

		const nullDetailsRequired = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'login_failed',
				resource_type: 'session',
				details: null
			}
		});
		expect(nullDetailsRequired.error?.code).toBe('22023');
		expect(nullDetailsRequired.error?.message).toContain(
			'Missing required payload key "email" for audit:login_failed|session'
		);

		// 5. Nested object (and nested object in array) in a no-nested pair is rejected 22023
		const nestedObject = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'create',
				resource_type: 'role',
				details: {
					role_name: { nested: true },
					canonical_keys: ['patients.read']
				}
			}
		});
		expect(nestedObject.error?.code).toBe('22023');

		const nestedArrayObject = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'create',
				resource_type: 'role',
				details: {
					role_name: 'QA Reviewer',
					canonical_keys: [{ nested: true }]
				}
			}
		});
		expect(nestedArrayObject.error?.code).toBe('22023');

		// 6. Closed update|patient rejects extra keys and accepts field + known scalar keys
		const patientUpdateExtra = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'update',
				resource_type: 'patient',
				resource_id: '42',
				details: {
					field: 'first_name',
					extra_context: 'disallowed-on-closed-schema'
				}
			}
		});
		expect(patientUpdateExtra.error?.code).toBe('22023');
		expect(patientUpdateExtra.error?.message).toContain(
			'Unexpected payload key "extra_context" for audit:update|patient'
		);

		const patientUpdateValid = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: patientUpdateRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'update',
				resource_type: 'patient',
				resource_id: '42',
				details: {
					field: 'first_name',
					first_name: 'Jane',
					last_name: 'Doe',
					date_of_birth: '1990-01-01',
					note: 'Updated via profile'
				}
			}
		});
		expect(patientUpdateValid.error).toBeNull();

		const patientUpdateRow = await dbAdmin
			.from('audit_log')
			.select('action, resource_type, details')
			.eq('request_id', patientUpdateRequestId)
			.single();
		expect(patientUpdateRow.error).toBeNull();
		expect(patientUpdateRow.data).toEqual({
			action: 'update',
			resource_type: 'patient',
			details: {
				field: 'first_name',
				first_name: 'Jane',
				last_name: 'Doe',
				date_of_birth: '1990-01-01',
				note: 'Updated via profile'
			}
		});

		// 7. App stream accepts valid denial.updated and form-path denial.closed, and rejects extra keys
		const denialUpdatedValid = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: editorId,
			p_request_id: denialUpdatedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'denial.updated',
				feature_area: 'denial',
				outcome: 'success',
				resource_type: 'denial',
				resource_id: '101',
				metadata: { is_closed: false }
			}
		});
		expect(denialUpdatedValid.error).toBeNull();

		const denialUpdatedRow = await dbAdmin
			.from('app_events')
			.select('event_name, metadata')
			.eq('request_id', denialUpdatedRequestId)
			.single();
		expect(denialUpdatedRow.error).toBeNull();
		expect(denialUpdatedRow.data).toEqual({
			event_name: 'denial.updated',
			metadata: { is_closed: false }
		});

		const denialClosedFormValid = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: editorId,
			p_request_id: denialClosedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'denial.closed',
				feature_area: 'denial',
				outcome: 'success',
				resource_type: 'denial',
				resource_id: '101',
				metadata: { is_closed: true }
			}
		});
		expect(denialClosedFormValid.error).toBeNull();

		const denialClosedFormRow = await dbAdmin
			.from('app_events')
			.select('event_name, metadata')
			.eq('request_id', denialClosedRequestId)
			.single();
		expect(denialClosedFormRow.error).toBeNull();
		expect(denialClosedFormRow.data).toEqual({
			event_name: 'denial.closed',
			metadata: { is_closed: true }
		});

		const denialUpdatedExtra = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'denial.updated',
				feature_area: 'denial',
				outcome: 'success',
				resource_type: 'denial',
				resource_id: '101',
				metadata: { is_closed: false, extra_key: 'disallowed' }
			}
		});
		expect(denialUpdatedExtra.error?.code).toBe('22023');
		expect(denialUpdatedExtra.error?.message).toContain(
			'Unexpected payload key "extra_key" for app:denial.updated'
		);
	} finally {
		const auditCleanup = await dbAdmin
			.from('audit_log')
			.delete()
			.in('request_id', [closedRequestId, patientUpdateRequestId, rejectedRequestId]);
		if (auditCleanup.error) throw auditCleanup.error;

		const appCleanup = await dbAdmin
			.from('app_events')
			.delete()
			.in('request_id', [denialUpdatedRequestId, denialClosedRequestId, rejectedRequestId]);
		if (appCleanup.error) throw appCleanup.error;
	}
});

test('write_event accepts trigger|backup audit event and persists its row', async ({ dbAdmin }) => {
	const adminId = credentials('admin').id;
	const requestId = randomUUID();

	try {
		const writeResult = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: adminId,
			p_request_id: requestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'trigger',
				resource_type: 'backup',
				resource_id: '42',
				details: { outcome: 'success', bytes: 1234 }
			}
		});
		expect(writeResult.error).toBeNull();

		const persisted = await dbAdmin
			.from('audit_log')
			.select('user_id, actor_ref, request_id, action, resource_type, resource_id, details')
			.eq('request_id', requestId)
			.single();
		expect(persisted.error).toBeNull();
		expect(persisted.data).toEqual({
			user_id: adminId,
			actor_ref: adminId,
			request_id: requestId,
			action: 'trigger',
			resource_type: 'backup',
			resource_id: '42',
			details: { outcome: 'success', bytes: 1234 }
		});
	} finally {
		const cleanup = await dbAdmin.from('audit_log').delete().eq('request_id', requestId);
		if (cleanup.error) throw cleanup.error;
	}
});

test('write_event accepts minimized and legacy login|session payloads while requiring email on login_failed|session', async ({
	dbAdmin
}) => {
	const editorId = credentials('editor').id;
	const omittedRequestId = randomUUID();
	const nullDetailsRequestId = randomUUID();
	const legacyEmailRequestId = randomUUID();
	const failedLoginRequestId = randomUUID();
	const rejectedRequestId = randomUUID();

	try {
		// 1. Successful login without details (omitted) succeeds and stores NULL details with actor attribution
		const omittedLogin = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: omittedRequestId,
			p_ip: '203.0.113.20',
			p_user_agent: null,
			p_payload: {
				action: 'login',
				resource_type: 'session'
			}
		});
		expect(omittedLogin.error).toBeNull();

		const omittedRow = await dbAdmin
			.from('audit_log')
			.select('user_id, actor_ref, action, resource_type, details')
			.eq('request_id', omittedRequestId)
			.single();
		expect(omittedRow.error).toBeNull();
		expect(omittedRow.data).toEqual({
			user_id: editorId,
			actor_ref: editorId,
			action: 'login',
			resource_type: 'session',
			details: null
		});

		// 2. Successful login with explicit details: null succeeds
		const nullDetailsLogin = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: nullDetailsRequestId,
			p_ip: '203.0.113.20',
			p_user_agent: null,
			p_payload: {
				action: 'login',
				resource_type: 'session',
				details: null
			}
		});
		expect(nullDetailsLogin.error).toBeNull();

		const nullDetailsRow = await dbAdmin
			.from('audit_log')
			.select('user_id, actor_ref, action, resource_type, details')
			.eq('request_id', nullDetailsRequestId)
			.single();
		expect(nullDetailsRow.error).toBeNull();
		expect(nullDetailsRow.data).toEqual({
			user_id: editorId,
			actor_ref: editorId,
			action: 'login',
			resource_type: 'session',
			details: null
		});

		// 3. Previous successful-login payload with email remains accepted for rollout/rollback compatibility
		const legacyEmailLogin = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: legacyEmailRequestId,
			p_ip: '203.0.113.20',
			p_user_agent: null,
			p_payload: {
				action: 'login',
				resource_type: 'session',
				details: { email: 'legacy-login@example.com' }
			}
		});
		expect(legacyEmailLogin.error).toBeNull();

		const legacyRow = await dbAdmin
			.from('audit_log')
			.select('user_id, actor_ref, action, resource_type, details')
			.eq('request_id', legacyEmailRequestId)
			.single();
		expect(legacyRow.error).toBeNull();
		expect(legacyRow.data).toEqual({
			user_id: editorId,
			actor_ref: editorId,
			action: 'login',
			resource_type: 'session',
			details: { email: 'legacy-login@example.com' }
		});

		// 4. Unexpected keys remain rejected on login|session
		const extraKeyLogin = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'login',
				resource_type: 'session',
				details: { unexpected_key: 'disallowed' }
			}
		});
		expect(extraKeyLogin.error?.code).toBe('22023');
		expect(extraKeyLogin.error?.message).toContain(
			'Unexpected payload key "unexpected_key" for audit:login|session'
		);

		// 5. Failed login accepts email and rejects empty details object
		const failedLogin = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: null,
			p_request_id: failedLoginRequestId,
			p_ip: '203.0.113.20',
			p_user_agent: null,
			p_payload: {
				action: 'login_failed',
				resource_type: 'session',
				details: { email: 'failed-login@example.com' }
			}
		});
		expect(failedLogin.error).toBeNull();

		const failedRow = await dbAdmin
			.from('audit_log')
			.select('user_id, actor_ref, action, resource_type, ip_address, details')
			.eq('request_id', failedLoginRequestId)
			.single();
		expect(failedRow.error).toBeNull();
		expect(failedRow.data).toEqual({
			user_id: null,
			actor_ref: null,
			action: 'login_failed',
			resource_type: 'session',
			ip_address: '203.0.113.20',
			details: { email: 'failed-login@example.com' }
		});

		const failedEmptyDetails = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: null,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'login_failed',
				resource_type: 'session',
				details: {}
			}
		});
		expect(failedEmptyDetails.error?.code).toBe('22023');
		expect(failedEmptyDetails.error?.message).toContain(
			'Missing required payload key "email" for audit:login_failed|session'
		);
	} finally {
		const cleanup = await dbAdmin
			.from('audit_log')
			.delete()
			.in('request_id', [
				omittedRequestId,
				nullDetailsRequestId,
				legacyEmailRequestId,
				failedLoginRequestId,
				rejectedRequestId
			]);
		if (cleanup.error) throw cleanup.error;
	}
});
