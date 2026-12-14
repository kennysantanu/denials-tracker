import { cdp, page, userEvent } from 'vitest/browser';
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

	it('orders open denial kebab items as Edit, Close as paid, Copy, Delete with icons, neutral colors, and invokes the shared handler', async () => {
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

		const quickButton = container.querySelector('button[aria-label="Close as paid"]');
		expect(quickButton).not.toBeNull();
		expect(quickButton!.classList.contains('hover:bg-success-100')).toBe(true);
		expect(quickButton!.classList.contains('hover:text-success-700')).toBe(true);

		const trigger = page.getByTitle('Actions');
		await expect.element(trigger).toHaveAttribute('aria-haspopup', 'menu');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');
		(trigger.element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');

		const menu = page.getByRole('menu');
		await expect.element(menu).toBeVisible();
		const menuEl = document.querySelector('[role="menu"]') as HTMLElement | null;
		expect(menuEl).not.toBeNull();
		await expect.poll(() => document.activeElement).toBe(menuEl);
		expect(menuEl!.getAttribute('tabindex')).not.toBeNull();
		expect(menuEl!.matches(':focus-visible')).toBe(true);
		expect(getComputedStyle(menuEl!).outlineStyle).toBe('none');
		expect(menuEl!.classList.contains('z-50')).toBe(true);
		const positioner = menuEl!.parentElement as HTMLElement | null;
		expect(positioner).not.toBeNull();
		expect(positioner!.getAttribute('data-part')).toBe('positioner');
		await expect.poll(() => getComputedStyle(positioner!).zIndex).toBe('50');

		const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));
		const menuLabels = menuItems.map((item) => item.textContent?.trim());
		expect(menuLabels).toEqual(['Edit', 'Close as paid', 'Copy', 'Delete']);

		for (const item of menuItems) {
			expect(getComputedStyle(item).justifyContent).toBe('flex-start');
			const svgs = item.querySelectorAll('svg');
			expect(svgs).toHaveLength(1);
			expect(svgs[0].getAttribute('aria-hidden')).toBe('true');
			const label = item.querySelector('span');
			expect(label).not.toBeNull();
			const gap = label!.getBoundingClientRect().left - svgs[0].getBoundingClientRect().right;
			expect(gap).toBeGreaterThanOrEqual(0);
			expect(gap).toBeLessThanOrEqual(12);
		}

		const closeItem = document.querySelector('[role="menuitem"][data-value="close-as-paid"]');
		expect(closeItem).not.toBeNull();
		for (const el of [closeItem!, ...Array.from(closeItem!.querySelectorAll('*'))]) {
			expect(el.getAttribute('class') ?? '').not.toContain('text-success');
		}

		const deleteItem = document.querySelector('[role="menuitem"][data-value="delete"]');
		expect(deleteItem).not.toBeNull();
		expect(deleteItem!.classList.contains('text-red-600')).toBe(true);
		const deleteSvg = deleteItem!.querySelector('svg');
		expect(deleteSvg).not.toBeNull();
		expect(deleteSvg!.classList.contains('text-red-600')).toBe(true);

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

	it('shows Reopen, Edit, Copy, Delete with icons for a closed denial with permissions and invokes onReopen', async () => {
		const onReopen = vi.fn();
		const closedDenial = { ...baseDenial, is_closed: true };
		const { container } = render(DenialCard, {
			denial: closedDenial as any,
			effectivePermissions: {
				'denial.reopen': true,
				'denial.close': true,
				'denial.update': true,
				'denial.create': true,
				'denial.delete': true
			},
			patientId: 10,
			insurances: allInsurances as any,
			labels: allLabels as any,
			onReopen
		});

		await page.getByTitle('Actions').click();
		await expect.element(page.getByRole('menu')).toBeVisible();
		const menuEl = document.querySelector('[role="menu"]') as HTMLElement | null;
		expect(menuEl).not.toBeNull();
		await expect.poll(() => document.activeElement).toBe(menuEl);
		expect(menuEl!.getAttribute('tabindex')).not.toBeNull();
		expect(menuEl!.classList.contains('z-50')).toBe(true);
		const positioner = menuEl!.parentElement as HTMLElement | null;
		expect(positioner).not.toBeNull();
		expect(positioner!.getAttribute('data-part')).toBe('positioner');
		await expect.poll(() => getComputedStyle(positioner!).zIndex).toBe('50');

		const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));
		const menuLabels = menuItems.map((item) => item.textContent?.trim());
		expect(menuLabels).toEqual(['Reopen', 'Edit', 'Copy', 'Delete']);
		expect(container.querySelector('button[aria-label="Reopen"]')).toBeNull();

		for (const item of menuItems) {
			expect(getComputedStyle(item).justifyContent).toBe('flex-start');
			const svgs = item.querySelectorAll('svg');
			expect(svgs).toHaveLength(1);
			expect(svgs[0].getAttribute('aria-hidden')).toBe('true');
			const label = item.querySelector('span');
			expect(label).not.toBeNull();
			const gap = label!.getBoundingClientRect().left - svgs[0].getBoundingClientRect().right;
			expect(gap).toBeGreaterThanOrEqual(0);
			expect(gap).toBeLessThanOrEqual(12);
		}

		const deleteItem = document.querySelector('[role="menuitem"][data-value="delete"]');
		expect(deleteItem).not.toBeNull();
		expect(deleteItem!.classList.contains('text-red-600')).toBe(true);
		const deleteSvg = deleteItem!.querySelector('svg');
		expect(deleteSvg).not.toBeNull();
		expect(deleteSvg!.classList.contains('text-red-600')).toBe(true);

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

	const layoutPermissions = {
		'denial.close': true,
		'denial.update': true,
		'denial.create': true,
		'denial.delete': true
	};
	const layoutInsurances = [
		{ id: 1, name: 'Blue Cross', created_at: '2024-01-01' },
		{ id: 2, name: 'Aetna', created_at: '2024-01-01' }
	];
	const layoutDenial = {
		...baseDenial,
		insurances: layoutInsurances
	};

	function stylePageContainer(container: HTMLElement) {
		container.style.boxSizing = 'border-box';
		container.style.width = '100%';
		container.className = 'w-full p-4 lg:p-8';
		const wrapper = document.createElement('div');
		wrapper.className = 'mx-auto max-w-5xl';
		while (container.firstChild) {
			wrapper.appendChild(container.firstChild);
		}
		container.appendChild(wrapper);
	}

	async function withViewport(width: number, height: number, run: () => Promise<void>) {
		const previousWidth = window.innerWidth;
		const previousHeight = window.innerHeight;
		const iframeHost = window.frameElement?.parentElement as HTMLElement | null;
		const previousHostStyle = iframeHost?.style.cssText ?? '';
		const previousHostScale = iframeHost?.getAttribute('data-scale') ?? null;

		try {
			await cdp().send('Emulation.setDeviceMetricsOverride', {
				width,
				height,
				deviceScaleFactor: 1,
				mobile: false
			});
			await page.viewport(width, height);
			await expect.poll(() => window.innerWidth).toBe(width);

			if (iframeHost) {
				await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
				iframeHost.style.position = 'fixed';
				iframeHost.style.top = '0';
				iframeHost.style.left = '0';
				iframeHost.style.width = `${width}px`;
				iframeHost.style.height = `${height}px`;
				iframeHost.style.margin = '0';
				iframeHost.style.transform = 'none';
				iframeHost.style.zIndex = '2147483647';
				iframeHost.style.setProperty('--tester-transform', 'none');
				iframeHost.style.setProperty('--tester-margin-left', '0px');
				iframeHost.setAttribute('data-scale', '1');
				await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
			}

			await run();
		} finally {
			if (iframeHost) {
				iframeHost.style.cssText = previousHostStyle;
				if (previousHostScale === null) {
					iframeHost.removeAttribute('data-scale');
				} else {
					iframeHost.setAttribute('data-scale', previousHostScale);
				}
			}
			await cdp().send('Emulation.clearDeviceMetricsOverride');
			await page.viewport(previousWidth, previousHeight);
			await expect.poll(() => window.innerWidth).toBe(previousWidth);
		}
	}

	function getLayoutNodes(container: HTMLElement) {
		const card = container.querySelector('[data-denial-id="1"]') as HTMLElement | null;
		expect(card).not.toBeNull();
		const grid = card!.firstElementChild as HTMLElement | null;
		expect(grid).not.toBeNull();

		const children = Array.from(grid!.children) as HTMLElement[];
		expect(children.length).toBeGreaterThanOrEqual(4);
		const [dateCell, amountsWrapper, actionCluster, statusCell, ...trailingCells] = children;

		expect(dateCell.textContent).toContain('Service date');
		const amountCells = Array.from(amountsWrapper.children) as HTMLElement[];
		expect(amountCells).toHaveLength(2);
		const [billedCell, paidCell] = amountCells;
		expect(billedCell.textContent).toContain('Billed');
		expect(paidCell.textContent).toContain('Paid');
		expect(actionCluster.querySelector('button[aria-label="Close as paid"]')).not.toBeNull();
		expect(actionCluster.querySelector('button[title="Actions"]')).not.toBeNull();
		expect(statusCell.textContent).toContain('Open');

		return {
			card: card!,
			grid: grid!,
			dateCell,
			amountsWrapper,
			billedCell,
			paidCell,
			actionCluster,
			statusCell,
			trailingCells
		};
	}

	function getContentBounds(card: HTMLElement) {
		const cardRect = card.getBoundingClientRect();
		const cardStyle = getComputedStyle(card);
		const contentLeft =
			cardRect.left + parseFloat(cardStyle.borderLeftWidth) + parseFloat(cardStyle.paddingLeft);
		const contentRight =
			cardRect.right - parseFloat(cardStyle.borderRightWidth) - parseFloat(cardStyle.paddingRight);
		return { cardRect, contentLeft, contentRight };
	}

	it('stacks secondary details full-width below the action cluster at 390px', async () => {
		await withViewport(390, 900, async () => {
			document.documentElement.dataset.theme = 'meridian';
			const { container } = render(DenialCard, {
				denial: layoutDenial as any,
				effectivePermissions: layoutPermissions,
				patientId: 10,
				insurances: layoutInsurances as any,
				labels: allLabels as any,
				onCloseAsPaid: vi.fn()
			});
			stylePageContainer(container);

			const {
				card,
				dateCell,
				amountsWrapper,
				billedCell,
				paidCell,
				actionCluster,
				statusCell,
				trailingCells
			} = getLayoutNodes(container);
			expect(trailingCells).toHaveLength(2);
			const [insuranceCell, followUpCell] = trailingCells;
			expect(statusCell.textContent).toContain('Urgent');
			expect(insuranceCell.textContent).toContain('Insurance:');
			expect(insuranceCell.textContent).toContain('Blue Cross');
			expect(insuranceCell.textContent).toContain('Aetna');
			expect(followUpCell.textContent).toContain('Follow-up:');

			const { cardRect, contentLeft, contentRight } = getContentBounds(card);
			expect(cardRect.width).toBeGreaterThanOrEqual(354);
			expect(cardRect.width).toBeLessThanOrEqual(362);

			const dateRect = dateCell.getBoundingClientRect();
			const amountsRect = amountsWrapper.getBoundingClientRect();
			const billedRect = billedCell.getBoundingClientRect();
			const paidRect = paidCell.getBoundingClientRect();
			const actionRect = actionCluster.getBoundingClientRect();
			const statusRect = statusCell.getBoundingClientRect();
			const insuranceRect = insuranceCell.getBoundingClientRect();
			const followUpRect = followUpCell.getBoundingClientRect();

			expect(Math.abs(dateRect.top - actionRect.top)).toBeLessThanOrEqual(1);
			expect(actionRect.left).toBeGreaterThanOrEqual(dateRect.right - 1);

			expect(amountsRect.top).toBeGreaterThanOrEqual(dateRect.bottom - 1);
			expect(Math.abs(billedRect.top - paidRect.top)).toBeLessThanOrEqual(1);
			expect(paidRect.left).toBeGreaterThanOrEqual(billedRect.right - 1);
			expect(actionRect.left).toBeGreaterThanOrEqual(amountsRect.right - 1);

			expect(statusRect.top).toBeGreaterThanOrEqual(
				Math.max(amountsRect.bottom, actionRect.bottom) - 1
			);
			expect(insuranceRect.top).toBeGreaterThanOrEqual(statusRect.bottom - 1);
			expect(followUpRect.top).toBeGreaterThanOrEqual(insuranceRect.bottom - 1);

			const contentWidth = contentRight - contentLeft;
			for (const cellRect of [statusRect, insuranceRect, followUpRect]) {
				expect(Math.abs(cellRect.left - contentLeft)).toBeLessThanOrEqual(1);
				expect(Math.abs(cellRect.right - contentRight)).toBeLessThanOrEqual(1);
				expect(Math.abs(cellRect.width - contentWidth)).toBeLessThanOrEqual(1);
			}

			await page
				.elementLocator(card)
				.screenshot({ path: '../../../../test-results/denial-card-390.png' });
		});
	});

	it('aligns row one, row two, and full-width follow-up row at 1440px', async () => {
		await withViewport(1440, 900, async () => {
			document.documentElement.dataset.theme = 'meridian';
			const { container } = render(DenialCard, {
				denial: layoutDenial as any,
				effectivePermissions: layoutPermissions,
				patientId: 10,
				insurances: layoutInsurances as any,
				labels: allLabels as any,
				onCloseAsPaid: vi.fn()
			});
			stylePageContainer(container);

			const {
				card,
				grid,
				dateCell,
				billedCell,
				paidCell,
				actionCluster,
				statusCell,
				trailingCells
			} = getLayoutNodes(container);
			expect(trailingCells).toHaveLength(2);
			const [insuranceCell, followUpCell] = trailingCells;
			expect(insuranceCell.textContent).toContain('Insurance:');
			expect(insuranceCell.textContent).toContain('Blue Cross');
			expect(insuranceCell.textContent).toContain('Aetna');
			expect(followUpCell.textContent).toContain('Follow-up:');

			const { cardRect, contentLeft, contentRight } = getContentBounds(card);
			expect(cardRect.width).toBeGreaterThanOrEqual(1018);
			expect(cardRect.width).toBeLessThanOrEqual(1030);

			const dateRect = dateCell.getBoundingClientRect();
			const billedRect = billedCell.getBoundingClientRect();
			const paidRect = paidCell.getBoundingClientRect();
			const actionRect = actionCluster.getBoundingClientRect();
			const statusRect = statusCell.getBoundingClientRect();
			const insuranceRect = insuranceCell.getBoundingClientRect();
			const followUpRect = followUpCell.getBoundingClientRect();
			const gap = parseFloat(getComputedStyle(grid).columnGap);
			const contentWidth = contentRight - contentLeft;

			expect(Math.abs(billedRect.top - dateRect.top)).toBeLessThanOrEqual(1);
			expect(Math.abs(paidRect.top - dateRect.top)).toBeLessThanOrEqual(1);
			expect(Math.abs(actionRect.top - dateRect.top)).toBeLessThanOrEqual(1);
			expect(billedRect.left).toBeGreaterThanOrEqual(dateRect.right - 1);
			expect(paidRect.left).toBeGreaterThanOrEqual(billedRect.right - 1);
			expect(actionRect.left).toBeGreaterThanOrEqual(paidRect.right - 1);

			expect(statusRect.top).toBeGreaterThanOrEqual(dateRect.bottom - 1);
			expect(Math.abs(insuranceRect.top - statusRect.top)).toBeLessThanOrEqual(1);
			expect(insuranceRect.left).toBeGreaterThan(statusRect.right - 1);

			expect(Math.abs(dateRect.left - statusRect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(statusRect.left - contentLeft)).toBeLessThanOrEqual(1);
			expect(Math.abs(billedRect.left - insuranceRect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(insuranceRect.right - contentRight)).toBeLessThanOrEqual(1);
			expect(
				Math.abs(
					insuranceRect.width - (billedRect.width + paidRect.width + actionRect.width + gap * 2)
				)
			).toBeLessThanOrEqual(2);

			expect(Math.abs(statusRect.width - billedRect.width * 2)).toBeLessThanOrEqual(2);
			expect(Math.abs(billedRect.width - paidRect.width)).toBeLessThanOrEqual(1);

			expect(followUpRect.top).toBeGreaterThanOrEqual(
				Math.max(statusRect.bottom, insuranceRect.bottom) - 1
			);
			expect(Math.abs(followUpRect.left - contentLeft)).toBeLessThanOrEqual(1);
			expect(Math.abs(followUpRect.right - contentRight)).toBeLessThanOrEqual(1);
			expect(Math.abs(followUpRect.width - contentWidth)).toBeLessThanOrEqual(1);

			await page
				.elementLocator(card)
				.screenshot({ path: '../../../../test-results/denial-card-1440.png' });
		});
	});

	it('keeps follow-up on its own full-width line below status at 1440px when insurance is omitted', async () => {
		await withViewport(1440, 900, async () => {
			const { container } = render(DenialCard, {
				denial: { ...baseDenial, insurances: [] } as any,
				effectivePermissions: layoutPermissions,
				patientId: 10,
				insurances: layoutInsurances as any,
				labels: allLabels as any,
				onCloseAsPaid: vi.fn()
			});
			stylePageContainer(container);

			const { card, dateCell, paidCell, statusCell, trailingCells } = getLayoutNodes(container);
			expect(trailingCells).toHaveLength(1);
			const [followUpCell] = trailingCells;
			expect(followUpCell.textContent).toContain('Follow-up:');

			const { cardRect, contentLeft, contentRight } = getContentBounds(card);
			expect(cardRect.width).toBeGreaterThanOrEqual(1018);
			expect(cardRect.width).toBeLessThanOrEqual(1030);

			const dateRect = dateCell.getBoundingClientRect();
			const paidRect = paidCell.getBoundingClientRect();
			const statusRect = statusCell.getBoundingClientRect();
			const followUpRect = followUpCell.getBoundingClientRect();
			const contentWidth = contentRight - contentLeft;

			expect(statusRect.top).toBeGreaterThanOrEqual(dateRect.bottom - 1);
			expect(Math.abs(dateRect.left - statusRect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(statusRect.left - contentLeft)).toBeLessThanOrEqual(1);
			expect(Math.abs(statusRect.width - paidRect.width * 2)).toBeLessThanOrEqual(2);
			expect(followUpRect.top).toBeGreaterThanOrEqual(statusRect.bottom - 1);
			expect(Math.abs(followUpRect.left - contentLeft)).toBeLessThanOrEqual(1);
			expect(Math.abs(followUpRect.right - contentRight)).toBeLessThanOrEqual(1);
			expect(Math.abs(followUpRect.width - contentWidth)).toBeLessThanOrEqual(1);
		});
	});
});
