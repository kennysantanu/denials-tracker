import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';

describe('AuthorizationStatusBadge.svelte', () => {
	it('renders a single Active badge and future-start secondary text instead of multiple pills', async () => {
		const { container } = render(AuthorizationStatusBadge, {
			status: 'active',
			startsInFuture: true,
			startDate: '2027-01-15'
		});

		const badge = page.getByTestId('authorization-status-badge');
		await expect.element(badge).toBeVisible();
		await expect.element(badge).toHaveTextContent('Active');
		await expect.element(badge).toHaveAttribute('data-status', 'active');

		const futureText = page.getByTestId('future-start-text');
		await expect.element(futureText).toBeVisible();
		await expect.element(futureText).toHaveTextContent('Starts 01/15/2027');
		expect(container.querySelectorAll('[data-testid="authorization-status-badge"]')).toHaveLength(
			1
		);
		expect(container.querySelector('[data-testid="future-start-text"]')?.className).not.toContain(
			'rounded-full'
		);

		await expect.element(page.getByText('Requested', { exact: true })).not.toBeInTheDocument();
		await expect.element(page.getByText('Starts in future')).not.toBeInTheDocument();
		await expect.element(page.getByText('Overdue')).not.toBeInTheDocument();
		await expect.element(page.getByTestId('renewal-progress-badge')).not.toBeInTheDocument();
	});

	it.each([
		['closed', 'Closed', 'bg-surface-200'],
		['expired', 'Expired', 'bg-red-100'],
		['active', 'Active', 'bg-emerald-50']
	] as const)(
		'renders %s without a workflow badge or future-start annotation',
		async (status, label, color) => {
			render(AuthorizationStatusBadge, { status, compact: true });

			const badge = page.getByTestId('authorization-status-badge');
			await expect.element(badge).toHaveTextContent(label);
			await expect.element(badge).toHaveAttribute('data-status', status);
			expect(badge.element().className).toContain(color);
			await expect.element(page.getByTestId('renewal-status-badge')).not.toBeInTheDocument();
			await expect.element(page.getByTestId('future-start-text')).not.toBeInTheDocument();
		}
	);
});
