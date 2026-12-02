import { createClient } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import { getServerSupabaseUrl } from '$lib/server/supabaseUrl';
import type { Database } from '$lib/supabase';
import { z } from 'zod';

export type BackupRunStatus = 'running' | 'success' | 'failure';

export type BackupRun = {
	id: number;
	startedAt: string;
	finishedAt: string | null;
	status: BackupRunStatus;
	bytes: number | null;
	error: string | null;
};

export type TriggerOutcome =
	| { kind: 'success'; id: number; bytes: number }
	| { kind: 'busy' }
	| { kind: 'failure'; error: string }
	| { kind: 'unreachable' };

const NOT_CONFIGURED = 'Backup trigger is not configured.';
const DEFAULT_SIDECAR_URL = 'http://backup:8079';
const TRIGGER_TIMEOUT_MS = 600_000;
const ERROR_LIMIT = 300;
const CLOUD_HOST = /^([a-z0-9]+)\.supabase\.co$/i;
const DASHBOARD = 'https://supabase.com/dashboard';

const backupRunRowSchema = z.object({
	id: z.number().int(),
	started_at: z.string().min(1),
	finished_at: z.string().min(1).nullable(),
	status: z.enum(['running', 'success', 'failure']),
	bytes: z.number().nullable(),
	error: z.string().nullable()
});

const successBodySchema = z.object({
	status: z.literal('success'),
	id: z.number().int(),
	bytes: z.number()
});

const failureBodySchema = z.object({
	status: z.literal('failure'),
	error: z.string()
});

const errorBodySchema = z.object({
	error: z.string()
});

let triggerInFlight = false;

export function backupUiEnabled(): boolean {
	return env.BACKUP_UI === 'selfhosted';
}

export function hostedBackupDashboardUrl(publicSupabaseUrl: string | undefined): string {
	if (!publicSupabaseUrl) return DASHBOARD;
	let url: URL;
	try {
		url = new URL(publicSupabaseUrl);
	} catch {
		return DASHBOARD;
	}
	if (url.protocol !== 'https:') return DASHBOARD;
	const match = CLOUD_HOST.exec(url.hostname);
	const ref = match?.[1];
	if (!ref) return DASHBOARD;
	return `${DASHBOARD}/project/${ref}/database/backups`;
}

export async function listBackupRuns(limit = 20): Promise<BackupRun[]> {
	const key = env.SUPABASE_SERVICE_ROLE_KEY;
	if (!key) throw new Error('Failed to load backups');

	const client = createClient<Database>(getServerSupabaseUrl(), key, {
		auth: { persistSession: false, autoRefreshToken: false }
	});
	const { data, error } = await client
		.from('backup_runs')
		.select('id, started_at, finished_at, status, bytes, error')
		.order('started_at', { ascending: false })
		.limit(limit);

	if (error) {
		const message = error.message.includes(key) ? 'request failed' : error.message;
		console.error('[backup] failed to list backup runs:', message);
		throw new Error('Failed to load backups');
	}

	const runs: BackupRun[] = [];
	for (const row of data ?? []) {
		const parsed = backupRunRowSchema.safeParse(row);
		if (!parsed.success) continue;
		runs.push({
			id: parsed.data.id,
			startedAt: parsed.data.started_at,
			finishedAt: parsed.data.finished_at,
			status: parsed.data.status,
			bytes: parsed.data.bytes,
			error: parsed.data.error
		});
	}
	return runs;
}

export async function triggerBackup(): Promise<TriggerOutcome> {
	if (triggerInFlight) return { kind: 'busy' };
	triggerInFlight = true;
	try {
		const token = env.BACKUP_TRIGGER_TOKEN ?? '';
		if (!token) return { kind: 'failure', error: NOT_CONFIGURED };

		const sidecarUrl = (env.BACKUP_SIDECAR_URL || DEFAULT_SIDECAR_URL).replace(/\/+$/, '');
		try {
			const response = await fetch(`${sidecarUrl}/run`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Length': '0'
				},
				signal: AbortSignal.timeout(TRIGGER_TIMEOUT_MS)
			});
			return await outcomeFromResponse(response, token, sidecarUrl);
		} catch {
			return { kind: 'unreachable' };
		}
	} finally {
		triggerInFlight = false;
	}
}

async function outcomeFromResponse(
	response: Response,
	token: string,
	sidecarUrl: string
): Promise<TriggerOutcome> {
	if (response.status === 409) return { kind: 'busy' };
	if (response.status === 401) {
		return { kind: 'failure', error: 'The backup service refused the trigger.' };
	}

	const body = await readJson(response);
	if (response.status === 200) {
		const success = successBodySchema.safeParse(body);
		if (success.success) {
			return { kind: 'success', id: success.data.id, bytes: success.data.bytes };
		}
	}

	const failure = failureMessage(body, response.status);
	if (failure !== null) {
		return { kind: 'failure', error: sanitizeError(failure, token, sidecarUrl) };
	}
	return { kind: 'unreachable' };
}

async function readJson(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		return undefined;
	}
}

function failureMessage(body: unknown, status: number): string | null {
	const named = failureBodySchema.safeParse(body);
	if (named.success && (status === 200 || status === 500)) return named.data.error;
	if (status !== 500) return null;
	const bare = errorBodySchema.safeParse(body);
	return bare.success ? bare.data.error : null;
}

function sanitizeError(raw: string, token: string, sidecarUrl: string): string {
	let text = raw.replace(/\p{Cc}/gu, '');
	if (token) text = text.split(token).join('');
	if (sidecarUrl) text = text.split(sidecarUrl).join('');
	return text.slice(0, ERROR_LIMIT);
}
