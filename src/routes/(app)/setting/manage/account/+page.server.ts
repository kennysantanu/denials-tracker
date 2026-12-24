import { fail, redirect } from '@sveltejs/kit';
import { superValidate, message } from 'sveltekit-superforms';
import { zod4 as zod } from 'sveltekit-superforms/adapters';
import { z } from 'zod';
import { passwordSchema } from '$lib/schemas/auth';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import {
	classifyCurrentPasswordVerificationError,
	logPasswordChangeOutcome
} from '$lib/server/passwordEvents';
import { updateUser } from '$lib/server/db/users';
import type { PageServerLoad, Actions } from './$types';

const VERIFICATION_PROVIDER_ERROR_MESSAGE = 'Unable to verify current password. Please try again.';
const PARTIAL_COMPLETION_MESSAGE =
	'Your password was changed, but your account status could not be updated.';

const updateUsernameSchema = z.object({
	username: z.string().trim().min(1, 'Username is required').max(100, 'Username is too long')
});

const changePasswordSchema = z
	.object({
		currentPassword: z.string().min(1, 'Current password is required'),
		newPassword: passwordSchema,
		confirmPassword: z.string().min(1, 'Please confirm your new password')
	})
	.refine((data) => data.newPassword === data.confirmPassword, {
		message: 'Passwords do not match',
		path: ['confirmPassword']
	});

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = await locals.getUser();
	if (!user) redirect(303, '/signin');

	const [{ data: profile }, form] = await Promise.all([
		locals.supabase.from('users').select('username').eq('id', user.id).single(),
		superValidate(zod(changePasswordSchema))
	]);

	return {
		form,
		username: profile?.username ?? '',
		expired: url.searchParams.get('expired') === '1'
	};
};

export const actions: Actions = {
	updateUsername: async ({ request, locals }) => {
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const formData = await request.formData();
		const parsed = updateUsernameSchema.safeParse({
			username: formData.get('username')
		});

		if (!parsed.success) {
			return fail(400, { error: parsed.error.issues[0]?.message ?? 'Invalid username' });
		}

		const { username } = parsed.data;
		const { error } = await updateUser(locals.supabase, user.id, { username });
		if (error) return fail(500, { error: error.message });

		logAudit(buildEventContext(locals, user.id), 'update', 'user', user.id, { username });

		return { success: true, username };
	},

	changePassword: async ({ request, locals }) => {
		const user = await locals.getUser();
		if (!user) redirect(303, '/signin');

		const eventContext = buildEventContext(locals, user.id);
		const form = await superValidate(request, zod(changePasswordSchema));
		if (!form.valid) {
			logPasswordChangeOutcome(eventContext, {
				targetUserId: user.id,
				result: 'validation_failed'
			});
			return fail(400, { form });
		}

		const { currentPassword, newPassword } = form.data;

		if (!user.email) {
			logPasswordChangeOutcome(eventContext, {
				targetUserId: user.id,
				result: 'verification_provider_error'
			});
			return fail(500, {
				form,
				error: VERIFICATION_PROVIDER_ERROR_MESSAGE
			});
		}

		// Verify current password
		let verificationResult: 'current_password_rejected' | 'verification_provider_error' | null =
			null;
		try {
			const { error: signInError } = await locals.supabase.auth.signInWithPassword({
				email: user.email,
				password: currentPassword
			});

			if (signInError) {
				verificationResult = classifyCurrentPasswordVerificationError(signInError);
			}
		} catch (caught) {
			verificationResult = classifyCurrentPasswordVerificationError(caught);
		}

		if (verificationResult === 'current_password_rejected') {
			logPasswordChangeOutcome(eventContext, {
				targetUserId: user.id,
				result: 'current_password_rejected'
			});
			return fail(400, {
				form,
				error: 'Current password is incorrect'
			});
		}

		if (verificationResult === 'verification_provider_error') {
			logPasswordChangeOutcome(eventContext, {
				targetUserId: user.id,
				result: 'verification_provider_error'
			});
			return fail(500, {
				form,
				error: VERIFICATION_PROVIDER_ERROR_MESSAGE
			});
		}

		// Update password
		try {
			const { error: updateError } = await locals.supabase.auth.updateUser({
				password: newPassword
			});

			if (updateError) {
				logPasswordChangeOutcome(eventContext, {
					targetUserId: user.id,
					result: 'password_provider_error'
				});
				return fail(500, {
					form,
					error: 'Failed to update password'
				});
			}
		} catch {
			logPasswordChangeOutcome(eventContext, {
				targetUserId: user.id,
				result: 'password_provider_error'
			});
			return fail(500, {
				form,
				error: 'Failed to update password'
			});
		}

		// Confirm the request-scoped timestamp update affects exactly one row.
		let timestampUpdated = false;
		try {
			const { data: updatedRows, error: timestampError } = await locals.supabase
				.from('users')
				.update({ password_changed_at: new Date().toISOString() })
				.eq('id', user.id)
				.select('id');

			timestampUpdated = !timestampError && Array.isArray(updatedRows) && updatedRows.length === 1;
		} catch {
			timestampUpdated = false;
		}

		if (!timestampUpdated) {
			logPasswordChangeOutcome(eventContext, {
				targetUserId: user.id,
				result: 'partial_completion'
			});
			return fail(500, {
				form,
				error: PARTIAL_COMPLETION_MESSAGE
			});
		}

		logPasswordChangeOutcome(eventContext, {
			targetUserId: user.id,
			result: 'success'
		});

		return message(form, 'Password updated successfully');
	}
};
