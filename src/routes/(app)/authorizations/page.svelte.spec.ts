import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../layout.css';
import type { TrackerUiFilters } from '$lib/authorization/filters';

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

const defaultFilters: TrackerUiFilters = {
	sort: null,
	dir: 'asc',
	search: '',
	patientId: null,
	facilityId: null,
	insuranceId: null,
	closed: 'open',
	status: null,
	progress: null,
	overdue: false,
	window: '',
	renewFrom: '',
	renewTo: '',
	page: 1,
	pageSize: 25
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
	it('renders distinct empty-database state when no authorizations exist', async () => {
		render(AuthorizationsPage, {
			data: {
				authorizations: [],
				total: 0,
				hasAnyAuthorizations: false,
				filters: defaultFilters,
				today: '2026-12-16',
				facilities: [],
				insurances: [],
				loadError: null
			} as any
		});

		await expect.element(page.getByTestId('empty-database-state')).toBeVisible();
		await expect.element(page.getByText('No authorizations yet')).toBeVisible();
	});

	it('renders no-match state and preserves GET search state across pagination', async () => {
		render(AuthorizationsPage, {
			data: {
				authorizations: [],
				total: 0,
				hasAnyAuthorizations: true,
				filters: { ...defaultFilters, search: 'NoSuchPatient' },
				today: '2026-12-16',
				facilities: [],
				insurances: [],
				loadError: null
			} as any
		});

		await expect.element(page.getByTestId('no-match-state')).toBeVisible();
		await page.getByRole('button', { name: 'Clear filters' }).first().click();
		expect(mockGoto).toHaveBeenCalledWith('/authorizations');
	});

	it('preserves filters and sorting during pagination and resets the page when sorting changes', async () => {
		render(AuthorizationsPage, {
			data: {
				authorizations: [
					{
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
					}
				],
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
