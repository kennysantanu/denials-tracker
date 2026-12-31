import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME } from '$lib/authorization/defaultView';
import {
	BUILT_IN_REPORT_DEFAULT_VIEW,
	REPORT_DEFAULT_VIEW_PREFERENCE_NAME
} from '$lib/report/defaultView';

const {
	mockRequirePermission,
	mockGetSystemPreference,
	mockSetSystemPreference,
	mockCreateClient,
	mockLogAudit
} = vi.hoisted(() => ({
	mockRequirePermission: vi.fn(),
	mockGetSystemPreference: vi.fn(),
	mockSetSystemPreference: vi.fn(),
	mockCreateClient: vi.fn(),
	mockLogAudit: vi.fn()
}));

vi.mock('$env/dynamic/private', () => ({
	env: {
		SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key'
	}
}));
vi.mock('@supabase/supabase-js', () => ({
	createClient: (...args: unknown[]) => mockCreateClient(...args)
}));
vi.mock('$lib/server/supabaseUrl', () => ({
	getServerSupabaseUrl: () => 'http://localhost:54321'
}));
vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args)
}));
vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));
vi.mock('$lib/server/db/preferences', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/db/preferences')>(
		'$lib/server/db/preferences'
	);
	return {
		...actual,
		getSystemPreference: (...args: unknown[]) => mockGetSystemPreference(...args),
		setSystemPreference: (...args: unknown[]) => mockSetSystemPreference(...args)
	};
});

import { actions, load } from './+page.server';

const ADMIN_CLIENT = { marker: 'service-role-client' };

function makeEvent(fields: Record<string, string>) {
	const body = new URLSearchParams(fields);
	return {
		request: new Request('http://localhost/setting/admin/preferences', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body
		}),
		locals: {
			supabase: { marker: 'user-client' },
			getUser: vi.fn().mockResolvedValue({ id: 'admin-1' }),
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '127.0.0.1'
		},
		url: new URL('http://localhost/setting/admin/preferences')
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	mockRequirePermission.mockResolvedValue(undefined);
	mockCreateClient.mockReturnValue(ADMIN_CLIENT);
	mockGetSystemPreference.mockResolvedValue({
		data: {
			id: 12,
			name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			data_type: 'json',
			value: null
		},
		error: null
	});
	mockSetSystemPreference.mockResolvedValue({ data: { id: 12 }, error: null });
});

describe('/setting/admin/preferences setPreference for authorizations_default_view', () => {
	it('enforces system_preferences.update permission before reading or writing', async () => {
		mockRequirePermission.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});

		await expect(
			actions.setPreference(
				makeEvent({ name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME, value: '' })
			)
		).rejects.toMatchObject({ status: 403 });
		expect(mockSetSystemPreference).not.toHaveBeenCalled();
	});

	it('validates nonblank JSON, normalizes overdue closure to open, writes via service role, and omits payload from audit', async () => {
		const validJson = JSON.stringify({
			version: 1,
			facilityId: 2,
			insuranceId: null,
			closed: 'closed',
			status: null,
			progress: null,
			renewalWindow: { kind: 'overdue' },
			sort: { key: 'qty', dir: 'desc' },
			pageSize: 50
		});

		const result = await actions.setPreference(
			makeEvent({
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				value: validJson
			})
		);

		expect(result).toEqual({ success: true });
		expect(mockSetSystemPreference).toHaveBeenCalledTimes(1);
		const [client, name, storedValue, dataType] = mockSetSystemPreference.mock.calls[0];
		expect(client).toBe(ADMIN_CLIENT);
		expect(name).toBe(AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME);
		expect(dataType).toBe('json');
		expect(JSON.parse(storedValue)).toEqual({
			version: 1,
			facilityId: 2,
			insuranceId: null,
			closed: 'open',
			status: null,
			progress: null,
			renewalWindow: { kind: 'overdue' },
			sort: { key: 'qty', dir: 'desc' },
			pageSize: 50
		});

		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'admin-1' }),
			'update',
			'preference',
			AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				dataType: 'json',
				cleared: false
			}
		);
		expect(mockLogAudit.mock.calls[0][4]).not.toHaveProperty('value');
	});

	it('maps blank or whitespace values to SQL NULL and audits cleared without payload', async () => {
		const result = await actions.setPreference(
			makeEvent({
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				value: '   '
			})
		);

		expect(result).toEqual({ success: true });
		expect(mockSetSystemPreference).toHaveBeenCalledWith(
			ADMIN_CLIENT,
			AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			null,
			'json'
		);
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'admin-1' }),
			'update',
			'preference',
			AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			{
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				dataType: 'json',
				cleared: true
			}
		);
	});

	it('rejects invalid JSON, unsupported versions, and unknown keys with 400', async () => {
		for (const badValue of [
			'{not-json',
			JSON.stringify({ version: 2 }),
			JSON.stringify({
				version: 1,
				facilityId: null,
				insuranceId: null,
				closed: 'all',
				status: null,
				progress: null,
				renewalWindow: { kind: 'none' },
				sort: null,
				pageSize: 25,
				search: 'Doe'
			}),
			JSON.stringify({
				version: 1,
				facilityId: null,
				insuranceId: null,
				closed: 'all',
				status: null,
				progress: null,
				renewalWindow: { kind: 'custom', from: '2026-12-31', through: '2026-12-01' },
				sort: null,
				pageSize: 25
			})
		]) {
			const res = (await actions.setPreference(
				makeEvent({
					name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
					value: badValue
				})
			)) as any;
			expect(res.status).toBe(400);
		}
		expect(mockSetSystemPreference).not.toHaveBeenCalled();
		expect(mockLogAudit).not.toHaveBeenCalled();
	});
});

describe('/setting/admin/preferences setPreference for report_default_view', () => {
	beforeEach(() => {
		mockGetSystemPreference.mockResolvedValue({
			data: {
				id: 19,
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				data_type: 'json',
				value: null
			},
			error: null
		});
		mockSetSystemPreference.mockResolvedValue({ data: { id: 19 }, error: null });
	});

	it('validates and canonicalizes Report JSON, writes via service role, and audits without payload', async () => {
		const validJson = JSON.stringify({
			...BUILT_IN_REPORT_DEFAULT_VIEW,
			dateMode: 'service',
			includeClosed: true,
			status: 'closed',
			insuranceIds: [8, 2, 8],
			columns: {
				preset: null,
				visible: ['status', 'patient']
			}
		});

		const result = await actions.setPreference(
			makeEvent({
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				value: validJson
			})
		);

		expect(result).toEqual({ success: true });
		expect(mockSetSystemPreference).toHaveBeenCalledTimes(1);
		const [client, name, storedValue, dataType] = mockSetSystemPreference.mock.calls[0];
		expect(client).toBe(ADMIN_CLIENT);
		expect(name).toBe(REPORT_DEFAULT_VIEW_PREFERENCE_NAME);
		expect(dataType).toBe('json');
		expect(JSON.parse(storedValue)).toMatchObject({
			dateMode: 'service',
			includeClosed: true,
			status: 'closed',
			insuranceIds: [2, 8],
			columns: { preset: null, visible: ['patient', 'status'] }
		});
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'admin-1' }),
			'update',
			'preference',
			REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
			{
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				dataType: 'json',
				cleared: false
			}
		);
		expect(mockLogAudit.mock.calls[0][4]).not.toHaveProperty('value');
	});

	it('maps blank Report JSON to SQL NULL and audits cleared without payload', async () => {
		const result = await actions.setPreference(
			makeEvent({
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				value: '   '
			})
		);

		expect(result).toEqual({ success: true });
		expect(mockSetSystemPreference).toHaveBeenCalledWith(
			ADMIN_CLIENT,
			REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
			null,
			'json'
		);
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'admin-1' }),
			'update',
			'preference',
			REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
			{
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				dataType: 'json',
				cleared: true
			}
		);
	});

	it('rejects invalid Report JSON including status "closed" with includeClosed false without writing', async () => {
		for (const badValue of [
			'{not-json',
			JSON.stringify({ ...BUILT_IN_REPORT_DEFAULT_VIEW, includeClosed: false, status: 'closed' }),
			JSON.stringify({ ...BUILT_IN_REPORT_DEFAULT_VIEW, pf: 'Jane' }),
			JSON.stringify({
				...BUILT_IN_REPORT_DEFAULT_VIEW,
				columns: { preset: 'all', visible: ['patient', 'status'] }
			})
		]) {
			const res = (await actions.setPreference(
				makeEvent({
					name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
					value: badValue
				})
			)) as any;
			expect(res.status).toBe(400);
		}
		expect(mockSetSystemPreference).not.toHaveBeenCalled();
		expect(mockLogAudit).not.toHaveBeenCalled();
	});

	it('returns 404 when the seeded report_default_view row does not exist', async () => {
		mockGetSystemPreference.mockResolvedValueOnce({ data: null, error: null });
		const res = (await actions.setPreference(
			makeEvent({
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				value: JSON.stringify(BUILT_IN_REPORT_DEFAULT_VIEW)
			})
		)) as any;
		expect(res.status).toBe(404);
		expect(mockSetSystemPreference).not.toHaveBeenCalled();
	});

	it('removes legacy wiki actions and keeps wiki_enabled hidden from generic preference writes', async () => {
		expect('saveWikiConfig' in actions).toBe(false);
		expect('testWiki' in actions).toBe(false);

		const res = (await actions.setPreference(
			makeEvent({ name: 'wiki_enabled', value: 'true' })
		)) as any;
		expect(res.status).toBe(400);
		expect(mockSetSystemPreference).not.toHaveBeenCalled();
		expect(typeof load).toBe('function');
	});
});
