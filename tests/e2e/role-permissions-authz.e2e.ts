import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { test, expect, userClient, credentials } from './fixtures';

async function createSyntheticRole(
	dbAdmin: SupabaseClient<Database>,
	initialKeys: string[] = []
): Promise<number> {
	const { data: role, error: roleError } = await dbAdmin
		.from('roles')
		.insert({ role_name: `test-role-authz-${randomUUID()}` })
		.select('id')
		.single();
	expect(roleError).toBeNull();
	const roleId = role!.id;

	if (initialKeys.length > 0) {
		const { error: permError } = await dbAdmin
			.from('role_permissions')
			.insert(initialKeys.map((permission_key) => ({ role_id: roleId, permission_key })));
		if (permError) {
			await dbAdmin.from('roles').delete().eq('id', roleId);
			throw permError;
		}
	}

	return roleId;
}

async function getRolePermissionKeys(
	dbAdmin: SupabaseClient<Database>,
	roleId: number
): Promise<string[]> {
	const { data, error } = await dbAdmin
		.from('role_permissions')
		.select('permission_key')
		.eq('role_id', roleId)
		.order('permission_key');
	expect(error).toBeNull();
	return (data ?? []).map((row) => row.permission_key);
}

async function cleanupSyntheticArtifacts(
	dbAdmin: SupabaseClient<Database>,
	opts: { roleIds: number[]; userId?: string }
) {
	if (opts.roleIds.length > 0) {
		const { error: auditError } = await dbAdmin
			.from('audit_log')
			.delete()
			.eq('resource_type', 'role')
			.in(
				'resource_id',
				opts.roleIds.map((id) => String(id))
			);
		expect(auditError).toBeNull();

		const { error: roleAssignError } = await dbAdmin
			.from('user_role_assignments')
			.delete()
			.in('role_id', opts.roleIds);
		expect(roleAssignError).toBeNull();
	}

	if (opts.userId) {
		const { error: userAssignError } = await dbAdmin
			.from('user_role_assignments')
			.delete()
			.eq('user_id', opts.userId);
		expect(userAssignError).toBeNull();

		const { error: deleteUserError } = await dbAdmin.auth.admin.deleteUser(opts.userId);
		if (deleteUserError && deleteUserError.status !== 404) {
			expect(deleteUserError).toBeNull();
		}
	}

	if (opts.roleIds.length > 0) {
		const { error: rolesError } = await dbAdmin.from('roles').delete().in('id', opts.roleIds);
		expect(rolesError).toBeNull();
	}
}

test('unauthorized personas cannot call replace_role_permissions', async ({
	dbAdmin,
	editorDb,
	readerDb,
	deniedDb
}) => {
	const roleId = await createSyntheticRole(dbAdmin, ['patient.read']);
	try {
		for (const client of [editorDb, readerDb, deniedDb]) {
			const res = await client.rpc('replace_role_permissions', {
				p_role_id: roleId,
				p_keys: ['audit.read', 'break_glass.admin'],
				p_operation: 'update'
			});
			expect(res.error?.code).toBe('42501');
		}

		expect(await getRolePermissionKeys(dbAdmin, roleId)).toEqual(['patient.read']);

		const audits = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('resource_type', 'role')
			.eq('resource_id', String(roleId));
		expect(audits.error).toBeNull();
		expect(audits.data).toEqual([]);
	} finally {
		await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [roleId] });
	}
});

test('admin can replace role permissions and writes a delta audit row', async ({ dbAdmin }) => {
	const roleId = await createSyntheticRole(dbAdmin, ['denial.read', 'patient.read']);
	const adminDb = await userClient('admin');
	const adminUser = credentials('admin');

	try {
		const res = await adminDb.rpc('replace_role_permissions', {
			p_role_id: roleId,
			p_keys: ['report.read', 'patient.read', 'dashboard.read'],
			p_actor_user_id: adminUser.id,
			p_operation: 'update'
		});
		expect(res.error).toBeNull();
		expect(res.data).toBe(3);

		const perms = await dbAdmin
			.from('role_permissions')
			.select('permission_key, created_by')
			.eq('role_id', roleId)
			.order('permission_key');
		expect(perms.error).toBeNull();
		expect(perms.data).toEqual([
			{ permission_key: 'dashboard.read', created_by: adminUser.id },
			{ permission_key: 'patient.read', created_by: adminUser.id },
			{ permission_key: 'report.read', created_by: adminUser.id }
		]);

		const audits = await dbAdmin
			.from('audit_log')
			.select('user_id, action, resource_type, resource_id, details')
			.eq('resource_type', 'role')
			.eq('resource_id', String(roleId));
		expect(audits.error).toBeNull();
		expect(audits.data).toHaveLength(1);
		expect(audits.data![0]).toEqual({
			user_id: adminUser.id,
			action: 'update',
			resource_type: 'role',
			resource_id: String(roleId),
			details: {
				source: 'replace_role_permissions',
				operation: 'update',
				added: ['dashboard.read', 'report.read'],
				removed: ['denial.read']
			}
		});
	} finally {
		await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [roleId] });
	}
});

test('admin passing a mismatched p_actor_user_id fails with 42501', async ({ dbAdmin }) => {
	const roleId = await createSyntheticRole(dbAdmin, ['patient.read']);
	const adminDb = await userClient('admin');
	const otherUser = credentials('editor');

	try {
		const res = await adminDb.rpc('replace_role_permissions', {
			p_role_id: roleId,
			p_keys: ['denial.read'],
			p_actor_user_id: otherUser.id,
			p_operation: 'update'
		});
		expect(res.error?.code).toBe('42501');
		expect(await getRolePermissionKeys(dbAdmin, roleId)).toEqual(['patient.read']);
	} finally {
		await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [roleId] });
	}
});

test('admin passing an unknown permission key fails with 22023', async ({ dbAdmin }) => {
	const roleId = await createSyntheticRole(dbAdmin, ['patient.read']);
	const adminDb = await userClient('admin');

	try {
		const res = await adminDb.rpc('replace_role_permissions', {
			p_role_id: roleId,
			p_keys: ['patient.read', 'nonexistent.permission.key'],
			p_operation: 'update'
		});
		expect(res.error?.code).toBe('22023');
		expect(res.error?.message).toContain('nonexistent.permission.key');
		expect(await getRolePermissionKeys(dbAdmin, roleId)).toEqual(['patient.read']);
	} finally {
		await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [roleId] });
	}
});

test('anti-escalation blocks granting unheld permissions while allowing held ones', async ({
	dbAdmin
}) => {
	const createdRoleIds: number[] = [];
	let createdUserId: string | undefined;

	try {
		const limitedRoleId = await createSyntheticRole(dbAdmin, ['role.read', 'role.update']);
		createdRoleIds.push(limitedRoleId);

		const targetRoleId = await createSyntheticRole(dbAdmin, []);
		createdRoleIds.push(targetRoleId);

		const email = `limited-role-mgr-${randomUUID()}@example.test`;
		const password = `Test!9-${randomUUID()}`;
		const { data: created, error: createUserError } = await dbAdmin.auth.admin.createUser({
			email,
			password,
			email_confirm: true,
			user_metadata: { username: `test-limited-${randomUUID()}` }
		});
		expect(createUserError).toBeNull();
		createdUserId = created.user!.id;

		const { error: assignError } = await dbAdmin.from('user_role_assignments').insert({
			user_id: createdUserId,
			role_id: limitedRoleId,
			reason: 'Synthetic anti-escalation test'
		});
		expect(assignError).toBeNull();

		const limitedDb = createClient<Database>(
			process.env.PUBLIC_SUPABASE_URL!,
			process.env.PUBLIC_SUPABASE_ANON_KEY!,
			{
				auth: { persistSession: false, autoRefreshToken: false }
			}
		);
		const { error: signInError } = await limitedDb.auth.signInWithPassword({ email, password });
		expect(signInError).toBeNull();

		const escalated = await limitedDb.rpc('replace_role_permissions', {
			p_role_id: targetRoleId,
			p_keys: ['audit.read'],
			p_operation: 'update'
		});
		expect(escalated.error?.code).toBe('42501');
		expect(escalated.error?.message).toContain('audit.read');
		expect(await getRolePermissionKeys(dbAdmin, targetRoleId)).toEqual([]);

		const allowed = await limitedDb.rpc('replace_role_permissions', {
			p_role_id: targetRoleId,
			p_keys: ['role.read'],
			p_operation: 'update'
		});
		expect(allowed.error).toBeNull();
		expect(allowed.data).toBe(1);
		expect(await getRolePermissionKeys(dbAdmin, targetRoleId)).toEqual(['role.read']);

		const audits = await dbAdmin
			.from('audit_log')
			.select('user_id, action, resource_type, resource_id, details')
			.eq('resource_type', 'role')
			.eq('resource_id', String(targetRoleId));
		expect(audits.error).toBeNull();
		expect(audits.data).toHaveLength(1);
		expect(audits.data![0]).toEqual({
			user_id: createdUserId,
			action: 'update',
			resource_type: 'role',
			resource_id: String(targetRoleId),
			details: {
				source: 'replace_role_permissions',
				operation: 'update',
				added: ['role.read'],
				removed: []
			}
		});
	} finally {
		await cleanupSyntheticArtifacts(dbAdmin, {
			roleIds: createdRoleIds,
			userId: createdUserId
		});
	}
});
