import type { SupabaseClient } from '@supabase/supabase-js';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	resolveAuthorizationsDefaultView,
	type ResolvedDefaultView
} from '$lib/authorization/defaultView';
import type { Database } from '$lib/supabase';

/**
 * Names of system preferences that are managed by dedicated UIs
 * (admin AI config, session timeout, etc.) and must NOT appear in:
 *   - the admin generic "Other preferences" list
 *   - the per-user overrides page
 */
export const MANAGED_PREFERENCE_NAMES: ReadonlySet<string> = new Set([
	'ai_base_url',
	'ai_model_name',
	'ai_enabled',
	'idle_timeout_minutes',
	'ai_chat_system_prompt',
	'ai_reasoning_effort',
	'wiki_enabled'
]);

/**
 * Names of per-user preferences that have a structured editor on the
 * user preferences page and must not be exposed or mutated through the
 * generic per-user text form.
 */
export const STRUCTURED_USER_PREFERENCE_NAMES: ReadonlySet<string> = new Set([
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME
]);

export interface LoadedAuthorizationsDefaultView extends ResolvedDefaultView {
	available: boolean;
	preferenceId: number | null;
}

export function getSystemPreferences(supabase: SupabaseClient<Database>) {
	return supabase.from('preferences').select('*').order('name');
}

export function getSystemPreference(supabase: SupabaseClient<Database>, name: string) {
	return supabase.from('preferences').select('*').eq('name', name).single();
}

export function getNamedSystemPreference(supabase: SupabaseClient<Database>, name: string) {
	return supabase
		.from('preferences')
		.select('id, name, data_type, value')
		.eq('name', name)
		.maybeSingle();
}

/**
 * Atomically insert-or-update a system preference by unique `name`.
 * Uses ON CONFLICT (name) so concurrent callers cannot race between
 * a SELECT-then-INSERT.
 */
export function setSystemPreference(
	supabase: SupabaseClient<Database>,
	name: string,
	value: string | null,
	dataType: string = 'string'
) {
	return supabase
		.from('preferences')
		.upsert({ name, value, data_type: dataType }, { onConflict: 'name' })
		.select()
		.single();
}

export function getUserPreferences(supabase: SupabaseClient<Database>, userId: string) {
	return supabase
		.from('preference_users')
		.select('*, preferences(name, data_type)')
		.eq('user_id', userId);
}

export function getUserPreferenceById(
	supabase: SupabaseClient<Database>,
	preferenceId: number,
	userId: string
) {
	return supabase
		.from('preference_users')
		.select('preference_id, user_id, user_value')
		.eq('preference_id', preferenceId)
		.eq('user_id', userId)
		.maybeSingle();
}

export function setUserPreference(
	supabase: SupabaseClient<Database>,
	preferenceId: number,
	userId: string,
	value: string | null
) {
	return supabase
		.from('preference_users')
		.upsert(
			{ preference_id: preferenceId, user_id: userId, user_value: value },
			{ onConflict: 'preference_id,user_id' }
		)
		.select()
		.single();
}

export function deleteUserPreference(
	supabase: SupabaseClient<Database>,
	preferenceId: number,
	userId: string
) {
	return supabase
		.from('preference_users')
		.delete()
		.eq('preference_id', preferenceId)
		.eq('user_id', userId);
}

function unavailableDefaultView(preferenceId: number | null = null): LoadedAuthorizationsDefaultView {
	return {
		available: false,
		preferenceId,
		effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
		effectiveSource: 'builtin',
		hasPersonalOverride: false,
		personalView: null,
		personalInvalid: false,
		systemView: null,
		systemInvalid: false
	};
}

export async function loadAuthorizationsDefaultViewPreference(
	supabase: SupabaseClient<Database>,
	userId: string
): Promise<LoadedAuthorizationsDefaultView> {
	const { data: systemPref, error: systemError } = await getNamedSystemPreference(
		supabase,
		AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME
	);

	if (systemError) {
		console.error('[preferences] Failed to load authorizations default view preference', {
			code: systemError.code
		});
		return unavailableDefaultView();
	}

	if (!systemPref) {
		console.error('[preferences] Authorizations default view preference seed is missing', {
			code: 'missing_seed'
		});
		return unavailableDefaultView();
	}

	const { data: userPref, error: userError } = await getUserPreferenceById(
		supabase,
		systemPref.id,
		userId
	);

	if (userError) {
		console.error('[preferences] Failed to load user authorizations default view override', {
			code: userError.code
		});
		return unavailableDefaultView(systemPref.id);
	}

	const resolved = resolveAuthorizationsDefaultView({
		personalRow: userPref ? { user_value: userPref.user_value } : null,
		systemRaw: systemPref.value
	});

	return {
		available: true,
		preferenceId: systemPref.id,
		...resolved
	};
}
