import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { test, expect, userClient, credentials, signIn } from './fixtures';

interface LimitedUser {
	userId: string;
	roleId: number;
	email: string;
	password: string;
	client: SupabaseClient<Database>;
}

async function createSyntheticRole(
	dbAdmin: SupabaseClient<Database>,
	initialKeys: string[] = [],
	createdBy: string | null = null
): Promise<number> {
	const { data: role, error: roleError } = await dbAdmin
		.from('roles')
		.insert({ role_name: `test-role-authz-${randomUUID()}`, created_by: createdBy })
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
		const { error: userAuditError } = await dbAdmin
			.from('audit_log')
			.delete()
			.eq('user_id', opts.userId);
		expect(userAuditError).toBeNull();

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

async function createLimitedUser(
	dbAdmin: SupabaseClient<Database>,
	permissionKeys: string[]
): Promise<LimitedUser> {
	const suffix = randomUUID();
	const roleId = await createSyntheticRole(dbAdmin, permissionKeys);

	const email = `limited-role-mgr-${suffix}@example.test`;
	const password = `Test!9-${randomUUID()}`;
	const { data: created, error: createUserError } = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true,
		user_metadata: { username: `test-limited-${suffix}` }
	});
	if (createUserError) {
		await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [roleId] });
		throw createUserError;
	}

	const userId = created.user!.id;

	const { error: assignError } = await dbAdmin.from('user_role_assignments').insert({
		user_id: userId,
		role_id: roleId,
		reason: 'Synthetic role-permissions authz test'
	});
	if (assignError) {
		await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [roleId], userId });
		throw assignError;
	}

	const client = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false }
		}
	);
	const { error: signInError } = await client.auth.signInWithPassword({ email, password });
	if (signInError) {
		await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [roleId], userId });
		throw signInError;
	}

	return { userId, roleId, email, password, client };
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
		const limited = await createLimitedUser(dbAdmin, ['role.read', 'role.update']);
		createdRoleIds.push(limited.roleId);
		createdUserId = limited.userId;

		const targetRoleId = await createSyntheticRole(dbAdmin, []);
		createdRoleIds.push(targetRoleId);

		const escalated = await limited.client.rpc('replace_role_permissions', {
			p_role_id: targetRoleId,
			p_keys: ['audit.read'],
			p_operation: 'update'
		});
		expect(escalated.error?.code).toBe('42501');
		expect(escalated.error?.message).toContain('audit.read');
		expect(await getRolePermissionKeys(dbAdmin, targetRoleId)).toEqual([]);

		const allowed = await limited.client.rpc('replace_role_permissions', {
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

test('anti-escalation blocks removing unheld permissions while allowing held removals', async ({
	dbAdmin
}) => {
	const createdRoleIds: number[] = [];
	let createdUserId: string | undefined;

	try {
		const limited = await createLimitedUser(dbAdmin, ['role.read', 'role.update']);
		createdRoleIds.push(limited.roleId);
		createdUserId = limited.userId;

		const protectedRoleId = await createSyntheticRole(dbAdmin, ['audit.read', 'role.read']);
		createdRoleIds.push(protectedRoleId);

		const ownedRoleId = await createSyntheticRole(dbAdmin, ['role.read']);
		createdRoleIds.push(ownedRoleId);

		const blocked = await limited.client.rpc('replace_role_permissions', {
			p_role_id: protectedRoleId,
			p_keys: ['role.read'],
			p_operation: 'update'
		});
		expect(blocked.error?.code).toBe('42501');
		expect(blocked.error?.message).toContain(
			'Cannot remove permission not held by caller: audit.read'
		);
		expect(await getRolePermissionKeys(dbAdmin, protectedRoleId)).toEqual([
			'audit.read',
			'role.read'
		]);

		const blockedAudits = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('resource_type', 'role')
			.eq('resource_id', String(protectedRoleId));
		expect(blockedAudits.error).toBeNull();
		expect(blockedAudits.data).toEqual([]);

		const allowed = await limited.client.rpc('replace_role_permissions', {
			p_role_id: ownedRoleId,
			p_keys: [],
			p_operation: 'update'
		});
		expect(allowed.error).toBeNull();
		expect(allowed.data).toBe(0);
		expect(await getRolePermissionKeys(dbAdmin, ownedRoleId)).toEqual([]);

		const allowedAudits = await dbAdmin
			.from('audit_log')
			.select('user_id, action, resource_type, resource_id, details')
			.eq('resource_type', 'role')
			.eq('resource_id', String(ownedRoleId));
		expect(allowedAudits.error).toBeNull();
		expect(allowedAudits.data).toHaveLength(1);
		expect(allowedAudits.data![0]).toEqual({
			user_id: createdUserId,
			action: 'update',
			resource_type: 'role',
			resource_id: String(ownedRoleId),
			details: {
				source: 'replace_role_permissions',
				operation: 'update',
				added: [],
				removed: ['role.read']
			}
		});
	} finally {
		await cleanupSyntheticArtifacts(dbAdmin, {
			roleIds: createdRoleIds,
			userId: createdUserId
		});
	}
});

test('role.create-only caller cannot rewrite an established or unowned role but can populate own empty role', async ({
	dbAdmin
}) => {
	const createdRoleIds: number[] = [];
	let createdUserId: string | undefined;

	try {
		const limited = await createLimitedUser(dbAdmin, ['role.create', 'role.read']);
		createdRoleIds.push(limited.roleId);
		createdUserId = limited.userId;

		const establishedRoleId = await createSyntheticRole(dbAdmin, ['role.read']);
		createdRoleIds.push(establishedRoleId);

		const unownedEmptyRoleId = await createSyntheticRole(dbAdmin, []);
		createdRoleIds.push(unownedEmptyRoleId);

		const emptyRoleId = await createSyntheticRole(dbAdmin, [], limited.userId);
		createdRoleIds.push(emptyRoleId);

		const blocked = await limited.client.rpc('replace_role_permissions', {
			p_role_id: establishedRoleId,
			p_keys: ['role.read'],
			p_operation: 'create'
		});
		expect(blocked.error?.code).toBe('42501');
		expect(blocked.error?.message).toContain('Role already exists; role.update required');
		expect(await getRolePermissionKeys(dbAdmin, establishedRoleId)).toEqual(['role.read']);

		const blockedAudits = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('resource_type', 'role')
			.eq('resource_id', String(establishedRoleId));
		expect(blockedAudits.error).toBeNull();
		expect(blockedAudits.data).toEqual([]);

		const unownedBlocked = await limited.client.rpc('replace_role_permissions', {
			p_role_id: unownedEmptyRoleId,
			p_keys: ['role.read'],
			p_operation: 'create'
		});
		expect(unownedBlocked.error?.code).toBe('42501');
		expect(unownedBlocked.error?.message).toContain('Role was not created by the caller');
		expect(await getRolePermissionKeys(dbAdmin, unownedEmptyRoleId)).toEqual([]);

		const unownedBlockedAudits = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('resource_type', 'role')
			.eq('resource_id', String(unownedEmptyRoleId));
		expect(unownedBlockedAudits.error).toBeNull();
		expect(unownedBlockedAudits.data).toEqual([]);

		const allowed = await limited.client.rpc('replace_role_permissions', {
			p_role_id: emptyRoleId,
			p_keys: ['role.read'],
			p_operation: 'create'
		});
		expect(allowed.error).toBeNull();
		expect(allowed.data).toBe(1);
		expect(await getRolePermissionKeys(dbAdmin, emptyRoleId)).toEqual(['role.read']);

		const allowedAudits = await dbAdmin
			.from('audit_log')
			.select('user_id, action, resource_type, resource_id, details')
			.eq('resource_type', 'role')
			.eq('resource_id', String(emptyRoleId));
		expect(allowedAudits.error).toBeNull();
		expect(allowedAudits.data).toHaveLength(1);
		expect(allowedAudits.data![0]).toEqual({
			user_id: createdUserId,
			action: 'create',
			resource_type: 'role',
			resource_id: String(emptyRoleId),
			details: {
				source: 'replace_role_permissions',
				operation: 'create',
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

test('anonymous client cannot call replace_role_permissions', async ({ dbAdmin }) => {
	const roleId = await createSyntheticRole(dbAdmin, ['patient.read']);
	const anonDb = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false }
		}
	);

	try {
		const res = await anonDb.rpc('replace_role_permissions', {
			p_role_id: roleId,
			p_keys: ['audit.read'],
			p_operation: 'update'
		});
		expect(res.error).not.toBeNull();
		expect(res.error?.message).toMatch(/permission denied for function/i);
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

test('service-role client cannot call replace_role_permissions', async ({ dbAdmin }) => {
	const roleId = await createSyntheticRole(dbAdmin, ['patient.read']);

	try {
		const res = await dbAdmin.rpc('replace_role_permissions', {
			p_role_id: roleId,
			p_keys: ['audit.read'],
			p_operation: 'update'
		});
		expect(res.error?.code).toBe('42501');
		expect(res.error?.message).toMatch(/permission denied for function/i);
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

test('admin passing a NULL key element fails with 22023', async ({ dbAdmin }) => {
	const roleId = await createSyntheticRole(dbAdmin, ['patient.read']);
	const adminDb = await userClient('admin');

	try {
		const res = await adminDb.rpc('replace_role_permissions', {
			p_role_id: roleId,
			p_keys: ['patient.read', null] as unknown as string[],
			p_operation: 'update'
		});
		expect(res.error?.code).toBe('22023');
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

test('admin passing an invalid p_operation fails with 22023', async ({ dbAdmin }) => {
	const roleId = await createSyntheticRole(dbAdmin, ['patient.read']);
	const adminDb = await userClient('admin');

	try {
		const res = await adminDb.rpc('replace_role_permissions', {
			p_role_id: roleId,
			p_keys: ['denial.read'],
			p_operation: 'delete'
		});
		expect(res.error?.code).toBe('22023');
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

test('admin 3-argument call defaults p_operation to update', async ({ dbAdmin }) => {
	const roleId = await createSyntheticRole(dbAdmin, ['patient.read']);
	const adminDb = await userClient('admin');
	const adminUser = credentials('admin');

	try {
		const res = await adminDb.rpc('replace_role_permissions', {
			p_role_id: roleId,
			p_keys: ['denial.read'],
			p_actor_user_id: adminUser.id
		});
		expect(res.error).toBeNull();
		expect(res.data).toBe(1);
		expect(await getRolePermissionKeys(dbAdmin, roleId)).toEqual(['denial.read']);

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
				added: ['denial.read'],
				removed: ['patient.read']
			}
		});
	} finally {
		await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [roleId] });
	}
});

test('admin creates a role via UI and persists permission grant and create audit row', async ({
	page,
	dbAdmin
}) => {
	const roleName = `test-ui-role-${randomUUID()}`;
	const adminUser = credentials('admin');
	let createdRoleId: number | undefined;

	try {
		await signIn(page, 'admin');
		await page.goto('/setting/admin/roles');

		await page.getByRole('button', { name: 'Add role' }).click();

		const addForm = page.locator('form[action="?/createRole"]');
		await addForm.locator('#role_name').fill(roleName);
		await addForm
			.locator('label', { has: page.locator('code', { hasText: /^patient\.read$/ }) })
			.locator('input[type="checkbox"]')
			.check();
		await addForm.getByRole('button', { name: 'Create role' }).click();

		await expect(page.getByText('Role created successfully')).toBeVisible();

		const { data: createdRole, error: roleError } = await dbAdmin
			.from('roles')
			.select('id, role_name')
			.eq('role_name', roleName)
			.single();
		expect(roleError).toBeNull();
		expect(createdRole).not.toBeNull();
		createdRoleId = createdRole!.id;

		expect(await getRolePermissionKeys(dbAdmin, createdRoleId)).toEqual(['patient.read']);

		const audits = await dbAdmin
			.from('audit_log')
			.select('user_id, action, resource_type, resource_id, details')
			.eq('resource_type', 'role')
			.eq('resource_id', String(createdRoleId))
			.eq('action', 'create')
			.contains('details', { source: 'replace_role_permissions' });
		expect(audits.error).toBeNull();
		expect(audits.data).toHaveLength(1);
		expect(audits.data![0]).toEqual({
			user_id: adminUser.id,
			action: 'create',
			resource_type: 'role',
			resource_id: String(createdRoleId),
			details: {
				source: 'replace_role_permissions',
				operation: 'create',
				added: ['patient.read'],
				removed: []
			}
		});
	} finally {
		if (createdRoleId === undefined) {
			const { data: leftover } = await dbAdmin
				.from('roles')
				.select('id')
				.eq('role_name', roleName)
				.maybeSingle();
			if (leftover) createdRoleId = leftover.id;
		}
		if (createdRoleId !== undefined) {
			await cleanupSyntheticArtifacts(dbAdmin, { roleIds: [createdRoleId] });
		}
	}
});

test('role.create-only caller cleans up orphan role when UI grant assignment fails', async ({
	page,
	dbAdmin
}) => {
	const roleName = `test-ui-orphan-role-${randomUUID()}`;
	const createdRoleIds: number[] = [];
	let createdUserId: string | undefined;

	try {
		// admin.read is required by /setting/admin/+layout.server.ts to render the
		// admin roles page; the user intentionally lacks role.delete, role.update,
		// audit.read, and break_glass.admin.
		const limited = await createLimitedUser(dbAdmin, ['admin.read', 'role.create', 'role.read']);
		createdRoleIds.push(limited.roleId);
		createdUserId = limited.userId;

		await page.goto('/signin?redirectTo=%2Fsetting%2Fadmin%2Froles');
		await page.locator('input[name="email"]').fill(limited.email);
		await page.locator('input[name="password"]').fill(limited.password);
		await page.getByRole('button', { name: /sign in/i }).click();
		await expect(page).toHaveURL(/\/setting\/admin\/roles$/);

		await page.getByRole('button', { name: 'Add role' }).click();

		const addForm = page.locator('form[action="?/createRole"]');
		await addForm.locator('#role_name').fill(roleName);
		await addForm
			.locator('label', { has: page.locator('code', { hasText: /^audit\.read$/ }) })
			.locator('input[type="checkbox"]')
			.check();
		await addForm.getByRole('button', { name: 'Create role' }).click();

		await expect(page.locator('main').getByRole('alert')).toContainText(
			'Cannot grant permission not held by caller: audit.read'
		);

		const { data: orphanRole, error: lookupError } = await dbAdmin
			.from('roles')
			.select('id')
			.eq('role_name', roleName)
			.maybeSingle();
		expect(lookupError).toBeNull();
		expect(orphanRole).toBeNull();
	} finally {
		const { data: leftover } = await dbAdmin
			.from('roles')
			.select('id')
			.eq('role_name', roleName)
			.maybeSingle();
		if (leftover) createdRoleIds.push(leftover.id);

		await cleanupSyntheticArtifacts(dbAdmin, {
			roleIds: createdRoleIds,
			userId: createdUserId
		});
	}
});
