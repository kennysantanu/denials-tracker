import { afterEach, describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase';
import { getHealthCounters } from '$lib/server/auditHealth';
import { setRolePermissions } from './rolePermissions';

afterEach(() => {
	vi.restoreAllMocks();
});

function createMockSupabase(rpcResult: {
	data?: number | null;
	error: { message: string } | null;
}) {
	return {
		rpc: vi.fn().mockResolvedValue(rpcResult)
	};
}

describe('setRolePermissions', () => {
	it('calls replace_role_permissions with default update operation', async () => {
		const sb = createMockSupabase({ data: 1, error: null });

		const result = await setRolePermissions(
			sb as unknown as SupabaseClient<Database>,
			42,
			['patient.read'],
			'user-123'
		);

		expect(result).toEqual({ error: null });
		expect(sb.rpc).toHaveBeenCalledWith('replace_role_permissions', {
			p_role_id: 42,
			p_keys: ['patient.read'],
			p_actor_user_id: 'user-123',
			p_operation: 'update'
		});
	});

	it('forwards explicit create operation and undefined actor', async () => {
		const sb = createMockSupabase({ data: 2, error: null });

		const result = await setRolePermissions(
			sb as unknown as SupabaseClient<Database>,
			7,
			['role.read', 'role.update'],
			undefined,
			'create'
		);

		expect(result).toEqual({ error: null });
		expect(sb.rpc).toHaveBeenCalledWith('replace_role_permissions', {
			p_role_id: 7,
			p_keys: ['role.read', 'role.update'],
			p_actor_user_id: undefined,
			p_operation: 'create'
		});
	});

	it('returns the RPC error on ordinary failure without incrementing auditWriteFailures', async () => {
		const rpcError = { code: '42501', message: 'Missing permission: role.update', hint: '' };
		const sb = createMockSupabase({ data: null, error: rpcError });
		const before = getHealthCounters();

		const result = await setRolePermissions(
			sb as unknown as SupabaseClient<Database>,
			9,
			['audit.read'],
			'user-456',
			'update'
		);

		expect(result).toEqual({ error: rpcError });
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
	});

	it('increments auditWriteFailures and returns a fixed safe message on tagged audit failure', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const rpcError = {
			code: '42501',
			message: 'permission denied for table audit_log detail=secret',
			details: 'internal',
			hint: 'audit_write_failed'
		};
		const sb = createMockSupabase({ data: null, error: rpcError });
		const before = getHealthCounters();

		const result = await setRolePermissions(
			sb as unknown as SupabaseClient<Database>,
			9,
			['audit.read'],
			'user-456',
			'update'
		);

		expect(result).toEqual({
			error: {
				code: 'audit_write_failed',
				message: 'Unable to record the audit entry for this action. No changes were saved.'
			}
		});
		expect(result.error?.message).not.toContain('audit_log');
		expect(result.error?.message).not.toContain('secret');
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);
	});
});
