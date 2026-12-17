import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';

describe('AuthorizationStatusBadge.svelte', () => {
	it('renders SQL-derived status, future-start indicator, overdue badge, and renewal progress', async () => {
		render(AuthorizationStatusBadge, {
			status: 'active',
			progress: 'requested',
			startsInFuture: true,
			isOverdue: true
		});

		await expect.element(page.getByText('Active', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Starts in future', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Overdue', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Requested', { exact: true })).toBeVisible();
	});

	it('renders Pending approval status and hides optional indicators when false', async () => {
		render(AuthorizationStatusBadge, {
			status: 'pending_approval',
			progress: 'not_requested',
			startsInFuture: false,
			isOverdue: false
		});

		await expect.element(page.getByText('Pending approval', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Not requested', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Starts in future')).not.toBeInTheDocument();
		await expect.element(page.getByText('Overdue')).not.toBeInTheDocument();
	});
});
