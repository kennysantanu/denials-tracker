import { redirect } from '@sveltejs/kit';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import type { Actions } from './$types';

const SUPABASE_AUTH_COOKIE_PATTERNS = [
	/^sb-.*-auth-token(\.\d+)?$/,
	/^sb-.*-code-verifier$/
];

function isSupabaseAuthCookie(name: string, storageKey: string | undefined): boolean {
	if (
		storageKey &&
		(name === storageKey ||
			name.startsWith(`${storageKey}.`) ||
			name === `${storageKey}-code-verifier`)
	) {
		return true;
	}

	return SUPABASE_AUTH_COOKIE_PATTERNS.some((pattern) => pattern.test(name));
}

export const actions: Actions = {
	default: async ({ cookies, locals }) => {
		const user = await locals.getUser();
		const eventContext = buildEventContext(locals, user?.id ?? null);

		let signOutFailed = false;
		try {
			const { error } = await locals.supabase.auth.signOut();
			if (error) {
				signOutFailed = true;
			}
		} catch {
			signOutFailed = true;
		}

		if (signOutFailed) {
			const storageKey = locals.supabase.auth['storageKey'];
			for (const { name } of cookies.getAll()) {
				if (isSupabaseAuthCookie(name, storageKey)) {
					cookies.delete(name, { path: '/', secure: false });
				}
			}

			redirect(303, '/signin?logout=failed');
		}

		logAudit(eventContext, 'logout', 'session');
		redirect(303, '/signin');
	}
};
