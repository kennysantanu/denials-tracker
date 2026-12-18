import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { toastError, toastSuccess } from '$lib/toast';
import AuthNumberCopy from './AuthNumberCopy.svelte';

vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

describe('AuthNumberCopy.svelte', () => {
	it('copies the full selected value, removes the textarea, and restores button focus', async () => {
		const value = `00042-${'AB'.repeat(24)}`;
		const execCommand = vi.spyOn(document, 'execCommand').mockImplementation((command) => {
			const textarea = document.activeElement;
			if (command !== 'copy' || !(textarea instanceof HTMLTextAreaElement)) return false;
			return (
				textarea.readOnly &&
				textarea.value === value &&
				textarea.selectionStart === 0 &&
				textarea.selectionEnd === value.length
			);
		});
		render(AuthNumberCopy, { value });

		const button = page.getByRole('button', { name: `Copy auth number ${value}`, exact: true });
		await expect.element(button).toHaveAttribute('title', `${value} — click to copy`);
		await expect.element(button.getByText(value, { exact: true })).toHaveClass('truncate');
		await button.click();

		expect(execCommand).toHaveBeenCalledExactlyOnceWith('copy');
		expect(toastSuccess).toHaveBeenCalledExactlyOnceWith('Auth number copied');
		expect(toastError).not.toHaveBeenCalled();
		expect(document.querySelector('textarea')).toBeNull();
		await expect.element(button).toHaveFocus();
		await expect.poll(() => button.element().querySelector('svg.lucide-check')).toBeInTheDocument();
	});

	it.each(['false', 'throws'])(
		'shows the manual-copy hint when execCommand %s',
		async (failure) => {
			vi.spyOn(document, 'execCommand').mockImplementation(() => {
				if (failure === 'throws') throw new Error('Copy denied');
				return false;
			});
			render(AuthNumberCopy, { value: '0099' });
			await page.getByRole('button', { name: 'Copy auth number 0099' }).click();

			expect(toastError).toHaveBeenCalledExactlyOnceWith(
				'Unable to copy auth number',
				'Select the number and copy it manually.'
			);
			expect(toastSuccess).not.toHaveBeenCalled();
			expect(document.querySelector('textarea')).toBeNull();
		}
	);

	it.each([null, undefined, ''])(
		'shows a muted dash for an empty auth number (%s)',
		async (value) => {
			render(AuthNumberCopy, { value });
			await expect
				.element(page.getByText('—', { exact: true }))
				.toHaveClass('font-sans', 'text-surface-400');
			await expect.element(page.getByRole('button')).not.toBeInTheDocument();
		}
	);
});
