import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';

describe('AuthorizationStatusBadge.svelte', () => {
	it('renders a single prioritized badge and future-start secondary text instead of multiple pills', async () => {
		const { container } = render(AuthorizationStatusBadge, {
			status: 'active',
			progress: 'requested',
			startsInFuture: true,
			startDate: '2027-01-15'
		});

		const badge = page.getByTestId('authorization-status-badge');
		await expect.element(badge).toBeVisible();
		await expect.element(badge).toHaveTextContent('Requested');
		await expect.element(badge).toHaveAttribute('data-status', 'requested');

		const futureText = page.getByTestId('future-start-text');
		await expect.element(futureText).toBeVisible();
		await expect.element(futureText).toHaveTextContent('Starts 01/15/2027');
		expect(container.querySelectorAll('[data-testid="authorization-status-badge"]')).toHaveLength(
			1
		);
		expect(container.querySelector('[data-testid="future-start-text"]')?.className).not.toContain(
			'rounded-full'
		);

		await expect.element(page.getByText('Active', { exact: true })).not.toBeInTheDocument();
		await expect.element(page.getByText('Starts in future')).not.toBeInTheDocument();
		await expect.element(page.getByText('Overdue')).not.toBeInTheDocument();
		await expect.element(page.getByTestId('renewal-progress-badge')).not.toBeInTheDocument();
	});

	it('renders Received ahead of Closed and keeps existing badge colors', async () => {
		render(AuthorizationStatusBadge, {
			status: 'closed',
			progress: 'received',
			startsInFuture: false,
			compact: true
		});

		const badge = page.getByTestId('authorization-status-badge');
		await expect.element(badge).toHaveTextContent('Received');
		await expect.element(badge).toHaveAttribute('data-status', 'received');
		expect(badge.element().className).toContain('bg-emerald-50');
		await expect.element(page.getByText('Closed', { exact: true })).not.toBeInTheDocument();
		await expect.element(page.getByTestId('future-start-text')).not.toBeInTheDocument();
	});

	it('renders Expired ahead of Requested', async () => {
		render(AuthorizationStatusBadge, {
			status: 'expired',
			progress: 'requested'
		});

		const badge = page.getByTestId('authorization-status-badge');
		await expect.element(badge).toHaveTextContent('Expired');
		await expect.element(badge).toHaveAttribute('data-status', 'expired');
		expect(badge.element().className).toContain('bg-red-100');
		await expect.element(page.getByText('Requested', { exact: true })).not.toBeInTheDocument();
	});

	it('renders Pending approval without progress or future-start text when not applicable', async () => {
		render(AuthorizationStatusBadge, {
			status: 'pending_approval',
			progress: 'not_requested',
			startsInFuture: false
		});

		const badge = page.getByTestId('authorization-status-badge');
		await expect.element(badge).toHaveTextContent('Pending approval');
		await expect.element(badge).toHaveAttribute('data-status', 'pending_approval');
		await expect.element(page.getByText('Not requested')).not.toBeInTheDocument();
		await expect.element(page.getByTestId('future-start-text')).not.toBeInTheDocument();
	});
});
