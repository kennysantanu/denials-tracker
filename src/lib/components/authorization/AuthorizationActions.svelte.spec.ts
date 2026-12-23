import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationDetailItem } from '$lib/authorization/types';
import AuthorizationActions from './AuthorizationActions.svelte';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

const baseAuth: AuthorizationDetailItem = {
	id: 5,
	patient_id: 10,
	patient_first_name: 'Jane',
	patient_last_name: 'Doe',
	patient_is_active: true,
	facility_id: 1,
	facility_name: 'North Dialysis',
	insurance_id: 2,
	insurance_name: 'Blue Cross',
	auth_number: 'AUTH-5',
	member_id: 'MEM-5',
	qty: 30,
	start_date: '2026-12-01',
	end_date: '2027-02-28',
	renew_on: '2027-02-01',
	request_method: 'Online',
	notes: null,
	is_closed: false,
	renewal_requested_at: null,
	renewal_received_at: null,

	created_at: '2026-12-01T00:00:00Z',
	updated_at: '2026-12-16T10:00:00.123456+00:00',
	status: 'active',
	progress: 'not_requested',
	starts_in_future: false,
	is_overdue: false
};

const fullPerms = {
	'authorization.read': true,
	'patient.read': true,
	'insurance.read': true,
	'authorization.update': true,
	'authorization.delete': true
};

describe('AuthorizationActions.svelte', () => {
	it('hides mutation controls for read-only users in detail variant', async () => {
		render(AuthorizationActions, {
			authorization: baseAuth,
			effectivePermissions: {
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true
			},
			variant: 'detail'
		});

		await expect.element(page.getByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Close' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
	});

	it('shows Correct details instead of Edit on closed records and disables Reopen for archived patients', async () => {
		render(AuthorizationActions, {
			authorization: {
				...baseAuth,
				is_closed: true,
				status: 'closed',
				patient_is_active: false
			},
			effectivePermissions: fullPerms,
			variant: 'detail'
		});

		await expect.element(page.getByRole('button', { name: 'Correct details' })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Edit', exact: true }))
			.not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
	});

	it('guards Delete for an authorization with a receipt', async () => {
		render(AuthorizationActions, {
			authorization: {
				...baseAuth,
				renewal_requested_at: '2026-12-10T10:00:00Z',
				renewal_received_at: '2026-12-12T10:00:00Z',
				progress: 'received'
			},
			effectivePermissions: fullPerms,
			variant: 'detail'
		});

		await expect.element(page.getByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
	});

	it('puts all row actions in a Skeleton kebab menu with z-50, outline-none, left-aligned items, icons, and red Delete', async () => {
		render(AuthorizationActions, {
			authorization: baseAuth,
			effectivePermissions: fullPerms,
			variant: 'row'
		});

		await expect.element(page.getByRole('link', { name: 'View' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('link', { name: 'Edit' })).not.toBeInTheDocument();

		const trigger = page.getByRole('button', { name: 'Actions for Doe, Jane' });
		await expect.element(trigger).toHaveAttribute('aria-haspopup', 'menu');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');

		(trigger.element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');

		const menu = page.getByRole('menu');
		await expect.element(menu).toBeVisible();
		const menuEl = document.querySelector('[role="menu"]') as HTMLElement | null;
		expect(menuEl).not.toBeNull();
		expect(menuEl!.classList.contains('z-50')).toBe(true);
		expect(menuEl!.classList.contains('outline-none')).toBe(true);
		expect(getComputedStyle(menuEl!).outlineStyle).toBe('none');

		const positioner = menuEl!.parentElement as HTMLElement | null;
		expect(positioner?.getAttribute('data-part')).toBe('positioner');
		await expect.poll(() => getComputedStyle(positioner!).zIndex).toBe('50');

		const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));
		expect(menuItems.map((item) => item.textContent?.trim())).toEqual([
			'View',
			'Edit',
			'Close',
			'Delete'
		]);

		for (const item of menuItems) {
			expect(getComputedStyle(item).justifyContent).toBe('flex-start');
			const svgs = item.querySelectorAll('svg');
			expect(svgs).toHaveLength(1);
			expect(svgs[0].getAttribute('aria-hidden')).toBe('true');
		}

		const viewItem = page.getByRole('menuitem', { name: 'View', exact: true });
		await expect.element(viewItem).toHaveAttribute('href', '/authorizations/5');
		const editItem = page.getByRole('menuitem', { name: 'Edit', exact: true });
		await expect.element(editItem).toHaveAttribute('href', '/authorizations/5?mode=edit');

		const deleteItem = document.querySelector('[role="menuitem"][data-value="delete"]');
		expect(deleteItem?.classList.contains('text-red-600')).toBe(true);
		expect(deleteItem?.querySelector('svg')?.classList.contains('text-red-600')).toBe(true);

		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
		await expect
			.poll(() => document.activeElement?.getAttribute('aria-label'))
			.toBe('Actions for Doe, Jane');
	});

	it('exposes Mark requested, Undo requested, and Received approval on eligible detail records and hides approval for archived patients', async () => {
		const onReceive = vi.fn();
		const { unmount } = render(AuthorizationActions, {
			authorization: {
				...baseAuth,
				auth_number: null,
				qty: null,
				start_date: null,
				end_date: null,
				renew_on: null
			},
			effectivePermissions: { ...fullPerms, 'authorization.create': true },
			variant: 'detail',
			onReceive
		});

		await expect.element(page.getByRole('button', { name: 'Mark requested' })).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Received approval' })).toBeVisible();
		await page.getByRole('button', { name: 'Received approval' }).click();
		expect(onReceive).toHaveBeenCalledTimes(1);
		unmount();

		render(AuthorizationActions, {
			authorization: {
				...baseAuth,
				patient_is_active: false,
				progress: 'requested',
				renewal_requested_at: '2026-12-10T10:00:00Z'
			},
			effectivePermissions: { ...fullPerms, 'authorization.create': true },
			variant: 'detail'
		});

		await expect.element(page.getByRole('button', { name: 'Undo requested' })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Mark requested' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Received approval' }))
			.not.toBeInTheDocument();
	});

	it('allows Reopen and Reset to Requested on a closed renewed authorization with update access', async () => {
		const renewed: AuthorizationDetailItem = {
			...baseAuth,
			is_closed: true,
			status: 'closed',
			progress: 'received',
			renewal_requested_at: '2026-12-10T10:00:00Z',
			renewal_received_at: '2026-12-12T10:00:00Z',
			renew_on: null
		};
		const { container, unmount } = render(AuthorizationActions, {
			authorization: renewed,
			effectivePermissions: { ...fullPerms, 'authorization.delete': false },
			variant: 'detail'
		});

		await expect.element(page.getByRole('button', { name: 'Reopen', exact: true })).toBeVisible();
		const reset = page.getByRole('button', { name: 'Reset to Requested', exact: true });
		await reset.click();
		const dialog = page.getByRole('dialog', { name: 'Reset to Requested' });
		await expect
			.element(dialog)
			.toHaveTextContent(
				'The new authorization stays in Authorizations. Delete it there if it was created by mistake.'
			);
		await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
		await userEvent.keyboard('{Escape}');
		await expect.element(dialog).not.toBeInTheDocument();
		const resetForm = container.querySelector<HTMLFormElement>(
			'form[action="?/resetToRequested"]'
		)!;
		expect(Object.fromEntries(new FormData(resetForm))).toEqual({
			id: '5',
			expected_updated_at: renewed.updated_at
		});
		unmount();

		const archived = render(AuthorizationActions, {
			authorization: { ...renewed, patient_is_active: false },
			effectivePermissions: fullPerms,
			variant: 'detail'
		});
		await expect.element(reset).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Reopen', exact: true }))
			.not.toBeInTheDocument();
		archived.unmount();

		render(AuthorizationActions, {
			authorization: renewed,
			effectivePermissions: { ...fullPerms, 'authorization.update': false },
			variant: 'detail'
		});
		await expect.element(reset).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Reopen', exact: true }))
			.not.toBeInTheDocument();
	});

	it('shows View, Correct, Reopen, Delete in kebab menu for reopenable closed records and opens confirm dialog on action', async () => {
		render(AuthorizationActions, {
			authorization: {
				...baseAuth,
				is_closed: true,
				status: 'closed'
			},
			effectivePermissions: fullPerms,
			variant: 'menu'
		});

		await page.getByRole('button', { name: 'Actions for Doe, Jane' }).click();
		const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));
		expect(menuItems.map((item) => item.textContent?.trim())).toEqual([
			'View',
			'Correct',
			'Reopen',
			'Delete'
		]);
		await expect
			.element(page.getByRole('menuitem', { name: 'Correct', exact: true }))
			.toHaveAttribute('href', '/authorizations/5?mode=correct');

		await page.getByRole('menuitem', { name: 'Reopen', exact: true }).click();
		await expect.element(page.getByRole('dialog')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Reopen authorization' })).toBeVisible();
	});

	it('shows only View in kebab menu for read-only users', async () => {
		render(AuthorizationActions, {
			authorization: baseAuth,
			effectivePermissions: {
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true
			},
			variant: 'menu'
		});

		await page.getByRole('button', { name: 'Actions for Doe, Jane' }).click();
		const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));
		expect(menuItems.map((item) => item.textContent?.trim())).toEqual(['View']);
	});
});
