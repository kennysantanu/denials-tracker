import { redirect } from '@sveltejs/kit';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import type { Actions } from './$types';

export const actions: Actions = {
	default: async ({ locals }) => {
		const user = await locals.getUser();
		const eventContext = buildEventContext(locals, user?.id ?? null);

		logAudit(eventContext, 'logout', 'session');

		await locals.supabase.auth.signOut();
		redirect(303, '/signin');
	}
};
