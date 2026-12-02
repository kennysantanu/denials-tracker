import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import BackupsPage from './+page.svelte';
import type { PageData } from './$types';

vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn().mockResolvedValue(undefined)
}));

const successRun = {
	id: 2,
	startedAt: '2026-12-02T02:15:00.000Z',
	finishedAt: '2026-12-02T02:16:00.000Z',
	status: 'success' as const,
	bytes: 1536,
	error: null
};

const failureRun = {
	id: 1,
	startedAt: '2026-11-30T18:00:00.000Z',
	finishedAt: '2026-11-30T18:04:00.000Z',
	status: 'failure' as const,
	bytes: null,
	error: 'disk full'
};

function renderPage(
	data:
		| {
				enabled: false;
				dashboardUrl: string;
		  }
		| {
				enabled: true;
				latest: typeof successRun | null;
				history: Array<typeof successRun | typeof failureRun>;
		  }
) {
	render(BackupsPage, { data: data as unknown as PageData });
}

describe('Backups page', () => {
	it('links to the Supabase dashboard and does not offer a backup when the screen is off', async () => {
		renderPage({
			enabled: false,
			dashboardUrl: 'https://supabase.com/dashboard/project/abc/database/backups'
		});

		await expect.element(page.getByText('Database, then Backups')).toBeInTheDocument();
		await expect
			.element(page.getByRole('link', { name: 'Supabase dashboard' }))
			.toHaveAttribute('href', 'https://supabase.com/dashboard/project/abc/database/backups');
		await expect.element(page.getByRole('button', { name: 'Back up now' })).not.toBeInTheDocument();
	});

	it('shows a successful run and a failed run without download or restore', async () => {
		renderPage({
			enabled: true,
			latest: successRun,
			history: [successRun, failureRun]
		});

		await expect.element(page.getByText('2026-12-02 02:15 UTC').first()).toBeInTheDocument();
		await expect.element(page.getByText('2026-11-30 18:00 UTC')).toBeInTheDocument();
		await expect.element(page.getByText('Succeeded').first()).toBeInTheDocument();
		await expect.element(page.getByText('1.5 KB').first()).toBeInTheDocument();
		await expect.element(page.getByText('Failed')).toBeInTheDocument();
		await expect.element(page.getByText('disk full')).toBeInTheDocument();
		await expect.element(page.getByRole('link', { name: /download/i })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: /download/i })).not.toBeInTheDocument();
		await expect.element(page.getByRole('link', { name: /restore/i })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: /restore/i })).not.toBeInTheDocument();
		await expect.element(page.getByText(/^download$/i)).not.toBeInTheDocument();
		await expect.element(page.getByText(/^restore$/i)).not.toBeInTheDocument();
	});
});
