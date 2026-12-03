import { beforeEach, describe, expect, it, vi } from 'vitest';
import { error } from '@sveltejs/kit';

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('$env/dynamic/public', () => ({
	env: { PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co' }
}));
vi.mock('$lib/server/authz', () => ({ requirePermission: vi.fn() }));
vi.mock('$lib/server/audit', () => ({ logAudit: vi.fn() }));
vi.mock('$lib/server/backup', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/backup')>('$lib/server/backup');
	return {
		...actual,
		listBackupRuns: vi.fn(),
		triggerBackup: vi.fn()
	};
});

import { env } from '$env/dynamic/private';
import { requirePermission } from '$lib/server/authz';
import { logAudit } from '$lib/server/audit';
import { listBackupRuns, triggerBackup, type BackupRun } from '$lib/server/backup';
import { load } from './(app)/setting/admin/backups/+page.server';
import { POST } from './api/v1/backups/run/+server';

const TOKEN = 'backup-trigger-token-do-not-leak';
const SIDECAR = 'http://backup:8079';
const DASHBOARD = 'https://supabase.com/dashboard/project/abcdefghijklmnopqrst/database/backups';

const successRun: BackupRun = {
	id: 2,
	startedAt: '2026-12-02T02:15:00.000Z',
	finishedAt: '2026-12-02T02:16:00.000Z',
	status: 'success',
	bytes: 1536,
	error: null
};
const failureRun: BackupRun = {
	id: 1,
	startedAt: '2026-11-30T18:00:00.000Z',
	finishedAt: '2026-11-30T18:04:00.000Z',
	status: 'failure',
	bytes: null,
	error: 'disk full'
};

function makeEvent(user: { id: string } | null = { id: 'user-1' }) {
	const request = new Request('http://127.0.0.1/api/v1/backups/run', { method: 'POST' });
	return {
		locals: {
			supabase: { from: vi.fn() },
			getUser: async () => user,
			requestId: 'req-1',
			session: null
		},
		request,
		url: new URL(request.url),
		params: {},
		route: { id: '/api/v1/backups/run' },
		cookies: {},
		fetch: vi.fn(),
		setHeaders: vi.fn(),
		platform: undefined,
		isDataRequest: false,
		isSubRequest: false,
		getClientAddress: () => '127.0.0.1'
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	env.BACKUP_UI = '';
	env.BACKUP_TRIGGER_TOKEN = TOKEN;
	env.BACKUP_SIDECAR_URL = SIDECAR;
	vi.mocked(requirePermission).mockResolvedValue({
		allowed: true,
		permissionKey: 'backup.read',
		permissionSource: 'new',
		roleIds: [1]
	});
});

describe('backups page load', () => {
	it('returns the dashboard link and does not list runs when the screen is off', async () => {
		const result = await load(makeEvent() as never);

		expect(result).toEqual({ enabled: false, dashboardUrl: DASHBOARD });
		expect(listBackupRuns).not.toHaveBeenCalled();
		expect(requirePermission).not.toHaveBeenCalled();
	});

	it('is forbidden and does not list runs when backup.read is denied', async () => {
		env.BACKUP_UI = 'selfhosted';
		vi.mocked(requirePermission).mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});

		await expect(load(makeEvent() as never)).rejects.toMatchObject({ status: 403 });
		expect(requirePermission).toHaveBeenCalledWith(expect.anything(), 'backup.read', {
			resourceType: 'backup'
		});
		expect(listBackupRuns).not.toHaveBeenCalled();
	});

	it('returns the latest run and the history when the screen is on', async () => {
		env.BACKUP_UI = 'selfhosted';
		vi.mocked(listBackupRuns).mockResolvedValue([successRun, failureRun]);

		await expect(load(makeEvent() as never)).resolves.toEqual({
			enabled: true,
			latest: successRun,
			history: [successRun, failureRun]
		});
	});

	it('returns 500 when backup history cannot be loaded', async () => {
		env.BACKUP_UI = 'selfhosted';
		vi.mocked(listBackupRuns).mockRejectedValue(new Error(`db down ${TOKEN}`));

		await expect(load(makeEvent() as never)).rejects.toMatchObject({
			status: 500,
			body: { message: 'Failed to load backups' }
		});
	});
});

describe('POST /api/v1/backups/run', () => {
	it('is unauthorized when there is no user', async () => {
		await expect(POST(makeEvent(null) as never)).rejects.toMatchObject({ status: 401 });
		expect(requirePermission).not.toHaveBeenCalled();
		expect(triggerBackup).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
	});

	it('is forbidden and does not trigger when backup.read is denied', async () => {
		vi.mocked(requirePermission).mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});

		await expect(POST(makeEvent() as never)).rejects.toMatchObject({ status: 403 });
		expect(triggerBackup).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
	});

	it('is not found and does not trigger when the screen is off', async () => {
		await expect(POST(makeEvent() as never)).rejects.toMatchObject({ status: 404 });
		expect(requirePermission).toHaveBeenCalledWith(expect.anything(), 'backup.read', {
			resourceType: 'backup'
		});
		expect(triggerBackup).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
	});

	it.each([
		{
			name: 'success',
			outcome: { kind: 'success', id: 9, bytes: 128 },
			status: 200,
			body: { outcome: 'success', id: 9, bytes: 128 },
			resourceId: '9',
			details: { outcome: 'success', bytes: 128 }
		},
		{
			name: 'busy',
			outcome: { kind: 'busy' },
			status: 409,
			body: { outcome: 'busy' },
			resourceId: null,
			details: { outcome: 'busy' }
		},
		{
			name: 'failure',
			outcome: { kind: 'failure', error: 'disk full' },
			status: 502,
			body: { outcome: 'failure', error: 'disk full' },
			resourceId: null,
			details: { outcome: 'failure', error: 'disk full' }
		},
		{
			name: 'unreachable',
			outcome: { kind: 'unreachable' },
			status: 503,
			body: { outcome: 'unreachable' },
			resourceId: null,
			details: { outcome: 'unreachable' }
		}
	] as const)('returns $status for $name and audits the trigger', async (spec) => {
		env.BACKUP_UI = 'selfhosted';
		vi.mocked(triggerBackup).mockResolvedValue(spec.outcome);
		const event = makeEvent();

		const response = await POST(event as never);

		expect(response.status).toBe(spec.status);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual(spec.body);
		expect(logAudit).toHaveBeenCalledWith(
			{ actorRef: 'user-1', requestId: 'req-1', ipAddress: null },
			'trigger',
			'backup',
			spec.resourceId,
			spec.details
		);
		const recorded = JSON.stringify(vi.mocked(logAudit).mock.calls);
		expect(recorded).not.toContain(TOKEN);
		expect(recorded).not.toContain(SIDECAR);
		expect(JSON.stringify(spec.body)).not.toContain(TOKEN);
	});
});
