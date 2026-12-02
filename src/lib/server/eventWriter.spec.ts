import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, mockCreateClient } = vi.hoisted(() => ({
	mockEnv: {} as Record<string, string | undefined>,
	mockCreateClient: vi.fn()
}));

vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));
vi.mock('$lib/server/supabaseUrl', () => ({
	getServerSupabaseUrl: vi.fn(() => 'http://127.0.0.1:54321')
}));
vi.mock('@supabase/supabase-js', () => ({
	createClient: (...args: unknown[]) => mockCreateClient(...args)
}));

import {
	getEventWriterClient,
	resetEventWriterClient,
	writeAppEvent,
	writeAuditEvent
} from './eventWriter';

const CONTEXT = {
	actorRef: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
	requestId: '11111111-2222-4333-8444-555555555555',
	ipAddress: '::ffff:203.0.113.9'
};

beforeEach(() => {
	delete mockEnv.SUPABASE_SERVICE_ROLE_KEY;
	mockCreateClient.mockReset();
	resetEventWriterClient();
});

afterEach(() => {
	delete mockEnv.SUPABASE_SERVICE_ROLE_KEY;
	resetEventWriterClient();
});

describe('getEventWriterClient', () => {
	it('throws a clear error naming SUPABASE_SERVICE_ROLE_KEY and never creates a fallback client when missing', () => {
		expect(() => getEventWriterClient()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
		expect(mockCreateClient).not.toHaveBeenCalled();

		mockEnv.SUPABASE_SERVICE_ROLE_KEY = '   ';
		expect(() => getEventWriterClient()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
		expect(mockCreateClient).not.toHaveBeenCalled();
	});

	it('creates a stateless service-role client once and caches it until reset', () => {
		const fakeClientA = { rpc: vi.fn() };
		const fakeClientB = { rpc: vi.fn() };
		mockCreateClient.mockReturnValueOnce(fakeClientA).mockReturnValueOnce(fakeClientB);
		mockEnv.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';

		expect(getEventWriterClient()).toBe(fakeClientA);
		expect(getEventWriterClient()).toBe(fakeClientA);
		expect(mockCreateClient).toHaveBeenCalledTimes(1);
		expect(mockCreateClient).toHaveBeenCalledWith('http://127.0.0.1:54321', 'service-role-secret', {
			auth: {
				persistSession: false,
				autoRefreshToken: false,
				detectSessionInUrl: false
			}
		});

		resetEventWriterClient();
		expect(getEventWriterClient()).toBe(fakeClientB);
		expect(mockCreateClient).toHaveBeenCalledTimes(2);
	});
});

describe('writeAuditEvent', () => {
	it('rejects with SUPABASE_SERVICE_ROLE_KEY error when env is cleared and no client is injected', async () => {
		await expect(
			writeAuditEvent(CONTEXT, {
				action: 'view',
				resourceType: 'patient',
				resourceId: '42'
			})
		).rejects.toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
		expect(mockCreateClient).not.toHaveBeenCalled();
	});

	it('calls write_event with stream=audit and normalized context and payload fields', async () => {
		const rpc = vi.fn().mockResolvedValue({ error: null });
		mockEnv.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';
		mockCreateClient.mockReturnValue({ rpc });

		await writeAuditEvent(CONTEXT, {
			action: 'view',
			resourceType: 'file',
			resourceId: 'synthetic.pdf',
			details: { endpoint: '/api/file-preview' }
		});

		expect(rpc).toHaveBeenCalledTimes(1);
		expect(rpc).toHaveBeenCalledWith('write_event', {
			p_stream: 'audit',
			p_actor_ref: CONTEXT.actorRef,
			p_request_id: CONTEXT.requestId,
			p_ip: '203.0.113.9',
			p_user_agent: null,
			p_payload: {
				action: 'view',
				resource_type: 'file',
				resource_id: 'synthetic.pdf',
				details: { endpoint: '/api/file-preview' }
			}
		});
	});

	it('accepts an injected mocked client without requiring SUPABASE_SERVICE_ROLE_KEY', async () => {
		const rpc = vi.fn().mockResolvedValue({ error: null });

		await writeAuditEvent(
			CONTEXT,
			{
				action: 'delete',
				resourceType: 'denial',
				resourceId: '77'
			},
			{ rpc } as any
		);

		expect(mockCreateClient).not.toHaveBeenCalled();
		expect(rpc).toHaveBeenCalledTimes(1);
		expect(rpc).toHaveBeenCalledWith('write_event', {
			p_stream: 'audit',
			p_actor_ref: CONTEXT.actorRef,
			p_request_id: CONTEXT.requestId,
			p_ip: '203.0.113.9',
			p_user_agent: null,
			p_payload: {
				action: 'delete',
				resource_type: 'denial',
				resource_id: '77',
				details: null
			}
		});
	});

	it('throws when the RPC returns an error', async () => {
		const rpcError = { code: '22023', message: 'invalid payload' };
		const rpc = vi.fn().mockResolvedValue({ error: rpcError });

		await expect(
			writeAuditEvent(CONTEXT, { action: 'view', resourceType: 'patient' }, { rpc } as any)
		).rejects.toBe(rpcError);
	});
});

describe('writeAppEvent', () => {
	it('rejects with SUPABASE_SERVICE_ROLE_KEY error when env is cleared and no client is injected', async () => {
		await expect(
			writeAppEvent(CONTEXT, {
				eventName: 'denial.updated',
				featureArea: 'denial',
				outcome: 'success'
			})
		).rejects.toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
		expect(mockCreateClient).not.toHaveBeenCalled();
	});

	it('calls write_event with stream=app and mapped context and payload fields', async () => {
		const rpc = vi.fn().mockResolvedValue({ error: null });

		await writeAppEvent(
			CONTEXT,
			{
				eventName: 'denial.closed',
				featureArea: 'denial',
				outcome: 'success',
				actorRoleIds: [3],
				permissionKey: 'denial.close',
				permissionSource: 'new',
				resourceType: 'denial',
				resourceId: '42',
				subjectPatientId: 17,
				subjectDenialId: 42,
				durationMs: 120,
				count: 1,
				metadata: { via: 'close_as_paid' }
			},
			{ rpc } as any
		);

		expect(rpc).toHaveBeenCalledTimes(1);
		expect(rpc).toHaveBeenCalledWith('write_event', {
			p_stream: 'app',
			p_actor_ref: CONTEXT.actorRef,
			p_request_id: CONTEXT.requestId,
			p_ip: '203.0.113.9',
			p_user_agent: null,
			p_payload: {
				event_name: 'denial.closed',
				feature_area: 'denial',
				outcome: 'success',
				actor_role_ids: [3],
				permission_key: 'denial.close',
				permission_source: 'new',
				resource_type: 'denial',
				resource_id: '42',
				subject_patient_id: 17,
				subject_denial_id: 42,
				session_id: null,
				duration_ms: 120,
				count: 1,
				metadata: { via: 'close_as_paid' }
			}
		});
	});

	it('defaults omitted optional app fields and permission_source to system', async () => {
		const rpc = vi.fn().mockResolvedValue({ error: null });

		await writeAppEvent(
			{ actorRef: null, requestId: null, ipAddress: 'not-an-ip' },
			{
				eventName: 'ai.tool_call',
				featureArea: 'ai',
				outcome: 'denied'
			},
			{ rpc } as any
		);

		expect(rpc).toHaveBeenCalledWith('write_event', {
			p_stream: 'app',
			p_actor_ref: null,
			p_request_id: null,
			p_ip: null,
			p_user_agent: null,
			p_payload: {
				event_name: 'ai.tool_call',
				feature_area: 'ai',
				outcome: 'denied',
				actor_role_ids: [],
				permission_key: null,
				permission_source: 'system',
				resource_type: null,
				resource_id: null,
				subject_patient_id: null,
				subject_denial_id: null,
				session_id: null,
				duration_ms: null,
				count: null,
				metadata: {}
			}
		});
	});
});
