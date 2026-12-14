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

		const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) =>
			item.textContent?.trim()
		);
		expect(labels).toEqual(['Edit', 'Delete']);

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
