import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import DenialCard from './DenialCard.svelte';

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

vi.mock('$lib/stores/chatStore.svelte', () => ({
	initChatStore: vi.fn(),
	getThreads: vi.fn(() => []),
	getActiveThreadId: vi.fn(() => null),
	getMessages: vi.fn(() => []),
	getStatus: vi.fn(() => 'idle'),
	getError: vi.fn(() => null),
	loadThreads: vi.fn(),
	loadThread: vi.fn(),
	startNewThread: vi.fn(),
	send: vi.fn(),
	cancel: vi.fn(),
	retryLast: vi.fn(),
	editAndResubmit: vi.fn(),
	clearThread: vi.fn(),
	copyMessage: vi.fn()
}));

const baseDenial = {
	id: 1,
	patient_id: 10,
	service_start_date: '2024-01-15',
	service_end_date: '2024-01-20',
	billed_amount: 1500.0,
	paid_amount: 750.5,
	is_closed: false,
	follow_up_date: '2024-02-01',
	created_at: '2024-01-01T00:00:00Z',
	updated_at: '2024-01-01T00:00:00Z',
	insurances: [{ id: 1, name: 'Blue Cross', created_at: '2024-01-01' }],
	labels: [
		{
			id: 1,
			label_name: 'Urgent',
			bg_color: '#fee2e2',
			txt_color: '#991b1b',
			sort_order: 1,
			created_at: '2024-01-01'
		}
	],
	notes: [{ id: 1, note: 'Test note', created_at: '2024-01-01T00:00:00Z', created_by: 'admin' }]
};

const allInsurances = [{ id: 1, name: 'Blue Cross', created_at: '2024-01-01' }];
const allLabels = [
	{
		id: 1,
		label_name: 'Urgent',
		bg_color: '#fee2e2',
		txt_color: '#991b1b',
		sort_order: 1,
		created_at: '2024-01-01'
	}
];

describe('DenialCard.svelte', () => {
	it('renders denial amounts and dates', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect.element(page.getByText('$1500.00', { exact: false })).toBeInTheDocument();
		await expect.element(page.getByText('$750.50', { exact: false })).toBeInTheDocument();
		await expect.element(page.getByText('Open')).toBeInTheDocument();
	});

	it('shows follow_up_date when present', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect.element(page.getByText('Follow-up:', { exact: false })).toBeInTheDocument();
	});

	it('shows Edit button when denial.update permission is true', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: { 'denial.update': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await page.getByTitle('Actions').click();
		await expect.element(page.getByText('Edit')).toBeInTheDocument();
	});

	it('hides Edit button when denial.update permission is false', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect.element(page.getByText('Edit')).not.toBeInTheDocument();
	});

	it('shows Delete button when denial.delete permission is true', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: { 'denial.delete': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await page.getByTitle('Actions').click();
		await expect.element(page.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
	});

	it('hides Delete button when denial.delete permission is false', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect.element(page.getByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
	});

	it('shows Closed badge for closed denial', async () => {
		const closedDenial = { ...baseDenial, is_closed: true };
		render(DenialCard, {
			denial: closedDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect.element(page.getByText('Closed')).toBeInTheDocument();
	});

	it('renders label badges', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect.element(page.getByText('Urgent')).toBeInTheDocument();
	});

	it('renders insurance names', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect.element(page.getByText('Blue Cross', { exact: false })).toBeInTheDocument();
	});

	it('shows notes count', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect.element(page.getByText('Notes (1)')).toBeInTheDocument();
	});

	it('renders the Close as paid icon button before the kebab menu for open denials with denial.close', async () => {
		const onCloseAsPaid = vi.fn();
		const { container } = render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: { 'denial.close': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any,
			onCloseAsPaid
		});

		const quickButton = page.getByRole('button', { name: 'Close as paid' });
		await expect.element(quickButton).toBeInTheDocument();
		await expect.element(quickButton).toHaveAttribute('title', 'Close as paid');
		await expect.element(quickButton).toHaveAttribute('aria-label', 'Close as paid');

		const quickEl = container.querySelector('button[aria-label="Close as paid"]');
		const kebabEl = container.querySelector('button[title="Actions"]');
		expect(quickEl).not.toBeNull();
		expect(kebabEl).not.toBeNull();
		expect(
			Boolean(quickEl!.compareDocumentPosition(kebabEl!) & Node.DOCUMENT_POSITION_FOLLOWING)
		).toBe(true);

		await quickButton.click();
		expect(onCloseAsPaid).toHaveBeenCalledTimes(1);
		expect(onCloseAsPaid).toHaveBeenCalledWith(baseDenial, quickEl);
	});

	it('places Close as paid first in the kebab menu before Edit, Copy, and Delete and invokes the shared handler', async () => {
		const onCloseAsPaid = vi.fn();
		const { container } = render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {
				'denial.close': true,
				'denial.update': true,
				'denial.create': true,
				'denial.delete': true
			},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any,
			onCloseAsPaid
		});

		const trigger = page.getByTitle('Actions');
		await expect.element(trigger).toHaveAttribute('aria-haspopup', 'menu');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');
		await trigger.click();
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');

		const menu = page.getByRole('menu');
		await expect.element(menu).toBeVisible();
		const menuLabels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) =>
			item.textContent?.trim()
		);
		expect(menuLabels).toEqual(['Close as paid', 'Edit', 'Copy', 'Delete']);

		const kebabEl = container.querySelector('button[title="Actions"]');
		await page.getByRole('menuitem', { name: 'Close as paid' }).click();
		await expect.poll(() => onCloseAsPaid.mock.calls.length).toBe(1);
		expect(onCloseAsPaid).toHaveBeenCalledWith(baseDenial, kebabEl);
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('hides both Close as paid triggers for closed denials even with denial.close', async () => {
		render(DenialCard, {
			denial: { ...baseDenial, is_closed: true } as any,
			effectivePermissions: { 'denial.close': true, 'denial.update': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect
			.element(page.getByRole('button', { name: 'Close as paid' }))
			.not.toBeInTheDocument();
		await page.getByTitle('Actions').click();
		await expect.element(page.getByText('Edit')).toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Close as paid' }))
			.not.toBeInTheDocument();
	});

	it('stays focusable for assistive tech without a ring on mouse click', async () => {
		const { container } = render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		const card = container.querySelector('[data-denial-id="1"]') as HTMLElement;
		expect(card).not.toBeNull();
		expect(card.tabIndex).toBe(-1);
		expect(card.className).toContain('outline-none');
		expect(card.className).toContain('focus-visible:ring-2');
		expect(card.className).toContain('focus-visible:ring-primary-500');
		expect(card.className).not.toMatch(/(?:^|\s)focus:ring/);
		expect(card.className).not.toMatch(/(?:^|\s)focus:outline/);

		document.documentElement.dataset.theme = 'meridian';

		await page.getByText('Service date').click();
		expect(document.activeElement).toBe(card);
		expect(card.matches(':focus-visible')).toBe(false);
		expect(getComputedStyle(card).outlineStyle).toBe('none');
		expect(getComputedStyle(card).boxShadow).toBe('none');

		card.blur();
		const hiddenRing: FocusOptions & { focusVisible?: boolean } = { focusVisible: false };
		card.focus(hiddenRing);
		expect(document.activeElement).toBe(card);
		expect(card.matches(':focus-visible')).toBe(false);
		expect(getComputedStyle(card).outlineStyle).toBe('none');
		expect(getComputedStyle(card).boxShadow).toBe('none');

		card.blur();
		const visibleRing: FocusOptions & { focusVisible?: boolean } = { focusVisible: true };
		card.focus(visibleRing);
		expect(card.matches(':focus-visible')).toBe(true);
		expect(getComputedStyle(card).outlineStyle).toBe('none');
		expect(getComputedStyle(card).boxShadow).not.toBe('none');
	});

	it('hides both Close as paid triggers when denial.close is missing even if denial.update is granted', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: { 'denial.update': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		await expect
			.element(page.getByRole('button', { name: 'Close as paid' }))
			.not.toBeInTheDocument();
		await page.getByTitle('Actions').click();
		await expect.element(page.getByText('Edit')).toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Close as paid' }))
			.not.toBeInTheDocument();
	});

	it('opens from the keyboard, moves the highlight, and returns focus to the trigger on Escape', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {
				'denial.close': true,
				'denial.update': true,
				'denial.create': true,
				'denial.delete': true
			},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		const trigger = page.getByRole('button', { name: 'Actions' });
		await expect.element(trigger).toHaveAttribute('aria-haspopup', 'menu');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');

		const triggerEl = document.querySelector('button[title="Actions"]') as HTMLButtonElement;
		const card = document.querySelector('[data-denial-id="1"]');
		triggerEl.focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');
		await expect.element(page.getByRole('menu')).toBeVisible();

		const highlightedValue = () =>
			document.querySelector('[role="menuitem"][data-highlighted]')?.getAttribute('data-value');
		await userEvent.keyboard('{ArrowDown}');
		await expect.poll(highlightedValue).toBeTruthy();
		const highlighted = highlightedValue();
		await userEvent.keyboard('{ArrowDown}');
		await expect
			.poll(() => highlightedValue() !== highlighted && highlightedValue() != null)
			.toBe(true);

		await userEvent.keyboard('{Escape}');
		await expect.poll(() => document.activeElement).toBe(triggerEl);
		expect(document.activeElement).not.toBe(card);
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
	});

	it('closes on an outside click and does not show a focus ring on the card after pointer use', async () => {
		const { container } = render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: {
				'denial.update': true,
				'denial.create': true
			},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		document.documentElement.dataset.theme = 'meridian';
		const card = container.querySelector('[data-denial-id="1"]') as HTMLElement;

		await page.getByTitle('Actions').click();
		await expect.element(page.getByRole('menu')).toBeVisible();
		expect(card.matches(':focus-visible')).toBe(false);

		await page.getByText('Service date').click();
		await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
		expect(card.matches(':focus-visible')).toBe(false);
	});

	it('posts denial delete only after the existing confirm', async () => {
		const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
		const { container } = render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: { 'denial.delete': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any
		});

		const form = container.querySelector('form[action="?/deleteDenial"]') as HTMLFormElement;
		let submitted = 0;
		form.addEventListener('submit', () => {
			submitted += 1;
		});

		await page.getByTitle('Actions').click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		expect(confirmSpy).toHaveBeenCalledWith('Delete this denial? This cannot be undone.');
		expect(submitted).toBe(0);

		confirmSpy.mockReturnValue(true);
		await page.getByTitle('Actions').click();
		await page.getByRole('menuitem', { name: 'Delete' }).click();
		expect(submitted).toBe(1);
		confirmSpy.mockRestore();
	});

	it('shows Reopen first in the menu for a closed denial with denial.reopen and invokes onReopen', async () => {
		const onReopen = vi.fn();
		const closedDenial = { ...baseDenial, is_closed: true };
		const { container } = render(DenialCard, {
			denial: closedDenial as any,
			effectivePermissions: { 'denial.reopen': true, 'denial.update': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any,
			onReopen
		});

		await page.getByTitle('Actions').click();
		const menuLabels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((item) =>
			item.textContent?.trim()
		);
		expect(menuLabels[0]).toBe('Reopen');
		expect(menuLabels).toContain('Edit');
		expect(container.querySelector('button[aria-label="Reopen"]')).toBeNull();

		const trigger = container.querySelector('button[title="Actions"]');
		await page.getByRole('menuitem', { name: 'Reopen', exact: true }).click();
		await expect.poll(() => onReopen.mock.calls.length).toBe(1);
		expect(onReopen).toHaveBeenCalledWith(closedDenial, trigger);
	});

	it('hides Reopen on an open denial even with denial.reopen', async () => {
		render(DenialCard, {
			denial: baseDenial as any,
			effectivePermissions: { 'denial.reopen': true, 'denial.update': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any,
			onReopen: vi.fn()
		});

		await page.getByTitle('Actions').click();
		await expect.element(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
		await expect
			.element(page.getByRole('menuitem', { name: 'Reopen', exact: true }))
			.not.toBeInTheDocument();
	});

	it('hides Reopen on a closed denial without denial.reopen', async () => {
		render(DenialCard, {
			denial: { ...baseDenial, is_closed: true } as any,
			effectivePermissions: { 'denial.update': true },
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any,
			onReopen: vi.fn()
		});

		await page.getByTitle('Actions').click();
		await expect.element(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
		await expect
			.element(page.getByRole('menuitem', { name: 'Reopen', exact: true }))
			.not.toBeInTheDocument();
	});
});
