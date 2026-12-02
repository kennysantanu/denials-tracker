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
				details: { source: 'audit-writer.e2e' }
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
			details: { source: 'audit-writer.e2e' }
		});

		// 2. App stream correlated on the same request_id
		const appWrite = await dbAdmin.rpc('write_event', {
			p_stream: 'app',
			p_actor_ref: editorId,
			p_request_id: requestId,
			p_ip: '203.0.113.42',
			p_user_agent: 'AuditWriterE2E/1.0',
			p_payload: {
				event_name: 'denial.updated',
				feature_area: 'denial',
				outcome: 'success',
				actor_role_ids: [1, 2],
				permission_source: 'new',
				resource_type: 'denial',
				resource_id: '99',
				duration_ms: 15,
				count: 1,
				metadata: { source: 'audit-writer.e2e' }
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
			event_name: 'denial.updated',
			feature_area: 'denial',
			outcome: 'success',
			actor_role_ids: [1, 2],
			permission_source: 'new',
			resource_type: 'denial',
			resource_id: '99',
			duration_ms: 15,
			count: 1,
			metadata: { source: 'audit-writer.e2e' }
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
				resource_type: 'session'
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
