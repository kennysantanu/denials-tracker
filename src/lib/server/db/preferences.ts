import type { SupabaseClient } from '@supabase/supabase-js';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	encodeAuthorizationsDefaultView,
	parseAuthorizationsDefaultViewJson,
	validateAuthorizationsDefaultView,
	type AuthorizationsDefaultView,
	type DefaultViewSource
} from '$lib/authorization/defaultView';
import {
	BUILT_IN_REPORT_DEFAULT_VIEW,
	encodeReportDefaultView,
	parseReportDefaultViewJson,
	REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
	validateReportDefaultView,
	type ReportDefaultView
} from '$lib/report/defaultView';
import { logAudit } from '$lib/server/audit';
import type { EventContext } from '$lib/server/auditContext';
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

export type ParsePageDefaultViewResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface PageDefaultViewDefinition<T> {
	readonly name: string;
	readonly builtIn: T;
	readonly validate: (candidate: unknown) => ParsePageDefaultViewResult<T>;
	readonly parseJson: (raw: string | null) => ParsePageDefaultViewResult<T>;
	readonly encode: (view: T) => string;
}

export interface ResolvedPageDefaultView<T> {
	effectiveView: T;
	effectiveSource: DefaultViewSource;
	hasPersonalOverride: boolean;
	personalView: T | null;
	personalInvalid: boolean;
	systemView: T | null;
	systemInvalid: boolean;
}

export interface LoadedPageDefaultView<T> extends ResolvedPageDefaultView<T> {
	available: boolean;
	preferenceId: number | null;
}

export type LoadedAuthorizationsDefaultView = LoadedPageDefaultView<AuthorizationsDefaultView>;
export type LoadedReportDefaultView = LoadedPageDefaultView<ReportDefaultView>;

export type SavePageDefaultViewResult<T> =
	| {
			ok: true;
			preferenceId: number;
			value: T;
	  }
	| {
			ok: false;
			kind: 'validation';
			error: string;
	  }
	| {
			ok: false;
			kind: 'unavailable';
			code: string;
	  }
	| {
			ok: false;
			kind: 'write';
			code: string;
	  };

export type RemovePageDefaultViewResult =
	| {
			ok: true;
			preferenceId: number;
	  }
	| {
			ok: false;
			kind: 'unavailable';
			code: string;
	  }
	| {
			ok: false;
			kind: 'write';
			code: string;
	  };

export interface StructuredDefaultViewRegistryEntry {
	readonly name: string;
	readonly dataType: 'json';
	readonly validateAndEncodeJson: (
		raw: string | null
	) => { ok: true; encoded: string } | { ok: false; error: string };
}

function toRegistryEntry<T>(
	definition: PageDefaultViewDefinition<T>
): StructuredDefaultViewRegistryEntry {
	return {
		name: definition.name,
		dataType: 'json',
		validateAndEncodeJson(raw: string | null) {
			const parsed = definition.parseJson(raw);
			if (!parsed.ok) return parsed;
			return { ok: true, encoded: definition.encode(parsed.value) };
		}
	};
}

export const AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION: PageDefaultViewDefinition<AuthorizationsDefaultView> =
	{
		name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
		builtIn: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
		validate: validateAuthorizationsDefaultView,
		parseJson: parseAuthorizationsDefaultViewJson,
		encode: encodeAuthorizationsDefaultView
	};

export const REPORT_DEFAULT_VIEW_DEFINITION: PageDefaultViewDefinition<ReportDefaultView> = {
	name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
	builtIn: BUILT_IN_REPORT_DEFAULT_VIEW,
	validate: validateReportDefaultView,
	parseJson: parseReportDefaultViewJson,
	encode: encodeReportDefaultView
};

export const PAGE_DEFAULT_VIEW_REGISTRY: ReadonlyMap<string, StructuredDefaultViewRegistryEntry> =
	new Map([
		[
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION.name,
			toRegistryEntry(AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION)
		],
		[REPORT_DEFAULT_VIEW_DEFINITION.name, toRegistryEntry(REPORT_DEFAULT_VIEW_DEFINITION)]
	]);

export function getPageDefaultViewRegistryEntry(
	name: string
): StructuredDefaultViewRegistryEntry | null {
	return PAGE_DEFAULT_VIEW_REGISTRY.get(name) ?? null;
}

/**
 * Names of per-user preferences that have a structured editor on the
 * user preferences page and must not be exposed or mutated through the
 * generic per-user text form.
 */
export const STRUCTURED_USER_PREFERENCE_NAMES: ReadonlySet<string> = new Set(
	PAGE_DEFAULT_VIEW_REGISTRY.keys()
);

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

export function resolvePageDefaultView<T>(
	definition: PageDefaultViewDefinition<T>,
	input: {
		personalRow: { user_value: string | null } | null;
		systemRaw: string | null;
	}
): ResolvedPageDefaultView<T> {
	const hasPersonalOverride = input.personalRow !== null;
	let personalView: T | null = null;
	let personalInvalid = false;

	if (hasPersonalOverride) {
		const parsedPersonal = definition.parseJson(input.personalRow!.user_value);
		if (parsedPersonal.ok) {
			personalView = parsedPersonal.value;
		} else {
			personalInvalid = true;
		}
	}

	let systemView: T | null = null;
	let systemInvalid = false;

	if (input.systemRaw !== null && input.systemRaw.trim() !== '') {
		const parsedSystem = definition.parseJson(input.systemRaw);
		if (parsedSystem.ok) {
			systemView = parsedSystem.value;
		} else {
			systemInvalid = true;
		}
	}

	if (personalView !== null) {
		return {
			effectiveView: personalView,
			effectiveSource: 'personal',
			hasPersonalOverride,
			personalView,
			personalInvalid: false,
			systemView,
			systemInvalid
		};
	}

	if (systemView !== null) {
		return {
			effectiveView: systemView,
			effectiveSource: 'system',
			hasPersonalOverride,
			personalView: null,
			personalInvalid,
			systemView,
			systemInvalid: false
		};
	}

	return {
		effectiveView: definition.builtIn,
		effectiveSource: 'builtin',
		hasPersonalOverride,
		personalView: null,
		personalInvalid,
		systemView: null,
		systemInvalid
	};
}

function unavailablePageDefaultView<T>(
	definition: PageDefaultViewDefinition<T>,
	preferenceId: number | null = null
): LoadedPageDefaultView<T> {
	return {
		available: false,
		preferenceId,
		effectiveView: definition.builtIn,
		effectiveSource: 'builtin',
		hasPersonalOverride: false,
		personalView: null,
		personalInvalid: false,
		systemView: null,
		systemInvalid: false
	};
}

export async function loadPageDefaultViewPreference<T>(
	supabase: SupabaseClient<Database>,
	userId: string,
	definition: PageDefaultViewDefinition<T>
): Promise<LoadedPageDefaultView<T>> {
	const { data: systemPref, error: systemError } = await getNamedSystemPreference(
		supabase,
		definition.name
	);

	if (systemError) {
		console.error('[preferences] Failed to load page default view preference', {
			name: definition.name,
			code: systemError.code
		});
		return unavailablePageDefaultView(definition);
	}

	if (!systemPref) {
		console.error('[preferences] Page default view preference seed is missing', {
			name: definition.name,
			code: 'missing_seed'
		});
		return unavailablePageDefaultView(definition);
	}

	const { data: userPref, error: userError } = await getUserPreferenceById(
		supabase,
		systemPref.id,
		userId
	);

	if (userError) {
		console.error('[preferences] Failed to load user page default view override', {
			name: definition.name,
			code: userError.code
		});
		return unavailablePageDefaultView(definition, systemPref.id);
	}

	const resolved = resolvePageDefaultView(definition, {
		personalRow: userPref ? { user_value: userPref.user_value } : null,
		systemRaw: systemPref.value
	});

	return {
		available: true,
		preferenceId: systemPref.id,
		...resolved
	};
}

export function loadAuthorizationsDefaultViewPreference(
	supabase: SupabaseClient<Database>,
	userId: string
): Promise<LoadedAuthorizationsDefaultView> {
	return loadPageDefaultViewPreference(supabase, userId, AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION);
}

export function loadReportDefaultViewPreference(
	supabase: SupabaseClient<Database>,
	userId: string
): Promise<LoadedReportDefaultView> {
	return loadPageDefaultViewPreference(supabase, userId, REPORT_DEFAULT_VIEW_DEFINITION);
}

export async function savePageDefaultViewPreference<T>(
	supabase: SupabaseClient<Database>,
	auditContext: EventContext,
	userId: string,
	definition: PageDefaultViewDefinition<T>,
	candidate: unknown
): Promise<SavePageDefaultViewResult<T>> {
	if (!PAGE_DEFAULT_VIEW_REGISTRY.has(definition.name)) {
		console.error('[preferences] Attempted to save unregistered page default view preference', {
			name: definition.name,
			code: 'unregistered_preference'
		});
		return { ok: false, kind: 'unavailable', code: 'unregistered_preference' };
	}

	const validated = definition.validate(candidate);
	if (!validated.ok) {
		return { ok: false, kind: 'validation', error: validated.error };
	}

	const { data: systemPref, error: systemError } = await getNamedSystemPreference(
		supabase,
		definition.name
	);
	if (systemError) {
		console.error('[preferences] Failed to load page default view preference', {
			name: definition.name,
			code: systemError.code
		});
		return { ok: false, kind: 'unavailable', code: systemError.code ?? 'lookup_error' };
	}
	if (!systemPref) {
		console.error('[preferences] Page default view preference seed is missing', {
			name: definition.name,
			code: 'missing_seed'
		});
		return { ok: false, kind: 'unavailable', code: 'missing_seed' };
	}

	const { error: saveError } = await setUserPreference(
		supabase,
		systemPref.id,
		userId,
		definition.encode(validated.value)
	);
	if (saveError) {
		console.error('[preferences] Failed to save page default view', {
			name: definition.name,
			code: saveError.code
		});
		return { ok: false, kind: 'write', code: saveError.code ?? 'write_error' };
	}

	logAudit(auditContext, 'update', 'preference', String(systemPref.id), {
		name: definition.name,
		operation: 'save_default_view'
	});

	return {
		ok: true,
		preferenceId: systemPref.id,
		value: validated.value
	};
}

export async function removePageDefaultViewPreference<T>(
	supabase: SupabaseClient<Database>,
	auditContext: EventContext,
	userId: string,
	definition: PageDefaultViewDefinition<T>
): Promise<RemovePageDefaultViewResult> {
	if (!PAGE_DEFAULT_VIEW_REGISTRY.has(definition.name)) {
		console.error('[preferences] Attempted to remove unregistered page default view preference', {
			name: definition.name,
			code: 'unregistered_preference'
		});
		return { ok: false, kind: 'unavailable', code: 'unregistered_preference' };
	}

	const { data: systemPref, error: systemError } = await getNamedSystemPreference(
		supabase,
		definition.name
	);
	if (systemError) {
		console.error('[preferences] Failed to load page default view preference', {
			name: definition.name,
			code: systemError.code
		});
		return { ok: false, kind: 'unavailable', code: systemError.code ?? 'lookup_error' };
	}
	if (!systemPref) {
		console.error('[preferences] Page default view preference seed is missing', {
			name: definition.name,
			code: 'missing_seed'
		});
		return { ok: false, kind: 'unavailable', code: 'missing_seed' };
	}

	const { error: deleteError } = await deleteUserPreference(supabase, systemPref.id, userId);
	if (deleteError) {
		console.error('[preferences] Failed to remove page default view', {
			name: definition.name,
			code: deleteError.code
		});
		return { ok: false, kind: 'write', code: deleteError.code ?? 'delete_error' };
	}

	logAudit(auditContext, 'delete', 'preference', String(systemPref.id), {
		name: definition.name,
		operation: 'remove_default_view'
	});

	return { ok: true, preferenceId: systemPref.id };
}
