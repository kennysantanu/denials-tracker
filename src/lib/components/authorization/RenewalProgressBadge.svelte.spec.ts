import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import RenewalProgressBadge from './RenewalProgressBadge.svelte';

describe('RenewalProgressBadge.svelte', () => {
	it('renders Not requested, Requested, and Received states with data-progress attributes', async () => {
		const { unmount } = render(RenewalProgressBadge, { progress: 'not_requested' });
		const badge1 = page.getByTestId('renewal-progress-badge');
		await expect.element(badge1).toHaveTextContent('Not requested');
		await expect.element(badge1).toHaveAttribute('data-progress', 'not_requested');
		unmount();

		const r2 = render(RenewalProgressBadge, { progress: 'requested', compact: true });
		const badge2 = page.getByTestId('renewal-progress-badge');
		await expect.element(badge2).toHaveTextContent('Requested');
		await expect.element(badge2).toHaveAttribute('data-progress', 'requested');
		r2.unmount();

		render(RenewalProgressBadge, { progress: 'received' });
		const badge3 = page.getByTestId('renewal-progress-badge');
		await expect.element(badge3).toHaveTextContent('Received');
		await expect.element(badge3).toHaveAttribute('data-progress', 'received');
	});
});
