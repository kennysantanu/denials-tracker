import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationRenewalItem } from '$lib/authorization/types';
import RenewalWorklist from './RenewalWorklist.svelte';

const submitted = vi.hoisted(() => vi.fn());

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (event: Event) => {
			event.preventDefault();
			submitted(form.getAttribute('action'), Object.fromEntries(new FormData(form)));
		};
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

function makeRow(overrides: Partial<AuthorizationRenewalItem> = {}): AuthorizationRenewalItem {
	return {
		id: 1,
		patient_id: 10,
		patient_first_name: 'Jane',
		patient_last_name: 'Doe',
		patient_is_active: true,
		facility_id: 1,
		facility_name: 'North Dialysis',
		insurance_id: 2,
		insurance_name: 'Blue Cross',
		auth_number: 'AUTH-1',
		member_id: 'MEM-1',
		qty: 36,
		start_date: '2026-10-01',
		end_date: '2026-12-31',
		renew_on: '2026-12-10',
		request_method: 'Online',
		is_closed: false,
		renewal_requested_at: null,
		renewal_received_at: null,

		updated_at: '2026-12-16T10:00:00.123456+00:00',

		renewal_status: 'not_requested',

		is_overdue: true,
		...overrides
	};
}

const fullPerms = {
	'authorization.read': true,
	'patient.read': true,
	'insurance.read': true,
	'authorization.create': true,
	'authorization.update': true
};

describe('RenewalWorklist.svelte', () => {
	it('renders compact desktop columns, omits Member ID, uses single display badge, and puts all row actions in a Skeleton kebab menu', async () => {
		await page.viewport(1280, 900);

		const onReceive = vi.fn();
		const earlierUpcoming = makeRow({
			id: 1,
			patient_first_name: 'Alan',
			patient_last_name: 'Early',
			member_id: 'MEM-HIDE-1',
			renew_on: '2026-12-22',
			is_overdue: false,

			renewal_status: 'not_requested'
		});
		const selectedMonth = makeRow({
			id: 2,
			patient_first_name: 'Beth',
			patient_last_name: 'Future',
			member_id: 'MEM-HIDE-2',
			start_date: '2027-01-15',
			end_date: '2027-03-31',
			renew_on: '2027-01-12',
			is_overdue: false,

			renewal_status: 'requested',
			renewal_requested_at: '2026-12-15T10:00:00Z'
		});

		const { container } = render(RenewalWorklist, {
			earlierRows: [earlierUpcoming],
			noRenewalDateRows: [],
			noRenewalDateTotal: 0,
			selectedMonthRows: [selectedMonth],
			monthLabel: 'January 2027',
			monthStart: '2027-01-01',
			today: '2026-12-16',
			includeEarlier: true,
			effectivePermissions: fullPerms,
			onReceive
		});

		await expect.element(page.getByTestId('earlier-outstanding-section')).toBeVisible();
		await expect.element(page.getByTestId('selected-month-section')).toBeVisible();
		await expect
			.element(page.getByTestId('earlier-outstanding-section'))
			.toHaveTextContent('not yet overdue');
		await expect.element(page.getByTestId('earlier-section-count')).toHaveTextContent(/^1$/);
		await expect.element(page.getByTestId('selected-section-count')).toHaveTextContent(/^1$/);

		// Separate Facility & Insurance headers, Auth # only, single Status header, compact py-2/align-middle
		const earlierSection = container.querySelector(
			'[data-testid="earlier-outstanding-section"]'
		) as HTMLElement;
		const headers = Array.from(earlierSection.querySelectorAll('thead th')).map((th) =>
			th.textContent?.trim()
		);
		expect(headers).toEqual([
			'Patient',
			'Facility',
			'Insurance',
			'Auth #',
			'Qty',
			'Validity',
			'Renew on',
			'Method',
			'Renewal status',
			'Actions'
		]);
		for (const th of container.querySelectorAll('thead th')) {
			expect(th.className).toContain('py-2');
		}
		for (const td of container.querySelectorAll('tbody td')) {
			expect(td.className).toContain('py-2');
			expect(td.className).toContain('align-middle');
		}

		// Member ID never shown
		await expect.element(page.getByText('MEM-HIDE-1')).not.toBeInTheDocument();
		await expect.element(page.getByText('MEM-HIDE-2')).not.toBeInTheDocument();

		// Single display badge per desktop row, no legacy progress/overdue/starts-in-future badges
		const desktopBadges = Array.from(
			container.querySelectorAll('[data-testid="renewal-row"] [data-testid="renewal-status-badge"]')
		).map((el) => el.textContent?.trim());
		expect(desktopBadges).toEqual(['Not requested', 'Requested']);
		await expect.element(page.getByTestId('renewal-progress-badge')).not.toBeInTheDocument();
		await expect.element(page.getByTestId('overdue-badge')).not.toBeInTheDocument();
		await expect.element(page.getByTestId('starts-in-future-badge')).not.toBeInTheDocument();
		const row2El = container.querySelector(
			'[data-testid="renewal-row"][data-authorization-id="2"]'
		) as HTMLElement;
		await expect
			.element(page.elementLocator(row2El).getByTestId('future-start-text'))
			.not.toBeInTheDocument();

		// No separate action buttons outside kebab menu
		await expect
			.element(page.getByRole('button', { name: 'Mark requested' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Undo requested' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Received approval' }))
			.not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Close' })).not.toBeInTheDocument();
		await expect.element(page.getByRole('link', { name: 'View history' })).not.toBeInTheDocument();

		// Open row 1 kebab via keyboard and inspect Skeleton menu styling/alignment/icons
		const row1El = container.querySelector(
			'[data-testid="renewal-row"][data-authorization-id="1"]'
		) as HTMLElement;
		const trigger1 = page
			.elementLocator(row1El)
			.getByRole('button', { name: 'Actions for Early, Alan' });
		await expect.element(trigger1).toHaveAttribute('aria-haspopup', 'menu');
		(trigger1.element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');

		const menuEl = document.querySelector('[role="menu"][data-state="open"]') as HTMLElement | null;
		expect(menuEl).not.toBeNull();
		expect(menuEl!.classList.contains('z-50')).toBe(true);
		expect(menuEl!.classList.contains('outline-none')).toBe(true);
		expect(getComputedStyle(menuEl!).outlineStyle).toBe('none');
		const positioner = menuEl!.parentElement as HTMLElement | null;
		expect(positioner?.getAttribute('data-part')).toBe('positioner');
		await expect.poll(() => getComputedStyle(positioner!).zIndex).toBe('50');

		const row1Items = Array.from(menuEl!.querySelectorAll('[role="menuitem"]'));
		expect(row1Items.map((item) => item.textContent?.trim())).toEqual([
			'Mark requested',
			'Received approval',
			'Close',
			'View history'
		]);
		for (const item of row1Items) {
			expect(getComputedStyle(item).justifyContent).toBe('flex-start');
			const svgs = item.querySelectorAll('svg');
			expect(svgs).toHaveLength(1);
			expect(svgs[0].getAttribute('aria-hidden')).toBe('true');
		}

		await page.getByRole('menuitem', { name: 'Received approval', exact: true }).click();
		expect(onReceive).toHaveBeenCalledWith(earlierUpcoming);

		// Open row 2 kebab -> Undo requested + View history href + Close confirm dialog
		const trigger2 = page
			.elementLocator(row2El)
			.getByRole('button', { name: 'Actions for Future, Beth' });
		await trigger2.click();
		const openMenu2 = document.querySelector('[role="menu"][data-state="open"]') as HTMLElement;
		const row2Items = Array.from(openMenu2.querySelectorAll('[role="menuitem"]'));
		expect(row2Items.map((item) => item.textContent?.trim())).toEqual([
			'Undo requested',
			'Received approval',
			'Close',
			'View history'
		]);
		await expect
			.element(page.getByRole('menuitem', { name: 'View history', exact: true }))
			.toHaveAttribute('href', '/authorizations/2?returnTo=%2Fauthorizations%2Frenewals');

		await page.getByRole('menuitem', { name: 'Close', exact: true }).click();
		await expect.element(page.getByRole('dialog')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Close authorization' })).toBeVisible();
	});

	it('labels section counts and mixed future-month subtitle as page-scoped when paginated', async () => {
		const overdueRow = makeRow({
			id: 11,
			renew_on: '2026-12-01',
			is_overdue: true
		});
		const upcomingRow = makeRow({
			id: 12,
			renew_on: '2026-12-22',
			is_overdue: false
		});
		const selectedRow = makeRow({
			id: 13,
			renew_on: '2027-01-12',
			is_overdue: false
		});

		render(RenewalWorklist, {
			earlierRows: [overdueRow, upcomingRow],
			noRenewalDateRows: [],
			noRenewalDateTotal: 0,
			selectedMonthRows: [selectedRow],
			monthLabel: 'January 2027',
			monthStart: '2027-01-01',
			today: '2026-12-16',
			includeEarlier: true,
			isPaginated: true,
			effectivePermissions: fullPerms
		});

		await expect
			.element(page.getByTestId('earlier-section-count'))
			.toHaveTextContent('2 on this page');
		await expect
			.element(page.getByTestId('selected-section-count'))
			.toHaveTextContent('1 on this page');
		await expect
			.element(page.getByTestId('earlier-outstanding-section'))
			.toHaveTextContent(
				'On this page: 1 overdue and 1 due before January 2027 (not yet overdue).'
			);
	});

	it('on mobile cards omits Member ID, renders single badge, and allows Undo requested and Close for archived patients', async () => {
		await page.viewport(390, 844);

		render(RenewalWorklist, {
			earlierRows: [],
			noRenewalDateRows: [],
			noRenewalDateTotal: 0,
			selectedMonthRows: [
				makeRow({
					id: 5,
					patient_is_active: false,
					member_id: 'MEM-ARCH-5',
					renewal_status: 'requested',
					renewal_requested_at: '2026-12-10T10:00:00Z'
				})
			],
			monthLabel: 'December 2026',
			monthStart: '2026-12-01',
			today: '2026-12-16',
			includeEarlier: true,
			effectivePermissions: fullPerms
		});

		const card = page.getByTestId('renewal-card');
		await expect.element(card).toBeVisible();
		await expect.element(card).toHaveTextContent('Archived patient');
		await expect.element(card).not.toHaveTextContent('Member ID');
		await expect.element(card).not.toHaveTextContent('MEM-ARCH-5');
		await expect.element(card.getByTestId('renewal-status-badge')).toHaveTextContent('Requested');
		await expect.element(page.getByTestId('renewal-progress-badge')).not.toBeInTheDocument();

		await card.getByRole('button', { name: 'Actions for Doe, Jane' }).click();
		const openCardMenu = document.querySelector('[role="menu"][data-state="open"]') as HTMLElement;
		const items = Array.from(openCardMenu.querySelectorAll('[role="menuitem"]'));
		expect(items.map((item) => item.textContent?.trim())).toEqual([
			'Undo requested',
			'Close',
			'View history'
		]);
	});

	it('shows View history for read-only users and enables approval on incomplete rows', async () => {
		await page.viewport(1280, 900);

		const { container: readOnlyContainer, unmount } = render(RenewalWorklist, {
			earlierRows: [],
			noRenewalDateRows: [],
			noRenewalDateTotal: 0,
			selectedMonthRows: [makeRow({ id: 20 })],
			monthLabel: 'December 2026',
			monthStart: '2026-12-01',
			today: '2026-12-16',
			effectivePermissions: {
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true
			}
		});

		const row20El = readOnlyContainer.querySelector(
			'[data-testid="renewal-row"][data-authorization-id="20"]'
		) as HTMLElement;
		await page
			.elementLocator(row20El)
			.getByRole('button', { name: 'Actions for Doe, Jane' })
			.click();
		const openReadOnlyMenu = document.querySelector(
			'[role="menu"][data-state="open"]'
		) as HTMLElement;
		expect(
			Array.from(openReadOnlyMenu.querySelectorAll('[role="menuitem"]')).map((i) =>
				i.textContent?.trim()
			)
		).toEqual(['View history']);
		unmount();

		const { container: missingQtyContainer } = render(RenewalWorklist, {
			earlierRows: [],
			noRenewalDateRows: [],
			noRenewalDateTotal: 0,
			selectedMonthRows: [makeRow({ id: 21, qty: null })],
			monthLabel: 'December 2026',
			monthStart: '2026-12-01',
			today: '2026-12-16',
			effectivePermissions: fullPerms
		});

		const row21El = missingQtyContainer.querySelector(
			'[data-testid="renewal-row"][data-authorization-id="21"]'
		) as HTMLElement;
		await page
			.elementLocator(row21El)
			.getByRole('button', { name: 'Actions for Doe, Jane' })
			.click();
		const receiveItem = page.getByRole('menuitem', { name: 'Received approval', exact: true });
		await expect.element(receiveItem).toBeVisible();
		await expect.element(receiveItem).not.toHaveAttribute('data-disabled');
		await expect.element(receiveItem).not.toHaveAttribute('title');
	});

	it.each([
		[1440, 900, 'renewal-row'],
		[390, 844, 'renewal-card']
	] as const)('shows the same undated actions at %ipx', async (width, height, layout) => {
		await page.viewport(width, height);
		submitted.mockClear();
		const onReceive = vi.fn();
		const retro = makeRow({
			id: 22,
			patient_first_name: 'Retro',
			auth_number: null,
			qty: null,
			start_date: null,
			end_date: null,
			renew_on: null,
			is_overdue: false
		});
		const renewed = {
			...retro,
			id: 23,
			patient_first_name: 'Renewed',
			patient_is_active: false,
			renewal_status: 'renewed' as const,
			renewal_requested_at: '2026-12-10T10:00:00Z',
			renewal_received_at: '2026-12-12T10:00:00Z'
		};
		const inactive = { ...retro, id: 24, patient_is_active: false, patient_first_name: 'Inactive' };
		const requested = {
			...inactive,
			id: 25,
			patient_first_name: 'Requested',
			renewal_status: 'requested' as const,
			renewal_requested_at: '2026-12-10T10:00:00Z'
		};

		render(RenewalWorklist, {
			earlierRows: [],
			selectedMonthRows: [],
			noRenewalDateRows: [retro, renewed, inactive, requested],
			noRenewalDateTotal: 45,
			monthLabel: 'December 2026',
			monthStart: '2026-12-01',
			today: '2026-12-16',
			includeEarlier: false,
			effectivePermissions: fullPerms,
			returnTo: '/authorizations/renewals?noDatePage=2',
			onReceive
		});

		const noDate = page.getByTestId('no-renewal-date-section');
		await expect.element(noDate.getByRole('heading', { name: 'No renewal date' })).toBeVisible();
		await expect.element(noDate.getByTestId('no-date-section-count')).toHaveTextContent(/^45$/);
		const retroEntry = noDate.getByTestId(layout).filter({ hasText: 'Doe, Retro' });
		await expect
			.element(retroEntry.getByTestId('renewal-status-badge'))
			.toHaveTextContent('Not requested');
		await retroEntry.getByRole('button', { name: 'Actions for Doe, Retro' }).click();
		await expect.element(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible();
		await page.getByRole('menuitem', { name: 'Received approval' }).click();
		expect(onReceive).toHaveBeenCalledWith(retro);

		const inactiveEntry = noDate.getByTestId(layout).filter({ hasText: 'Doe, Inactive' });
		await inactiveEntry.getByRole('button', { name: 'Actions for Doe, Inactive' }).click();
		await expect
			.element(page.getByRole('menuitem', { name: 'Received approval' }))
			.not.toBeInTheDocument();
		await page.getByRole('menuitem', { name: 'Mark requested' }).click();
		await expect
			.poll(() => submitted.mock.lastCall)
			.toEqual(['?/request&noDatePage=2', { id: '24', expected_updated_at: inactive.updated_at }]);

		const requestedEntry = noDate.getByTestId(layout).filter({ hasText: 'Doe, Requested' });
		await requestedEntry.getByRole('button', { name: 'Actions for Doe, Requested' }).click();
		await page.getByRole('menuitem', { name: 'Undo requested' }).click();
		await expect
			.poll(() => submitted.mock.lastCall)
			.toEqual([
				'?/undoRequest&noDatePage=2',
				{ id: '25', expected_updated_at: requested.updated_at }
			]);

		const renewedEntry = noDate.getByTestId(layout).filter({ hasText: 'Doe, Renewed' });
		await expect
			.element(renewedEntry.getByTestId('renewal-status-badge'))
			.toHaveTextContent('Renewed');
		const renewedActions = renewedEntry.getByRole('button', { name: 'Actions for Doe, Renewed' });
		await renewedActions.click();
		await expect.element(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible();
		await expect
			.element(page.getByRole('menuitem', { name: 'Received approval' }))
			.not.toBeInTheDocument();
		await page.getByRole('menuitem', { name: 'Reset to Requested' }).click();
		const dialog = page.getByRole('dialog', { name: 'Reset to Requested' });
		await expect
			.element(dialog)
			.toHaveTextContent(
				'The new authorization stays in Authorizations. Delete it there if it was created by mistake.'
			);
		await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
		await userEvent.keyboard('{Escape}');
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(renewedActions).toHaveFocus();

		await renewedActions.click();
		await page.getByRole('menuitem', { name: 'Reset to Requested' }).click();
		await dialog.getByRole('button', { name: 'Reset to Requested' }).click();
		expect(submitted).toHaveBeenLastCalledWith('?/resetToRequested&noDatePage=2', {
			id: '23',
			expected_updated_at: renewed.updated_at
		});
	});
});
