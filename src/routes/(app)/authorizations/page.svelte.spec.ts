import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../layout.css';
import {
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	type AuthorizationsDefaultView
} from '$lib/authorization/defaultView';
import {
	BUILT_IN_TRACKER_DEFAULTS,
	parseTrackerQuery,
	type TrackerUiFilters
} from '$lib/authorization/filters';

const { mockGoto, mockInvalidateAll, mockPageData } = vi.hoisted(() => ({
	mockGoto: vi.fn().mockResolvedValue(undefined),
	mockInvalidateAll: vi.fn().mockResolvedValue(undefined),
	mockPageData: {
		effectivePermissions: {
			'authorization.read': true,
			'patient.read': true,
			'insurance.read': true,
			'authorization.create': true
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
		url: new URL('http://localhost/authorizations')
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

import AuthorizationsPage from './+page.svelte';

const defaultFilters: TrackerUiFilters = { ...BUILT_IN_TRACKER_DEFAULTS };

const defaultViewData = {
	available: true,
	effectiveSource: 'builtin' as const,
	hasPersonalOverride: false,
	personalInvalid: false,
	personalView: null,
	effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW
};

const sampleAuth = {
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
	start_date: '2026-12-01',
	end_date: '2027-02-28',
	renew_on: '2027-02-10',
	request_method: 'Online',
	is_closed: false,
	renewal_requested_at: null,
	renewal_received_at: null,
	renewed_from_id: null,
	updated_at: '2026-12-16T10:00:00.123456+00:00',
	status: 'active',
	progress: 'not_requested',
	starts_in_future: false,
	is_overdue: false
};

beforeEach(() => {
	mockGoto.mockClear();
	mockInvalidateAll.mockClear();
	mockPageData.effectivePermissions = {
		'authorization.read': true,
		'patient.read': true,
		'insurance.read': true,
		'authorization.create': true
	};
});

describe('/authorizations +page.svelte', () => {
	it('renders distinct empty-database state, explicit returnTo on New authorization, and default view controls when unavailable', async () => {
		render(AuthorizationsPage, {
			data: {
				authorizations: [],
				total: 0,
				hasAnyAuthorizations: false,
				filters: defaultFilters,
				today: '2026-12-16',
				facilities: [],
				insurances: [],
				defaultView: { ...defaultViewData, available: false },
				loadError: null
			} as any
		});

		await expect.element(page.getByTestId('empty-database-state')).toBeVisible();
		await expect.element(page.getByText('No authorizations yet')).toBeVisible();
		await expect.element(page.getByTestId('authorization-default-view-bar')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Save as my default' })).toBeDisabled();
		await expect
			.element(page.getByRole('link', { name: 'New authorization' }).first())
			.toHaveAttribute(
				'href',
				`/authorizations/new?returnTo=${encodeURIComponent('/authorizations?closed=all')}`
			);
	});

	it('clears filters via both entry points using explicit URLs that beat an open-only personal default while retaining sort and pageSize', async () => {
		const openOnlyDefault: AuthorizationsDefaultView = {
			version: 1,
			facilityId: 1,
			insuranceId: null,
			closed: 'open',
			status: null,
			progress: null,
			renewalWindow: { kind: 'none' },
			sort: { key: 'qty', dir: 'desc' },
			pageSize: 50
		};

		const { unmount } = render(AuthorizationsPage, {
			data: {
				authorizations: [],
				total: 0,
				hasAnyAuthorizations: true,
				filters: {
					...defaultFilters,
					search: 'NoSuchPatient',
					patientId: 12,
					facilityId: 1,
					closed: 'open',
					sort: 'qty',
					dir: 'desc',
					page: 3,
					pageSize: 50
				},
				today: '2026-12-16',
				facilities: [
					{ id: 1, name: 'North Dialysis', created_at: '2026-01-01', updated_at: '2026-01-01' }
				],
				insurances: [],
				defaultView: {
					...defaultViewData,
					effectiveSource: 'personal',
					hasPersonalOverride: true,
					personalView: openOnlyDefault,
					effectiveView: openOnlyDefault
				},
				loadError: null
			} as any
		});

		await expect.element(page.getByTestId('no-match-state')).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Show all records (including closed)' }))
			.not.toBeInTheDocument();

		// 1. Filter bar Clear filters button
		const filterClear = page
			.getByRole('form', { name: 'Filter authorizations' })
			.getByRole('button', { name: 'Clear filters' });
		await filterClear.click();
		const filterClearUrl = mockGoto.mock.calls.at(-1)?.[0] as string;
		const parsedFromFilterBar = parseTrackerQuery(
			new URL(filterClearUrl, 'http://localhost').searchParams,
			'2026-12-16',
			openOnlyDefault
		);
		expect(parsedFromFilterBar.ok).toBe(true);
		if (parsedFromFilterBar.ok) {
			expect(parsedFromFilterBar.uiFilters).toMatchObject({
				closed: 'all',
				search: '',
				patientId: null,
				facilityId: null,
				page: 1,
				sort: 'qty',
				dir: 'desc',
				pageSize: 50
			});
		}

		// 2. No-match Clear filters button
		const noMatchClear = page
			.getByTestId('no-match-state')
			.getByRole('button', { name: 'Clear filters' });
		await noMatchClear.click();
		const noMatchClearUrl = mockGoto.mock.calls.at(-1)?.[0] as string;
		const parsedFromNoMatch = parseTrackerQuery(
			new URL(noMatchClearUrl, 'http://localhost').searchParams,
			'2026-12-16',
			openOnlyDefault
		);
		expect(parsedFromNoMatch.ok).toBe(true);
		if (parsedFromNoMatch.ok) {
			expect(parsedFromNoMatch.uiFilters).toMatchObject({
				closed: 'all',
				search: '',
				patientId: null,
				facilityId: null,
				page: 1,
				sort: 'qty',
				dir: 'desc',
				pageSize: 50
			});
		}

		// Open my default points to bare /authorizations
		await expect
			.element(page.getByRole('link', { name: 'Open my default' }))
			.toHaveAttribute('href', '/authorizations');

		unmount();

		// Also verify Clear under built-in sort & default pageSize emits ?closed=all (still beats open-only default)
		render(AuthorizationsPage, {
			data: {
				authorizations: [],
				total: 0,
				hasAnyAuthorizations: true,
				filters: { ...defaultFilters, closed: 'open', page: 2, pageSize: 25 },
				today: '2026-12-16',
				facilities: [],
				insurances: [],
				defaultView: {
					...defaultViewData,
					effectiveSource: 'personal',
					hasPersonalOverride: true,
					personalView: openOnlyDefault,
					effectiveView: openOnlyDefault
				},
				loadError: null
			} as any
		});

		await page.getByTestId('no-match-state').getByRole('button', { name: 'Clear filters' }).click();
		const fallbackClearUrl = mockGoto.mock.calls.at(-1)?.[0] as string;
		expect(fallbackClearUrl).toBe('/authorizations?closed=all');
		const parsedFallback = parseTrackerQuery(
			new URL(fallbackClearUrl, 'http://localhost').searchParams,
			'2026-12-16',
			openOnlyDefault
		);
		expect(parsedFallback.ok).toBe(true);
		if (parsedFallback.ok) {
			expect(parsedFallback.uiFilters).toMatchObject({
				closed: 'all',
				sort: null,
				page: 1,
				pageSize: 25
			});
		}
	});

	it('hides mobile direction button under built-in sorting and shows it with working toggle for explicit sorts', async () => {
		await page.viewport(390, 844);
		const { unmount } = render(AuthorizationsPage, {
			data: {
				authorizations: [sampleAuth],
				total: 1,
				hasAnyAuthorizations: true,
				filters: { ...defaultFilters, pageSize: 15 },
				today: '2026-12-16',
				facilities: [],
				insurances: [],
				defaultView: defaultViewData,
				loadError: null
			} as any
		});

		await expect.element(page.getByRole('combobox', { name: 'Results per page' })).toHaveValue('15');
		const sortSelect = page.getByRole('combobox', { name: 'Sort by' });
		await expect.element(sortSelect).toHaveValue('');
		expect(sortSelect.element().querySelector('option[value=""]')?.textContent?.trim()).toBe(
			'Default (Start date, newest first)'
		);
		await expect
			.element(page.getByRole('button', { name: /Sort direction:/ }))
			.not.toBeInTheDocument();

		unmount();

		render(AuthorizationsPage, {
			data: {
				authorizations: [sampleAuth],
				total: 1,
				hasAnyAuthorizations: true,
				filters: { ...defaultFilters, sort: 'qty', dir: 'asc' },
				today: '2026-12-16',
				facilities: [],
				insurances: [],
				defaultView: defaultViewData,
				loadError: null
			} as any
		});

		const dirBtn = page.getByRole('button', { name: 'Sort direction: Ascending' });
		await expect.element(dirBtn).toBeVisible();
		await dirBtn.click();
		expect(mockGoto).toHaveBeenLastCalledWith('/authorizations?sort=qty&dir=desc', {
			keepFocus: true,
			noScroll: true
		});
	});

	it('preserves filters and sorting during pagination, provides desktop sort reset, and resets page on sort change', async () => {
		render(AuthorizationsPage, {
			data: {
				authorizations: [sampleAuth],
				total: 80,
				hasAnyAuthorizations: true,
				filters: {
					...defaultFilters,
					search: 'Doe',
					patientId: 10,
					facilityId: 1,
					sort: 'patient',
					dir: 'desc',
					page: 2,
					pageSize: 25
				},
				today: '2026-12-16',
				facilities: [
					{ id: 1, name: 'North Dialysis', created_at: '2026-01-01', updated_at: '2026-01-01' }
				],
				insurances: [{ id: 2, name: 'Blue Cross' }],
				defaultView: defaultViewData,
				loadError: null
			} as any
		});

		await expect
			.element(page.getByTestId('authorization-result-count'))
			.toHaveTextContent('Showing 26–50 of 80 authorizations');
		await page.getByRole('button', { name: 'Next', exact: true }).click();
		expect(mockGoto).toHaveBeenCalledWith(
			'/authorizations?search=Doe&patientId=10&facilityId=1&sort=patient&dir=desc&page=3'
		);

		await page.viewport(1440, 900);
		await page.getByRole('button', { name: 'Reset sort', exact: true }).click();
		expect(mockGoto).toHaveBeenLastCalledWith(
			'/authorizations?search=Doe&patientId=10&facilityId=1',
			{ keepFocus: true, noScroll: true }
		);

		await page.getByRole('button', { name: 'Patient', exact: true }).click();
		expect(mockGoto).toHaveBeenLastCalledWith(
			'/authorizations?search=Doe&patientId=10&facilityId=1&sort=patient&dir=asc',
			{ keepFocus: true, noScroll: true }
		);

		await page.viewport(390, 844);
		const sortField = page.getByRole('combobox', { name: 'Sort by' });
		await expect.element(sortField).toHaveValue('patient');
		await sortField.selectOptions('qty');
		expect(mockGoto).toHaveBeenLastCalledWith(
			'/authorizations?search=Doe&patientId=10&facilityId=1&sort=qty&dir=asc',
			{ keepFocus: true, noScroll: true }
		);
	});

	it('never renders inverted counts or false empty state when given an out-of-range page', async () => {
		render(AuthorizationsPage, {
			data: {
				authorizations: [],
				total: 25,
				hasAnyAuthorizations: true,
				filters: { ...defaultFilters, search: 'Doe', patientId: 7, page: 2, pageSize: 25 },
				today: '2026-12-16',
				facilities: [],
				insurances: [],
				defaultView: defaultViewData,
				loadError: null
			} as any
		});

		await expect
			.element(page.getByTestId('authorization-result-count'))
			.toHaveTextContent('Showing 0 of 25 authorizations (page 2 of 1)');
		await expect.element(page.getByTestId('no-match-state')).not.toBeInTheDocument();
		await expect.element(page.getByTestId('empty-database-state')).not.toBeInTheDocument();
		await expect.element(page.getByTestId('out-of-range-page-state')).toBeVisible();

		await page.getByRole('button', { name: 'Go to page 1' }).click();
		expect(mockGoto).toHaveBeenCalledWith('/authorizations?search=Doe&patientId=7');
	});
});
