import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import DenialNote from './DenialNote.svelte';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const onSubmit = (event: Event) => {
			event.preventDefault();
		};
		form.addEventListener('submit', onSubmit);
		return {
			destroy() {
				form.removeEventListener('submit', onSubmit);
			}
		};
	}
}));

vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn().mockResolvedValue(undefined),
	goto: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('$lib/toast', () => ({
	toastSuccess: vi.fn(),
	toastError: vi.fn()
}));

const note = {
	id: 7,
	denial_id: 1,
	patient_id: 10,
	note: 'Called the payer',
	created_at: '2024-01-02T00:00:00Z',
	created_by: 'admin',
	created_by_user: { username: 'admin' },
	notes_files: []
};

function colorToRgb(color: string): [number, number, number] {
	const canvas = document.createElement('canvas');
	canvas.width = 1;
	canvas.height = 1;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('2d canvas context unavailable');
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, 1, 1);
	const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
	return [r, g, b];
}

describe('DenialNote.svelte', () => {
	it('opens note actions from the keyboard and returns focus to the trigger on Escape', async () => {
		render(DenialNote, {
			note: note as any,
			effectivePermissions: { 'note.update': true, 'note.delete': true },
			patientId: 10
		});

		const trigger = page.getByRole('button', { name: 'Note actions' });
		await expect.element(trigger).toHaveAttribute('aria-haspopup', 'menu');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');

		const triggerEl = document.querySelector('button[title="Note actions"]') as HTMLButtonElement;
		triggerEl.focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');
		await expect.element(page.getByRole('menu')).toBeVisible();
		const menuEl = document.querySelector('[role="menu"]') as HTMLElement | null;
		expect(menuEl).not.toBeNull();
		await expect.poll(() => document.activeElement).toBe(menuEl);
		expect(menuEl!.matches(':focus-visible')).toBe(true);
		expect(getComputedStyle(menuEl!).outlineStyle).toBe('none');
		expect(menuEl!.classList.contains('z-50')).toBe(true);
		const positioner = menuEl!.parentElement as HTMLElement | null;
		expect(positioner).not.toBeNull();
		expect(positioner!.getAttribute('data-part')).toBe('positioner');
		await expect.poll(() => getComputedStyle(positioner!).zIndex).toBe('50');

		const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));
		const labels = menuItems.map((item) => item.textContent?.trim());
		expect(labels).toEqual(['Edit', 'Delete']);

		for (const item of menuItems) {
			expect(getComputedStyle(item).justifyContent).toBe('flex-start');
			const svgs = item.querySelectorAll('svg');
			expect(svgs).toHaveLength(1);
			expect(svgs[0].getAttribute('aria-hidden')).toBe('true');
			const iconRect = svgs[0].getBoundingClientRect();
			expect(iconRect.width).toBe(16);
			expect(iconRect.height).toBe(16);
			const label = item.querySelector('span');
			expect(label).not.toBeNull();
			const gap = label!.getBoundingClientRect().left - iconRect.right;
			expect(gap).toBeGreaterThanOrEqual(4);
			expect(gap).toBeLessThanOrEqual(12);
		}

		const editItem = document.querySelector('[role="menuitem"][data-value="edit"]');
		expect(editItem).not.toBeNull();
		const editSvg = editItem!.querySelector('svg');
		expect(editSvg).not.toBeNull();
		expect(editSvg!.classList.contains('text-red-600')).toBe(false);

		const deleteItem = document.querySelector('[role="menuitem"][data-value="delete"]');
		expect(deleteItem).not.toBeNull();
		expect(deleteItem!.classList.contains('text-red-600')).toBe(true);
		const deleteSvg = deleteItem!.querySelector('svg');
		expect(deleteSvg).not.toBeNull();
		expect(deleteSvg!.classList.contains('text-red-600')).toBe(true);

		const editColor = getComputedStyle(editItem!).color;
		const deleteColor = getComputedStyle(deleteItem!).color;
		expect(deleteColor).not.toBe(editColor);
		const [r, g, b] = colorToRgb(deleteColor);
		expect(r).toBeGreaterThan(150);
		expect(g).toBeLessThan(100);
		expect(b).toBeLessThan(100);
		expect(getComputedStyle(deleteSvg!).color).toBe(deleteColor);
		expect(getComputedStyle(editSvg!).color).not.toBe(deleteColor);

		await userEvent.keyboard('{Escape}');
		await expect.poll(() => document.activeElement).toBe(triggerEl);
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('opens note actions from a click', async () => {
		render(DenialNote, {
			note: note as any,
			effectivePermissions: { 'note.update': true },
			patientId: 10
		});

		const trigger = page.getByTitle('Note actions');
		await trigger.click();
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');
		await expect.element(page.getByRole('menu')).toBeVisible();
		const menuEl = document.querySelector('[role="menu"]') as HTMLElement | null;
		expect(menuEl).not.toBeNull();
		await expect.poll(() => document.activeElement).toBe(menuEl);
		expect(menuEl!.classList.contains('z-50')).toBe(true);
		const positioner = menuEl!.parentElement as HTMLElement | null;
		expect(positioner).not.toBeNull();
		expect(positioner!.getAttribute('data-part')).toBe('positioner');
		await expect.poll(() => getComputedStyle(positioner!).zIndex).toBe('50');

		await expect.element(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
	});

	it('posts note delete without a confirm', async () => {
		const confirmSpy = vi.spyOn(window, 'confirm');
		const { container } = render(DenialNote, {
			note: note as any,
			effectivePermissions: { 'note.delete': true },
			patientId: 10
		});

		const form = container.querySelector('form[action="?/deleteNote"]') as HTMLFormElement;
		let submitted = 0;
		form.addEventListener('submit', () => {
			submitted += 1;
		});

		await page.getByTitle('Note actions').click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		expect(confirmSpy).not.toHaveBeenCalled();
		expect(submitted).toBe(1);
		confirmSpy.mockRestore();
	});
});
