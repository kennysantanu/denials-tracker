import { page } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import KnowledgeCopyLink from './KnowledgeCopyLink.svelte';

const PAGE_PATH = '/knowledge/aetna-appeals';
const SECTION_PATH = `${PAGE_PATH}#kb-11111111-1111-4111-8111-111111111111`;

let writeText: ReturnType<typeof vi.spyOn>;
let secureContext: ReturnType<typeof vi.spyOn>;

function setSecure(value: boolean) {
	secureContext.mockReturnValue(value);
}

beforeEach(() => {
	writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
	secureContext = vi.spyOn(window, 'isSecureContext', 'get');
});

afterEach(() => {
	vi.restoreAllMocks();
});

async function expectManualCopy(path: string) {
	const field = page.getByRole('textbox', { name: 'Link address' });
	await expect.element(page.getByRole('dialog', { name: 'Copy this link' })).toBeVisible();
	await expect.element(page.getByText(/press Ctrl\+C or ⌘C/)).toBeVisible();
	const url = `${window.location.origin}${path}`;
	await expect.element(field).toHaveValue(url);
	const input = field.element() as HTMLInputElement;
	expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe(url);
	await expect.element(page.getByText('Link copied')).not.toBeInTheDocument();
}

describe('KnowledgeCopyLink.svelte', () => {
	it.each([
		['page', { path: PAGE_PATH }, 'Copy link'],
		[
			'section',
			{ path: SECTION_PATH, label: 'Copy link to Deadlines', iconOnly: true },
			'Copy link to Deadlines'
		]
	])(
		'offers a selectable %s address over plain HTTP without calling the Clipboard API',
		async (_kind, props, name) => {
			setSecure(false);
			render(KnowledgeCopyLink, props);
			await page.getByRole('button', { name }).click();
			await expectManualCopy(props.path);
			expect(writeText).not.toHaveBeenCalled();

			await page.getByRole('button', { name: 'Close' }).click();
			await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
			await expect.element(page.getByRole('button', { name })).toHaveFocus();
		}
	);

	it('announces success only after a secure clipboard write completes', async () => {
		setSecure(true);
		let finish = () => {};
		writeText.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
		render(KnowledgeCopyLink, { path: PAGE_PATH });
		await page.getByRole('button', { name: 'Copy link' }).click();
		expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${PAGE_PATH}`);
		await expect.element(page.getByRole('status')).toHaveTextContent('');

		finish();
		await expect.element(page.getByRole('status')).toHaveTextContent('Link copied.');
	});

	it('falls back to manual copying when the browser rejects the write', async () => {
		setSecure(true);
		writeText.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
		render(KnowledgeCopyLink, { path: PAGE_PATH });
		await page.getByRole('button', { name: 'Copy link' }).click();
		await expectManualCopy(PAGE_PATH);
	});
});
