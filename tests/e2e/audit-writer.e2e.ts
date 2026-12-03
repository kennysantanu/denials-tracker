import { randomUUID } from 'node:crypto';
import { test, expect, credentials, userClient } from './fixtures';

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

test('authenticated user clients cannot execute write_event', async ({ editorDb }) => {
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

	const editorResult = await editorDb.rpc('write_event', args);
	expect(editorResult.error?.code).toBe('42501');

	const adminResult = await adminDb.rpc('write_event', args);
	expect(adminResult.error?.code).toBe('42501');
});

test('authenticated direct insert cannot forge actor_ref but succeeds with null identity columns', async ({
	editorDb,
	dbAdmin
}) => {
	const editorId = credentials('editor').id;
	const adminId = credentials('admin').id;
	const marker = `rls-self-${randomUUID()}`;

	try {
		const forged = await editorDb.from('audit_log').insert({
			user_id: editorId,
			actor_ref: adminId,
			action: 'view',
			resource_type: 'patient',
			resource_id: `${marker}-forged`
		});
		expect(forged.error?.code).toBe('42501');

		const allowed = await editorDb.from('audit_log').insert({
			user_id: editorId,
			actor_ref: null,
			request_id: null,
			ip_address: null,
			action: 'view',
			resource_type: 'patient',
			resource_id: marker
		});
		expect(allowed.error).toBeNull();

		const persisted = await dbAdmin
			.from('audit_log')
			.select('user_id, actor_ref, request_id, ip_address, resource_id')
			.eq('resource_id', marker)
			.single();
		expect(persisted.error).toBeNull();
		expect(persisted.data).toEqual({
			user_id: editorId,
			actor_ref: null,
			request_id: null,
			ip_address: null,
			resource_id: marker
		});
	} finally {
		const cleanup = await dbAdmin
			.from('audit_log')
			.delete()
			.in('resource_id', [marker, `${marker}-forged`]);
		if (cleanup.error) throw cleanup.error;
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
				action: 'login',
				resource_type: 'session'
			}
		});
		expect(missingRequired.error?.code).toBe('22023');

		const nullDetailsRequired = await dbAdmin.rpc('write_event', {
			p_stream: 'audit',
			p_actor_ref: editorId,
			p_request_id: rejectedRequestId,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				action: 'login',
				resource_type: 'session',
				details: null
			}
		});
		expect(nullDetailsRequired.error?.code).toBe('22023');
		expect(nullDetailsRequired.error?.message).toContain(
			'Missing required payload key "email" for audit:login|session'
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
