import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import ReopenDenialModal from './ReopenDenialModal.svelte';

vi.mock('$app/forms', () => ({
	enhance: () => ({
		destroy() {}
	})
}));

vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn().mockResolvedValue(undefined),
	goto: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('$lib/toast', () => ({
	toastSuccess: vi.fn()
}));

describe('ReopenDenialModal.svelte', () => {
	it('keeps submit disabled until the trimmed reason is non-empty, then enables it', async () => {
		render(ReopenDenialModal, {
			denial: { id: 42 },
			onclose: vi.fn()
		});

		const reason = page.getByLabelText(/Reason/i);
		const submit = page.getByRole('button', { name: 'Reopen denial' });
		await expect.element(reason).toHaveFocus();
		await expect
			.element(
				page.getByText('This reopens the denial. The Paid label and paid amount stay as they are.')
			)
			.toBeInTheDocument();
		await expect.element(submit).toBeDisabled();

		await reason.fill('   ');
		await expect.element(submit).toBeDisabled();

		await reason.fill('  Appeal paid late  ');
		await expect.element(submit).toBeEnabled();
		await expect.element(reason).toHaveAttribute('maxlength', '2000');
	});

	it('calls onclose when Escape is pressed', async () => {
		const onclose = vi.fn();
		render(ReopenDenialModal, {
			denial: { id: 42 },
			onclose
		});

		await userEvent.keyboard('{Escape}');
		expect(onclose).toHaveBeenCalledTimes(1);
	});

	it('supports [[ knowledge autocomplete in reopen reason and handles Escape before closing the dialog', async () => {
		const fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						suggestions: [
							{ title: 'Aetna Appeals', slug: 'aetna-appeals', path: '/knowledge/aetna-appeals' }
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
		);
		const onclose = vi.fn();

		try {
			render(ReopenDenialModal, {
				denial: { id: 42 },
				onclose
			});

			const reason = page.getByLabelText(/Reason/i);
			await userEvent.type(reason, 'Reopened per [[[[Ae');

			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.toBeVisible();

			await userEvent.keyboard('{Escape}');
			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.not.toBeInTheDocument();
			expect(onclose).not.toHaveBeenCalled();

			await userEvent.type(reason, 't');
			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.toBeVisible();
			await userEvent.keyboard('{Enter}');
			await expect.element(reason).toHaveValue('Reopened per [[Aetna Appeals]]');
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
