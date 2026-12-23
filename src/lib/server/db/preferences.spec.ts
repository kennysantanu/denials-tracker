import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	encodeAuthorizationsDefaultView,
	type AuthorizationsDefaultView
} from '$lib/authorization/defaultView';
import {
	BUILT_IN_REPORT_DEFAULT_VIEW,
	REPORT_DEFAULT_VIEW_PREFERENCE_NAME
} from '$lib/report/defaultView';
import type { EventContext } from '$lib/server/auditContext';

const { mockLogAudit } = vi.hoisted(() => ({
	mockLogAudit: vi.fn()
}));

vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));

import {
	AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
	getPageDefaultViewRegistryEntry,
	loadAuthorizationsDefaultViewPreference,
	loadPageDefaultViewPreference,
	PAGE_DEFAULT_VIEW_REGISTRY,
	removePageDefaultViewPreference,
	savePageDefaultViewPreference,
	STRUCTURED_USER_PREFERENCE_NAMES,
	type PageDefaultViewDefinition
} from './preferences';

const AUDIT_CONTEXT: EventContext = {
	actorRef: 'user-1',
	requestId: '11111111-2222-4333-8444-555555555555',
	ipAddress: '127.0.0.1'
};

const PERSONAL_VIEW: AuthorizationsDefaultView = {
	version: 1,
	facilityId: 4,
	insuranceId: 9,
	closed: 'open',
	status: 'active',
	progress: 'requested',
	renewalWindow: { kind: 'this_month' },
	sort: { key: 'qty', dir: 'desc' },
	pageSize: 50
};

const SYSTEM_VIEW: AuthorizationsDefaultView = {
	...BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	closed: 'open',
	pageSize: 100
};

interface MockSupabaseOptions {
	systemResult?: {
		data: { id: number; name: string; data_type: string; value: string | null } | null;
		error: { code?: string; message?: string } | null;
	};
	userResult?: {
		data: { preference_id: number; user_id: string; user_value: string | null } | null;
		error: { code?: string; message?: string } | null;
	};
	upsertResult?: { data: unknown; error: { code?: string; message?: string } | null };
	deleteResult?: { error: { code?: string; message?: string } | null };
}

function makeSupabaseMock(options: MockSupabaseOptions = {}) {
	const systemMaybeSingle = vi.fn().mockResolvedValue(
		options.systemResult ?? {
			data: {
				id: 12,
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				data_type: 'json',
				value: null
			},
			error: null
		}
	);
	const systemEq = vi.fn().mockReturnValue({ maybeSingle: systemMaybeSingle });
	const systemSelect = vi.fn().mockReturnValue({ eq: systemEq });

	const userMaybeSingle = vi
		.fn()
		.mockResolvedValue(options.userResult ?? { data: null, error: null });
	const userSelectEq2 = vi.fn().mockReturnValue({ maybeSingle: userMaybeSingle });
	const userSelectEq1 = vi.fn().mockReturnValue({ eq: userSelectEq2 });
	const userSelect = vi.fn().mockReturnValue({ eq: userSelectEq1 });

	const upsertSingle = vi
		.fn()
		.mockResolvedValue(options.upsertResult ?? { data: { preference_id: 12 }, error: null });
	const upsertSelect = vi.fn().mockReturnValue({ single: upsertSingle });
	const upsert = vi.fn().mockReturnValue({ select: upsertSelect });

	const deleteEq2 = vi.fn().mockResolvedValue(options.deleteResult ?? { error: null });
	const deleteEq1 = vi.fn().mockReturnValue({ eq: deleteEq2 });
	const del = vi.fn().mockReturnValue({ eq: deleteEq1 });

	const from = vi.fn((table: string) => {
		if (table === 'preferences') {
			return { select: systemSelect };
		}
		if (table === 'preference_users') {
			return {
				select: userSelect,
				upsert,
				delete: del
			};
		}
		throw new Error(`Unexpected table: ${table}`);
	});

	return {
		supabase: { from } as any,
		spies: {
			from,
			systemEq,
			systemMaybeSingle,
			userSelectEq1,
			userSelectEq2,
			userMaybeSingle,
			upsert,
			del,
			deleteEq1,
			deleteEq2
		}
	};
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	vi.clearAllMocks();
	consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	consoleErrorSpy.mockRestore();
});

describe('page default view registry', () => {
	it('derives STRUCTURED_USER_PREFERENCE_NAMES from the registry and validates canonical JSON', () => {
		expect(Array.from(STRUCTURED_USER_PREFERENCE_NAMES)).toEqual(
			Array.from(PAGE_DEFAULT_VIEW_REGISTRY.keys())
		);
		expect(STRUCTURED_USER_PREFERENCE_NAMES.has(AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME)).toBe(
			true
		);
		expect(STRUCTURED_USER_PREFERENCE_NAMES.has(REPORT_DEFAULT_VIEW_PREFERENCE_NAME)).toBe(true);

		const entry = getPageDefaultViewRegistryEntry(AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME);
		expect(entry).not.toBeNull();
		expect(entry!.dataType).toBe('json');
		const encoded = entry!.validateAndEncodeJson(
			JSON.stringify({
				...PERSONAL_VIEW,
				closed: 'closed',
				renewalWindow: { kind: 'overdue' }
			})
		);
		expect(encoded.ok).toBe(true);
		if (encoded.ok) {
			expect(JSON.parse(encoded.encoded).closed).toBe('open');
		}

		const reportEntry = getPageDefaultViewRegistryEntry(REPORT_DEFAULT_VIEW_PREFERENCE_NAME);
		expect(reportEntry).not.toBeNull();
		expect(reportEntry!.dataType).toBe('json');
		const reportEncoded = reportEntry!.validateAndEncodeJson(
			JSON.stringify({
				...BUILT_IN_REPORT_DEFAULT_VIEW,
				insuranceIds: [9, 2, 9]
			})
		);
		expect(reportEncoded.ok).toBe(true);
		if (reportEncoded.ok) {
			expect(JSON.parse(reportEncoded.encoded).insuranceIds).toEqual([2, 9]);
		}
		expect(
			reportEntry!.validateAndEncodeJson(
				JSON.stringify({
					...BUILT_IN_REPORT_DEFAULT_VIEW,
					includeClosed: false,
					status: 'closed'
				})
			).ok
		).toBe(false);

		expect(getPageDefaultViewRegistryEntry('unknown_preference')).toBeNull();
		expect(getPageDefaultViewRegistryEntry('constructor')).toBeNull();
		expect(getPageDefaultViewRegistryEntry('toString')).toBeNull();
	});
});

describe('loadPageDefaultViewPreference', () => {
	it('resolves personal -> system -> built-in using maybeSingle queries', async () => {
		const { supabase, spies } = makeSupabaseMock({
			systemResult: {
				data: {
					id: 12,
					name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
					data_type: 'json',
					value: encodeAuthorizationsDefaultView(SYSTEM_VIEW)
				},
				error: null
			},
			userResult: {
				data: {
					preference_id: 12,
					user_id: 'user-1',
					user_value: encodeAuthorizationsDefaultView(PERSONAL_VIEW)
				},
				error: null
			}
		});

		const loaded = await loadAuthorizationsDefaultViewPreference(supabase, 'user-1');

		expect(spies.systemEq).toHaveBeenCalledWith(
			'name',
			AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME
		);
		expect(spies.systemMaybeSingle).toHaveBeenCalledTimes(1);
		expect(spies.userSelectEq1).toHaveBeenCalledWith('preference_id', 12);
		expect(spies.userSelectEq2).toHaveBeenCalledWith('user_id', 'user-1');
		expect(spies.userMaybeSingle).toHaveBeenCalledTimes(1);
		expect(loaded).toEqual({
			available: true,
			preferenceId: 12,
			effectiveView: PERSONAL_VIEW,
			effectiveSource: 'personal',
			hasPersonalOverride: true,
			personalView: PERSONAL_VIEW,
			personalInvalid: false,
			systemView: SYSTEM_VIEW,
			systemInvalid: false
		});
	});

	it('skips malformed personal payload in full and falls back to valid system value', async () => {
		const { supabase } = makeSupabaseMock({
			systemResult: {
				data: {
					id: 12,
					name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
					data_type: 'json',
					value: encodeAuthorizationsDefaultView(SYSTEM_VIEW)
				},
				error: null
			},
			userResult: {
				data: {
					preference_id: 12,
					user_id: 'user-1',
					user_value: '{"version":99}'
				},
				error: null
			}
		});

		const loaded = await loadPageDefaultViewPreference(
			supabase,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);

		expect(loaded).toEqual({
			available: true,
			preferenceId: 12,
			effectiveView: SYSTEM_VIEW,
			effectiveSource: 'system',
			hasPersonalOverride: true,
			personalView: null,
			personalInvalid: true,
			systemView: SYSTEM_VIEW,
			systemInvalid: false
		});
	});

	it('preserves the legacy personal reason and valid system metadata when loading Authorizations', async () => {
		const { supabase } = makeSupabaseMock({
			systemResult: {
				data: {
					id: 12,
					name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
					data_type: 'json',
					value: encodeAuthorizationsDefaultView(SYSTEM_VIEW)
				},
				error: null
			},
			userResult: {
				data: {
					preference_id: 12,
					user_id: 'user-1',
					user_value: JSON.stringify({ ...PERSONAL_VIEW, status: 'renewal_due' })
				},
				error: null
			}
		});

		expect(await loadAuthorizationsDefaultViewPreference(supabase, 'user-1')).toMatchObject({
			effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			effectiveSource: 'builtin',
			hasPersonalOverride: true,
			personalView: null,
			personalInvalid: true,
			personalInvalidReason: 'legacy_status',
			systemView: SYSTEM_VIEW
		});
	});

	it('falls back to built-in and marks unavailable on missing seed or read error without logging payload', async () => {
		const missingSeed = makeSupabaseMock({
			systemResult: { data: null, error: null }
		});
		const missingLoaded = await loadPageDefaultViewPreference(
			missingSeed.supabase,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);
		expect(missingLoaded).toEqual({
			available: false,
			preferenceId: null,
			effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			effectiveSource: 'builtin',
			hasPersonalOverride: false,
			personalView: null,
			personalInvalid: false,
			systemView: null,
			systemInvalid: false
		});
		expect(consoleErrorSpy).toHaveBeenCalledWith(
			'[preferences] Page default view preference seed is missing',
			{ name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME, code: 'missing_seed' }
		);

		consoleErrorSpy.mockClear();
		const sysError = makeSupabaseMock({
			systemResult: { data: null, error: { code: '42501', message: 'rls failure' } }
		});
		const sysLoaded = await loadPageDefaultViewPreference(
			sysError.supabase,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);
		expect(sysLoaded.available).toBe(false);
		expect(sysLoaded.preferenceId).toBeNull();
		expect(sysLoaded.effectiveSource).toBe('builtin');
		expect(consoleErrorSpy).toHaveBeenCalledWith(
			'[preferences] Failed to load page default view preference',
			{ name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME, code: '42501' }
		);

		consoleErrorSpy.mockClear();
		const userError = makeSupabaseMock({
			userResult: { data: null, error: { code: 'XX000', message: 'secret payload' } }
		});
		const userLoaded = await loadPageDefaultViewPreference(
			userError.supabase,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);
		expect(userLoaded.available).toBe(false);
		expect(userLoaded.preferenceId).toBe(12);
		expect(userLoaded.effectiveSource).toBe('builtin');
		expect(consoleErrorSpy).toHaveBeenCalledWith(
			'[preferences] Failed to load user page default view override',
			{ name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME, code: 'XX000' }
		);
	});
});

describe('savePageDefaultViewPreference', () => {
	it('validates, normalizes, upserts scoped to preference_id and user_id, and audits without payload', async () => {
		const { supabase, spies } = makeSupabaseMock();

		const result = await savePageDefaultViewPreference(
			supabase,
			AUDIT_CONTEXT,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
			{
				...PERSONAL_VIEW,
				closed: 'closed',
				renewalWindow: { kind: 'overdue' }
			}
		);

		expect(result).toEqual({
			ok: true,
			preferenceId: 12,
			value: {
				...PERSONAL_VIEW,
				closed: 'open',
				renewalWindow: { kind: 'overdue' }
			}
		});
		expect(spies.upsert).toHaveBeenCalledWith(
			{
				preference_id: 12,
				user_id: 'user-1',
				user_value: encodeAuthorizationsDefaultView({
					...PERSONAL_VIEW,
					closed: 'open',
					renewalWindow: { kind: 'overdue' }
				})
			},
			{ onConflict: 'preference_id,user_id' }
		);
		expect(mockLogAudit).toHaveBeenCalledWith(AUDIT_CONTEXT, 'update', 'preference', '12', {
			name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			operation: 'save_default_view'
		});
	});

	it('distinguishes validation, unavailable, unregistered, and write failures without auditing or logging payloads', async () => {
		const invalidMock = makeSupabaseMock();
		const invalidResult = await savePageDefaultViewPreference(
			invalidMock.supabase,
			AUDIT_CONTEXT,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
			{ ...PERSONAL_VIEW, pageSize: 500 }
		);
		expect(invalidResult).toMatchObject({ ok: false, kind: 'validation' });
		expect(invalidMock.spies.from).not.toHaveBeenCalled();
		expect(mockLogAudit).not.toHaveBeenCalled();

		const unregisteredDef: PageDefaultViewDefinition<AuthorizationsDefaultView> = {
			...AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
			name: 'unregistered_default_view'
		};
		const unregisteredMock = makeSupabaseMock();
		const unregisteredResult = await savePageDefaultViewPreference(
			unregisteredMock.supabase,
			AUDIT_CONTEXT,
			'user-1',
			unregisteredDef,
			PERSONAL_VIEW
		);
		expect(unregisteredResult).toEqual({
			ok: false,
			kind: 'unavailable',
			code: 'unregistered_preference'
		});
		expect(unregisteredMock.spies.from).not.toHaveBeenCalled();
		expect(mockLogAudit).not.toHaveBeenCalled();

		const missingMock = makeSupabaseMock({ systemResult: { data: null, error: null } });
		const missingResult = await savePageDefaultViewPreference(
			missingMock.supabase,
			AUDIT_CONTEXT,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
			PERSONAL_VIEW
		);
		expect(missingResult).toEqual({ ok: false, kind: 'unavailable', code: 'missing_seed' });
		expect(missingMock.spies.upsert).not.toHaveBeenCalled();
		expect(mockLogAudit).not.toHaveBeenCalled();

		consoleErrorSpy.mockClear();
		const writeFailMock = makeSupabaseMock({
			upsertResult: { data: null, error: { code: '23505', message: 'write failed' } }
		});
		const writeFailResult = await savePageDefaultViewPreference(
			writeFailMock.supabase,
			AUDIT_CONTEXT,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
			PERSONAL_VIEW
		);
		expect(writeFailResult).toEqual({ ok: false, kind: 'write', code: '23505' });
		expect(consoleErrorSpy).toHaveBeenCalledWith('[preferences] Failed to save page default view', {
			name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			code: '23505'
		});
		expect(mockLogAudit).not.toHaveBeenCalled();
	});
});

describe('removePageDefaultViewPreference', () => {
	it('deletes scoped to preference_id and user_id, is safe to repeat, and audits without payload', async () => {
		const { supabase, spies } = makeSupabaseMock();

		const first = await removePageDefaultViewPreference(
			supabase,
			AUDIT_CONTEXT,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);
		const second = await removePageDefaultViewPreference(
			supabase,
			AUDIT_CONTEXT,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);

		expect(first).toEqual({ ok: true, preferenceId: 12 });
		expect(second).toEqual({ ok: true, preferenceId: 12 });
		expect(spies.del).toHaveBeenCalledTimes(2);
		expect(spies.deleteEq1).toHaveBeenCalledWith('preference_id', 12);
		expect(spies.deleteEq2).toHaveBeenCalledWith('user_id', 'user-1');
		expect(mockLogAudit).toHaveBeenCalledTimes(2);
		expect(mockLogAudit).toHaveBeenCalledWith(AUDIT_CONTEXT, 'delete', 'preference', '12', {
			name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			operation: 'remove_default_view'
		});
	});

	it('distinguishes unavailable, unregistered, and delete failures without auditing', async () => {
		const unregisteredDef: PageDefaultViewDefinition<AuthorizationsDefaultView> = {
			...AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION,
			name: 'unregistered_default_view'
		};
		const unregisteredMock = makeSupabaseMock();
		const unregisteredResult = await removePageDefaultViewPreference(
			unregisteredMock.supabase,
			AUDIT_CONTEXT,
			'user-1',
			unregisteredDef
		);
		expect(unregisteredResult).toEqual({
			ok: false,
			kind: 'unavailable',
			code: 'unregistered_preference'
		});
		expect(unregisteredMock.spies.from).not.toHaveBeenCalled();

		const missingMock = makeSupabaseMock({ systemResult: { data: null, error: null } });
		const missingResult = await removePageDefaultViewPreference(
			missingMock.supabase,
			AUDIT_CONTEXT,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);
		expect(missingResult).toEqual({ ok: false, kind: 'unavailable', code: 'missing_seed' });
		expect(missingMock.spies.del).not.toHaveBeenCalled();

		consoleErrorSpy.mockClear();
		const deleteFailMock = makeSupabaseMock({
			deleteResult: { error: { code: '42501', message: 'permission denied' } }
		});
		const deleteFailResult = await removePageDefaultViewPreference(
			deleteFailMock.supabase,
			AUDIT_CONTEXT,
			'user-1',
			AUTHORIZATIONS_DEFAULT_VIEW_DEFINITION
		);
		expect(deleteFailResult).toEqual({ ok: false, kind: 'write', code: '42501' });
		expect(consoleErrorSpy).toHaveBeenCalledWith(
			'[preferences] Failed to remove page default view',
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				code: '42501'
			}
		);
		expect(mockLogAudit).not.toHaveBeenCalled();
	});
});
