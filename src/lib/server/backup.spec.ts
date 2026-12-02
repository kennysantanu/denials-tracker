import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn() }));

import { createClient } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import { backupUiEnabled, hostedBackupDashboardUrl, listBackupRuns, triggerBackup } from './backup';

const TOKEN = 'backup-trigger-token-do-not-leak';
const SIDECAR = 'http://backup:8079';
const SERVICE_KEY = 'service-role-key-do-not-leak';

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

function clearEnv(): void {
	Reflect.deleteProperty(env, 'BACKUP_UI');
	Reflect.deleteProperty(env, 'BACKUP_TRIGGER_TOKEN');
	Reflect.deleteProperty(env, 'BACKUP_SIDECAR_URL');
	Reflect.deleteProperty(env, 'SUPABASE_SERVICE_ROLE_KEY');
	Reflect.deleteProperty(env, 'SUPABASE_INTERNAL_URL');
}

beforeEach(() => {
	vi.clearAllMocks();
	clearEnv();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('backupUiEnabled', () => {
	it('is true only when BACKUP_UI is exactly selfhosted', () => {
		env.BACKUP_UI = 'selfhosted';
		expect(backupUiEnabled()).toBe(true);

		for (const value of ['hosted', '', 'true', 'Selfhosted']) {
			env.BACKUP_UI = value;
			expect(backupUiEnabled()).toBe(false);
		}

		Reflect.deleteProperty(env, 'BACKUP_UI');
		expect(backupUiEnabled()).toBe(false);
	});
});

describe('hostedBackupDashboardUrl', () => {
	it('links a cloud project ref to its database backups page', () => {
		expect(hostedBackupDashboardUrl('https://abcdefghijklmnopqrst.supabase.co')).toBe(
			'https://supabase.com/dashboard/project/abcdefghijklmnopqrst/database/backups'
		);
		expect(hostedBackupDashboardUrl('https://abcdefghijklmnopqrst.supabase.co/rest/v1')).toBe(
			'https://supabase.com/dashboard/project/abcdefghijklmnopqrst/database/backups'
		);
	});

	it('links any other URL to the Supabase dashboard', () => {
		expect(hostedBackupDashboardUrl('http://127.0.0.1:58000')).toBe(
			'https://supabase.com/dashboard'
		);
		expect(hostedBackupDashboardUrl('https://example.com')).toBe('https://supabase.com/dashboard');
		expect(hostedBackupDashboardUrl('http://abcdefghijklmnopqrst.supabase.co')).toBe(
			'https://supabase.com/dashboard'
		);
		expect(hostedBackupDashboardUrl(undefined)).toBe('https://supabase.com/dashboard');
		expect(hostedBackupDashboardUrl('not a url')).toBe('https://supabase.com/dashboard');
	});
});

describe('triggerBackup', () => {
	it('maps a success response and keeps the token in the Authorization header only', async () => {
		env.BACKUP_TRIGGER_TOKEN = TOKEN;
		Reflect.deleteProperty(env, 'BACKUP_SIDECAR_URL');
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
			jsonResponse(200, {
				status: 'success',
				id: 4,
				bytes: 2048,
				archive_name: `backup-${TOKEN}.age`,
				note: TOKEN
			})
		);
		vi.stubGlobal('fetch', fetchMock);

		const outcome = await triggerBackup();

		expect(outcome).toEqual({ kind: 'success', id: 4, bytes: 2048 });
		expect(JSON.stringify(outcome)).not.toContain(TOKEN);
		expect(JSON.stringify(outcome)).not.toContain(SIDECAR);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const call = fetchMock.mock.calls[0];
		if (!call) throw new Error('fetch was not called');
		const [url, init] = call;
		expect(url).toBe(`${SIDECAR}/run`);
		expect(init.method).toBe('POST');
		expect(init.body).toBeUndefined();
		const headers = new Headers(init.headers);
		expect(headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
		expect(headers.get('Content-Length')).toBe('0');
		headers.delete('Authorization');
		expect(JSON.stringify(Object.fromEntries(headers.entries()))).not.toContain(TOKEN);
		expect(JSON.stringify(Object.fromEntries(headers.entries()))).not.toContain(SIDECAR);
		expect(url).not.toContain(TOKEN);
	});

	it('maps 401 to a refusal and does not echo the sidecar body', async () => {
		env.BACKUP_TRIGGER_TOKEN = TOKEN;
		env.BACKUP_SIDECAR_URL = SIDECAR;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse(401, { status: 'failure', error: `unauthorized ${TOKEN}` }))
		);

		const outcome = await triggerBackup();

		expect(outcome).toEqual({
			kind: 'failure',
			error: 'The backup service refused the trigger.'
		});
		expect(JSON.stringify(outcome)).not.toContain(TOKEN);
	});

	it('maps 409 to busy', async () => {
		env.BACKUP_TRIGGER_TOKEN = TOKEN;
		env.BACKUP_SIDECAR_URL = SIDECAR;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(TOKEN, { status: 409 }))
		);

		const outcome = await triggerBackup();

		expect(outcome).toEqual({ kind: 'busy' });
		expect(JSON.stringify(outcome)).not.toContain(TOKEN);
	});

	it('maps a 500 error string to failure without the token, sidecar URL, or control characters', async () => {
		env.BACKUP_TRIGGER_TOKEN = TOKEN;
		env.BACKUP_SIDECAR_URL = `${SIDECAR}/`;
		const raw = `disk\u0007full ${TOKEN} at ${SIDECAR}\n${'x'.repeat(400)}`;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => jsonResponse(500, { status: 'failure', error: raw, debug: TOKEN }))
		);

		const outcome = await triggerBackup();

		expect(outcome.kind).toBe('failure');
		if (outcome.kind !== 'failure') return;
		expect(outcome.error.startsWith('diskfull  at ')).toBe(true);
		expect(outcome.error).toHaveLength(300);
		expect(outcome.error).not.toContain(TOKEN);
		expect(outcome.error).not.toContain(SIDECAR);
		expect(outcome.error).not.toMatch(/\p{Cc}/u);
		expect(JSON.stringify(outcome)).not.toContain(TOKEN);
	});

	it('maps a thrown fetch to unreachable', async () => {
		env.BACKUP_TRIGGER_TOKEN = TOKEN;
		env.BACKUP_SIDECAR_URL = SIDECAR;
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				throw new Error(`connect failed ${SIDECAR} ${TOKEN}`);
			})
		);

		const outcome = await triggerBackup();

		expect(outcome).toEqual({ kind: 'unreachable' });
		expect(JSON.stringify(outcome)).not.toContain(TOKEN);
		expect(JSON.stringify(outcome)).not.toContain(SIDECAR);
	});

	it('does not call fetch when the trigger token is missing', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		await expect(triggerBackup()).resolves.toEqual({
			kind: 'failure',
			error: 'Backup trigger is not configured.'
		});
		env.BACKUP_TRIGGER_TOKEN = '';
		await expect(triggerBackup()).resolves.toEqual({
			kind: 'failure',
			error: 'Backup trigger is not configured.'
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('returns busy for an overlapping call and does not call fetch again', async () => {
		env.BACKUP_TRIGGER_TOKEN = TOKEN;
		env.BACKUP_SIDECAR_URL = SIDECAR;
		let release: (response: Response) => void = () => {};
		const fetchMock = vi.fn(
			(_url: string, _init: RequestInit) =>
				new Promise<Response>((resolve) => {
					release = resolve;
				})
		);
		vi.stubGlobal('fetch', fetchMock);

		const first = triggerBackup();
		try {
			const second = await triggerBackup();
			expect(second).toEqual({ kind: 'busy' });
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const overlap = fetchMock.mock.calls[0];
			if (!overlap) throw new Error('fetch was not called');
			expect(new Headers(overlap[1].headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);
		} finally {
			release(jsonResponse(200, { status: 'success', id: 3, bytes: 9 }));
			await expect(first).resolves.toEqual({ kind: 'success', id: 3, bytes: 9 });
		}
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe('listBackupRuns', () => {
	it('returns parsed runs from the service-role client and drops invalid rows', async () => {
		env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
		env.SUPABASE_INTERNAL_URL = 'http://supabase.internal';
		const limit = vi.fn(async () => ({
			data: [
				{
					id: 2,
					started_at: '2026-12-02T02:15:00.000Z',
					finished_at: '2026-12-02T02:16:00.000Z',
					status: 'success',
					bytes: 10,
					error: null,
					archive_name: `backup-${SERVICE_KEY}.age`
				},
				{
					id: 1,
					started_at: '2026-12-01T02:15:00.000Z',
					finished_at: null,
					status: 'nope',
					bytes: null,
					error: null
				}
			],
			error: null
		}));
		const order = vi.fn(() => ({ limit }));
		const select = vi.fn(() => ({ order }));
		const from = vi.fn(() => ({ select }));
		vi.mocked(createClient).mockReturnValue({ from } as never);

		const runs = await listBackupRuns();

		expect(runs).toEqual([
			{
				id: 2,
				startedAt: '2026-12-02T02:15:00.000Z',
				finishedAt: '2026-12-02T02:16:00.000Z',
				status: 'success',
				bytes: 10,
				error: null
			}
		]);
		expect(JSON.stringify(runs)).not.toContain(SERVICE_KEY);
		expect(createClient).toHaveBeenCalledWith('http://supabase.internal', SERVICE_KEY, {
			auth: { persistSession: false, autoRefreshToken: false }
		});
		expect(from).toHaveBeenCalledWith('backup_runs');
		expect(select).toHaveBeenCalledWith('id, started_at, finished_at, status, bytes, error');
		expect(order).toHaveBeenCalledWith('started_at', { ascending: false });
		expect(limit).toHaveBeenCalledWith(20);
	});

	it('throws without the service key when the query fails', async () => {
		env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
		env.SUPABASE_INTERNAL_URL = 'http://supabase.internal';
		const limit = vi.fn(async () => ({
			data: null,
			error: { message: `permission denied for ${SERVICE_KEY}` }
		}));
		vi.mocked(createClient).mockReturnValue({
			from: () => ({
				select: () => ({
					order: () => ({ limit })
				})
			})
		} as never);
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

		await expect(listBackupRuns()).rejects.toThrow('Failed to load backups');
		expect(JSON.stringify(consoleError.mock.calls)).not.toContain(SERVICE_KEY);
	});
});
