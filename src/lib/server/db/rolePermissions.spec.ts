import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase';
import { setRolePermissions } from './rolePermissions';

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

	it('returns the RPC error on failure', async () => {
		const rpcError = { message: 'Missing permission: role.update' };
		const sb = createMockSupabase({ data: null, error: rpcError });

		const result = await setRolePermissions(
			sb as unknown as SupabaseClient<Database>,
			9,
			['audit.read'],
			'user-456',
			'update'
		);

		expect(result).toEqual({ error: rpcError });
	});
});
