import { error } from '@sveltejs/kit';
import { env as publicEnv } from '$env/dynamic/public';
import { requirePermission } from '$lib/server/authz';
import { backupUiEnabled, hostedBackupDashboardUrl, listBackupRuns } from '$lib/server/backup';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	if (!backupUiEnabled()) {
		return {
			enabled: false as const,
			dashboardUrl: hostedBackupDashboardUrl(publicEnv.PUBLIC_SUPABASE_URL)
		};
	}

	await requirePermission(event, 'backup.read', { resourceType: 'backup' });

	try {
		const runs = await listBackupRuns();
		return {
			enabled: true as const,
			latest: runs[0] ?? null,
			history: runs
		};
	} catch {
		error(500, 'Failed to load backups');
	}
};
