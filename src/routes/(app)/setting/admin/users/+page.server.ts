import { error, fail, redirect } from '@sveltejs/kit';
import { superValidate, message } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { z } from 'zod';
import { createClient } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import { passwordSchema } from '$lib/schemas/auth';
import { getServerSupabaseUrl } from '$lib/server/supabaseUrl';
import { logAudit } from '$lib/server/audit';
import { logAppEvent } from '$lib/server/appEvents';
import { buildEventContext } from '$lib/server/auditContext';
import { requirePermission } from '$lib/server/authz';
import {
	UUID_PATTERN,
	logPasswordResetOutcome,
	parseTargetUserId,
	resolvePasswordResetPermissionSource
} from '$lib/server/passwordEvents';
import { getUsers, createUser, updateUser, deleteUser } from '$lib/server/db/users';
import { getRoles } from '$lib/server/db/roles';
import { setUserActiveRole } from '$lib/server/db/userRoleAssignments';
import type { PageServerLoad, Actions } from './$types';

const createUserSchema = z.object({
	email: z.string().email('Valid email is required'),
	password: passwordSchema,
	role_id: z.coerce.number().optional()
});

const updateUserSchema = z.object({
	id: z.string().min(1, 'User ID is required'),
	role_id: z.coerce.number().optional()
});

const resetPasswordSchema = z.object({
	id: z.string().trim().regex(UUID_PATTERN, 'Valid user ID is required'),
	password: passwordSchema
});

const updateEmailSchema = z.object({
	id: z.string().min(1, 'User ID is required'),
	email: z.string().email('Valid email is required')
});

const updateUsernameSchema = z.object({
	id: z.string().min(1, 'User ID is required'),
	username: z.string().min(1, 'Username is required').max(100)
});

async function listAllAuthEmails(adminClient: any) {
	const emailMap = new Map<string, string>();
	let page = 1;
	const perPage = 1000;

	while (true) {
		const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage });
		if (error) return { emailMap, error };

		for (const user of data?.users ?? []) {
			emailMap.set(user.id, user.email ?? '');
		}

		if ((data?.users ?? []).length < perPage) break;
		page += 1;
	}

	return { emailMap, error: null };
}

export const load: PageServerLoad = async (event) => {
	const { locals } = event;
	const user = await locals.getUser();
	if (!user) redirect(303, '/signin');

	await requirePermission(event, 'user.read', { resourceType: 'user' });

	const [{ data: users, error: usersError }, { data: roles, error: rolesError }] =
		await Promise.all([getUsers(locals.supabase), getRoles(locals.supabase)]);

	if (usersError) {
		console.error('[admin/users] Failed to load users:', usersError);
		error(500, 'Failed to load users.');
	}

	if (rolesError) {
		console.error('[admin/users] Failed to load roles:', rolesError);
		error(500, 'Failed to load roles.');
	}

	// Fetch auth emails via service-role to show them in the table.
	const adminClient = createClient(getServerSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY);
	const { emailMap, error: authUsersError } = await listAllAuthEmails(adminClient);
	if (authUsersError) {
		console.error('[admin/users] Failed to load auth users:', authUsersError);
		error(500, 'Failed to load auth users.');
	}

	const usersWithEmail = (users ?? []).map((u: any) => {
		const active = (u.user_role_assignments ?? []).find((a: any) => !a.revoked_at);
		return {
			...u,
			email: emailMap.get(u.id) ?? null,
			role_id: active?.role_id ?? null,
			role_name: active?.roles?.role_name ?? null
		};
	});

	const createForm = await superValidate(zod(createUserSchema));
	const updateForm = await superValidate(zod(updateUserSchema));

	return {
		users: usersWithEmail,
		roles: roles ?? [],
		createForm,
		updateForm
	};
};

export const actions: Actions = {
	createUser: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'user.create', { resourceType: 'user' });

		const form = await superValidate(request, zod(createUserSchema));
		if (!form.valid) return fail(400, { createForm: form });

		const adminClient = createClient(getServerSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY);

		// Create auth user
		const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
			email: form.data.email,
			password: form.data.password,
			email_confirm: true
		});

		if (authError) return fail(500, { createForm: form, error: authError.message });

		// handle_new_user() trigger auto-creates public.users row.
		// Create canonical role assignment when a role was chosen.
		if (form.data.role_id) {
			const { error: assignError } = await setUserActiveRole(
				adminClient,
				authData.user.id,
				form.data.role_id,
				user.id,
				'admin: create user'
			);
			if (assignError) return fail(500, { createForm: form, error: assignError.message });
		}

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'create', 'user', authData.user.id, {
			email: form.data.email,
			role_id: form.data.role_id ?? null
		});
		logAppEvent(eventContext, {
			eventName: 'user.create',
			featureArea: 'admin.users',
			outcome: 'success',
			permissionKey: 'user.create',
			permissionSource: 'new',
			resourceType: 'user',
			resourceId: authData.user.id,
			metadata: { email: form.data.email, role_id: form.data.role_id ?? null }
		});

		return message(form, 'User created successfully');
	},

	updateUser: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'user.update', { resourceType: 'user' });

		const form = await superValidate(request, zod(updateUserSchema));
		if (!form.valid) return fail(400, { updateForm: form });

		const { id, role_id } = form.data;
		const newRole = role_id ?? null;

		// Read previous role for audit + change detection.
		const { data: prevAssignment } = await locals.supabase
			.from('user_role_assignments')
			.select('role_id')
			.eq('user_id', id)
			.is('revoked_at', null)
			.maybeSingle();
		const prevRole = (prevAssignment as any)?.role_id ?? null;

		const eventContext = buildEventContext(locals, user.id);

		// Update canonical assignment when the role actually changed.
		if (newRole !== prevRole) {
			const adminClient = createClient(getServerSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY);
			const { error: assignError } = await setUserActiveRole(
				adminClient,
				id,
				newRole,
				user.id,
				'admin: update user role'
			);
			if (assignError) return fail(500, { updateForm: form, error: assignError.message });

			logAppEvent(eventContext, {
				eventName: 'user.role_changed',
				featureArea: 'admin.users',
				outcome: 'success',
				permissionKey: 'user.update',
				permissionSource: 'new',
				resourceType: 'user',
				resourceId: id,
				metadata: { from_role: prevRole, to_role: newRole }
			});
		}

		logAudit(eventContext, 'update', 'user', id, { role_id: newRole });

		return message(form, 'User updated successfully');
	},

	deleteUser: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'user.delete', { resourceType: 'user' });

		const formData = await request.formData();
		const id = formData.get('id') as string;
		if (!id) return fail(400, { error: 'Invalid user ID' });

		// Prevent self-deletion
		if (id === user.id) return fail(400, { error: 'Cannot delete your own account' });

		const adminClient = createClient(getServerSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY);

		// Delete auth user first. If this fails, leave the app profile intact so
		// the user is not stranded with an auth account that has no profile row.
		const { error: authError } = await adminClient.auth.admin.deleteUser(id);
		if (authError) {
			return fail(500, { error: authError.message });
		}

		// Delete from public.users after auth deletion succeeds.
		const { error: dbError } = await deleteUser(locals.supabase, id);
		if (dbError) return fail(500, { error: dbError.message });

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'delete', 'user', id);
		logAppEvent(eventContext, {
			eventName: 'user.delete',
			featureArea: 'admin.users',
			outcome: 'success',
			permissionKey: 'user.delete',
			permissionSource: 'new',
			resourceType: 'user',
			resourceId: id
		});

		return { success: true };
	},

	resetPassword: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const authzResult = await requirePermission(event, 'user.update', { resourceType: 'user' });
		const permissionSource = resolvePasswordResetPermissionSource(authzResult.permissionSource);
		const eventContext = buildEventContext(locals, user.id);

		const formData = await request.formData();
		const targetUserId = parseTargetUserId(formData.get('id'));
		const form = await superValidate(formData, zod(resetPasswordSchema));
		if (!form.valid) {
			logPasswordResetOutcome(eventContext, {
				targetUserId,
				result: 'validation_failed',
				permissionSource,
				actorRoleIds: authzResult.roleIds
			});
			return fail(400, { form });
		}

		const { id, password } = form.data;

		try {
			const adminClient = createClient(getServerSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY);
			const { error: authError } = await adminClient.auth.admin.updateUserById(id, { password });
			if (authError) {
				logPasswordResetOutcome(eventContext, {
					targetUserId,
					result: 'password_provider_error',
					permissionSource,
					actorRoleIds: authzResult.roleIds
				});
				return fail(500, { form, error: 'Failed to reset password' });
			}
		} catch {
			logPasswordResetOutcome(eventContext, {
				targetUserId,
				result: 'password_provider_error',
				permissionSource,
				actorRoleIds: authzResult.roleIds
			});
			return fail(500, { form, error: 'Failed to reset password' });
		}

		logPasswordResetOutcome(eventContext, {
			targetUserId,
			result: 'success',
			permissionSource,
			actorRoleIds: authzResult.roleIds
		});

		return message(form, 'Password reset successfully');
	},

	updateEmail: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'user.update', { resourceType: 'user' });

		const form = await superValidate(request, zod(updateEmailSchema));
		if (!form.valid) return fail(400, { form });

		const { id, email } = form.data;

		const adminClient = createClient(getServerSupabaseUrl(), env.SUPABASE_SERVICE_ROLE_KEY);
		const { error: authError } = await adminClient.auth.admin.updateUserById(id, {
			email,
			email_confirm: true
		});
		if (authError) return fail(500, { form, error: authError.message });

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'update', 'user', id, { email });
		logAppEvent(eventContext, {
			eventName: 'user.email_changed',
			featureArea: 'admin.users',
			outcome: 'success',
			permissionKey: 'user.update',
			permissionSource: 'new',
			resourceType: 'user',
			resourceId: id,
			metadata: { email }
		});

		return message(form, 'Email updated successfully');
	},

	updateUsername: async (event) => {
		const { request, locals } = event;
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		await requirePermission(event, 'user.update', { resourceType: 'user' });

		const form = await superValidate(request, zod(updateUsernameSchema));
		if (!form.valid) return fail(400, { form });

		const { id, username } = form.data;

		const { error: dbError } = await updateUser(locals.supabase, id, { username });
		if (dbError) return fail(500, { form, error: dbError.message });

		const eventContext = buildEventContext(locals, user.id);
		logAudit(eventContext, 'update', 'user', id, { username });
		logAppEvent(eventContext, {
			eventName: 'user.username_changed',
			featureArea: 'admin.users',
			outcome: 'success',
			permissionKey: 'user.update',
			permissionSource: 'new',
			resourceType: 'user',
			resourceId: id,
			metadata: { username }
		});

		return message(form, 'Username updated successfully');
	}
};
