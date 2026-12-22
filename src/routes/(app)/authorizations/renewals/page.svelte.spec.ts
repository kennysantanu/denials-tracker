import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../layout.css';
import type { RenewalUiFilters } from '$lib/authorization/filters';
import type { AuthorizationRenewalItem } from '$lib/authorization/types';

const { mockGoto, mockInvalidateAll, mockPageData } = vi.hoisted(() => ({
	mockGoto: vi.fn().mockResolvedValue(undefined),
	mockInvalidateAll: vi.fn().mockResolvedValue(undefined),
	mockPageData: {
		effectivePermissions: {
			'authorization.read': true,
			'patient.read': true,
			'insurance.read': true,
			'authorization.create': true,
			'authorization.update': true
		} as Record<string, boolean>
	}
}));

vi.mock('$app/navigation', () => ({
	goto: (...args: unknown[]) => mockGoto(...args),
	invalidateAll: (...args: unknown[]) => mockInvalidateAll(...args)
}));
vi.mock('$app/state', () => ({
	page: {
		get data() {
			return mockPageData;
		},
		url: new URL('http://localhost/authorizations/renewals')
	}
}));
vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

import RenewalsPage from './+page.svelte';

const defaultFilters: RenewalUiFilters = {
	month: '2026-12',
	facilityId: null,
	insuranceId: null,
	renewalStatus: null,
	includeEarlier: true,
	page: 1,
	noDatePage: 1,
	pageSize: 25
};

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
		renew_on: '2026-11-20',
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

function makeData(overrides: Record<string, unknown> = {}) {
	const earlierRow = makeRow({ id: 1, renew_on: '2026-11-20', is_overdue: true });
	const selectedRow = makeRow({ id: 2, renew_on: '2026-12-20', is_overdue: false });
	return {
		datedRows: [earlierRow, selectedRow],
		datedTotal: 2,
		noRenewalDateRows: [],
		noRenewalDateTotal: 0,
		earlierRows: [earlierRow],
		selectedMonthRows: [selectedRow],
		total: 2,
		filters: defaultFilters,
		monthStart: '2026-12-01',
		nextMonthStart: '2027-01-01',
		monthLabel: 'December 2026',
		currentMonth: '2026-12',
		today: '2026-12-16',
		facilities: [
			{ id: 1, name: 'North Dialysis', created_at: '2026-01-01', updated_at: '2026-01-01' }
		],
		insurances: [{ id: 2, name: 'Blue Cross' }],
		facilitiesLoadFailed: false,
		insurancesLoadFailed: false,
		loadError: null,
		receiveTarget: null,
		receiveTargetError: null,
		...overrides
	};
}

beforeEach(() => {
	mockGoto.mockClear();
	mockInvalidateAll.mockClear();
});

describe('/authorizations/renewals +page.svelte', () => {
	it('shows exact section counts when all rows fit on one page', async () => {
		render(RenewalsPage, { data: makeData() as any, form: null });

		await expect
			.element(page.getByTestId('renewal-result-count'))
			.toHaveTextContent('2 authorizations');
		await expect.element(page.getByTestId('earlier-section-count')).toHaveTextContent(/^1$/);
		await expect.element(page.getByTestId('selected-section-count')).toHaveTextContent(/^1$/);
		await expect.element(page.getByTestId('no-date-section-count')).toHaveTextContent(/^0$/);
		await expect
			.element(page.getByText('No open authorizations without a renewal date.'))
			.toBeVisible();
	});

	it('shows both full totals and labels dated section badges as page-scoped', async () => {
		render(RenewalsPage, {
			data: makeData({
				total: 93,
				datedTotal: 40,
				noRenewalDateTotal: 53,
				noRenewalDateRows: [makeRow({ id: 3, renew_on: null })]
			}) as any,
			form: null
		});

		await expect
			.element(page.getByTestId('renewal-result-count'))
			.toHaveTextContent('93 authorizations');
		await expect.element(page.getByTestId('no-date-section-count')).toHaveTextContent(/^53$/);
		await expect
			.element(page.getByTestId('earlier-section-count'))
			.toHaveTextContent('1 on this page');
		await expect
			.element(page.getByTestId('selected-section-count'))
			.toHaveTextContent('1 on this page');
	});

	it('renders a progressive GET filter form with Apply and no-JS includeEarlier fallback', async () => {
		const { container } = render(RenewalsPage, {
			data: makeData({
				filters: { ...defaultFilters, facilityId: 1, includeEarlier: false }
			}) as any,
			form: null
		});

		const formEl = container.querySelector(
			'form[data-testid="renewal-filters"]'
		) as HTMLFormElement;
		expect(formEl).not.toBeNull();
		expect(formEl.getAttribute('method')).toBe('GET');
		expect(formEl.getAttribute('action')).toBe('/authorizations/renewals');
		expect(formEl.querySelectorAll('input[name="includeEarlier"]').length).toBe(1);
		expect(
			formEl.querySelector('input[type="hidden"][name="includeEarlierDefault"][value="false"]')
		).not.toBeNull();

		const prevLink = formEl.querySelector('a[aria-label="Previous month"]');
		const nextLink = formEl.querySelector('a[aria-label="Next month"]');
		expect(prevLink?.getAttribute('href')).toBe(
			'/authorizations/renewals?month=2026-11&facilityId=1&includeEarlier=false'
		);
		expect(nextLink?.getAttribute('href')).toBe(
			'/authorizations/renewals?month=2027-01&facilityId=1&includeEarlier=false'
		);

		await page.getByRole('button', { name: 'Apply', exact: true }).click();
		expect(mockGoto).toHaveBeenCalledWith(
			'/authorizations/renewals?facilityId=1&includeEarlier=false',
			{ keepFocus: true, noScroll: true }
		);
	});

	it('keeps pagination links and month navigation independent with canonical filters', async () => {
		render(RenewalsPage, {
			data: makeData({
				datedTotal: 75,
				noRenewalDateTotal: 75,
				total: 150,
				noRenewalDateRows: [makeRow({ id: 3, renew_on: null })],
				filters: { ...defaultFilters, page: 2, noDatePage: 2, renewalStatus: 'requested' }
			}) as any,
			form: null
		});
		const dated = page.getByRole('navigation', { name: 'Dated renewals pagination' });
		const noDate = page.getByRole('navigation', { name: 'No renewal date pagination' });
		for (const [link, params] of [
			[
				dated.getByRole('link', { name: 'Next' }),
				{ page: '3', noDatePage: '2', renewalStatus: 'requested' }
			],
			[noDate.getByRole('link', { name: 'Previous' }), { page: '2', renewalStatus: 'requested' }],
			[
				page.getByRole('link', { name: 'Next month' }),
				{ month: '2027-01', noDatePage: '2', renewalStatus: 'requested' }
			],
			[
				page.getByTestId('print-renewal-list-link'),
				{ month: '2026-12', page: '2', noDatePage: '2', renewalStatus: 'requested' }
			]
		] as const) {
			await expect.element(link).toBeVisible();
			const href = new URL(link.element().getAttribute('href')!, 'http://localhost');
			expect(Object.fromEntries(href.searchParams)).toEqual(params);
		}

		await page.getByRole('checkbox', { name: 'Include earlier renewals' }).click();
		expect(mockGoto).toHaveBeenLastCalledWith(
			'/authorizations/renewals?renewalStatus=requested&includeEarlier=false&noDatePage=2',
			{ keepFocus: true, noScroll: true }
		);

		await page.getByLabelText('Renewal status').selectOptions('renewed');
		expect(mockGoto).toHaveBeenLastCalledWith('/authorizations/renewals?renewalStatus=renewed', {
			keepFocus: true,
			noScroll: true
		});
	});

	it.each([
		[
			{ ...defaultFilters, includeEarlier: false },
			'No dated renewals for December 2026.',
			'No open authorizations without a renewal date.'
		],
		[
			defaultFilters,
			'No dated renewals for December 2026 or earlier.',
			'No open authorizations without a renewal date.'
		],
		[
			{ ...defaultFilters, renewalStatus: 'renewed' },
			'No dated renewals match your filters.',
			'No authorizations without a renewal date match your filters.'
		]
	] as const)(
		'renders both empty groups and the full zero count',
		async (filters, datedMessage, noDateMessage) => {
			render(RenewalsPage, {
				data: makeData({
					total: 0,
					datedTotal: 0,
					datedRows: [],
					earlierRows: [],
					selectedMonthRows: [],
					filters
				}) as any,
				form: null
			});
			await expect
				.element(page.getByTestId('renewal-result-count'))
				.toHaveTextContent('0 authorizations');
			await expect
				.element(page.getByTestId('renewals-empty-state'))
				.toHaveTextContent(datedMessage);
			await expect
				.element(page.getByTestId('no-renewal-date-section'))
				.toHaveTextContent(noDateMessage);
		}
	);
});
