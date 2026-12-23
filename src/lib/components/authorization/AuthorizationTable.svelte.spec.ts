import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { AuthorizationListItem } from '$lib/authorization/types';
import { toastSuccess } from '$lib/toast';
import AuthorizationTable from './AuthorizationTable.svelte';

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));
vi.mock('$lib/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }));

const sampleRows: AuthorizationListItem[] = [
	{
		id: 1,
		patient_id: 10,
		patient_first_name: 'Jane',
		patient_last_name: 'Doe',
		patient_is_active: true,
		facility_id: 1,
		facility_name: 'Regional Comprehensive Outpatient Dialysis Facility North Wing',
		insurance_id: 2,
		insurance_name: 'Blue Cross Blue Shield Advantage Medicare Supplement Plan',
		auth_number: '0042-AUTH',
		member_id: 'MEM-9001',
		qty: 36,
		start_date: '2027-01-15',
		end_date: '2027-03-31',
		renew_on: '2027-03-10',
		request_method: 'Online',
		is_closed: false,
		renewal_requested_at: null,
		renewal_received_at: null,

		updated_at: '2026-12-16T10:00:00.123456+00:00',
		status: 'active',
		progress: 'not_requested',
		starts_in_future: true,
		is_overdue: false
	},
	{
		id: 2,
		patient_id: 11,
		patient_first_name: 'Alex',
		patient_last_name: 'Archived',
		patient_is_active: false,
		facility_id: 1,
		facility_name: 'West Clinic',
		insurance_id: 2,
		insurance_name: 'Aetna',
		auth_number: null,
		member_id: 'MEM-ARCH',
		qty: null,
		start_date: '2026-10-01',
		end_date: '2026-11-30',
		renew_on: null,
		request_method: null,
		is_closed: false,
		renewal_requested_at: null,
		renewal_received_at: null,

		updated_at: '2026-12-16T11:00:00.123456+00:00',
		status: 'expired',
		progress: 'not_requested',
		starts_in_future: false,
		is_overdue: false
	},
	{
		id: 3,
		patient_id: 12,
		patient_first_name: 'Sam',
		patient_last_name: 'Overdue',
		patient_is_active: true,
		facility_id: 1,
		facility_name: 'East Clinic',
		insurance_id: 2,
		insurance_name: 'Cigna',
		auth_number: 'REQ-300',
		member_id: 'MEM-300',
		qty: 24,
		start_date: '2026-10-01',
		end_date: '2026-12-25',
		renew_on: '2026-12-01',
		request_method: 'Fax',
		is_closed: false,
		renewal_requested_at: '2026-12-02T10:00:00Z',
		renewal_received_at: null,

		updated_at: '2026-12-16T12:00:00.123456+00:00',
		status: 'active',
		progress: 'requested',
		starts_in_future: false,
		is_overdue: true
	}
];

describe('AuthorizationTable.svelte', () => {
	afterEach(() => vi.restoreAllMocks());

	it('bounds and ellipsizes long values, preserves full titles, and copies the full auth number', async () => {
		const row = {
			...sampleRows[0],
			patient_first_name: 'Jane Alexandra Elizabeth Catherine Josephine',
			auth_number: `0042-${'AB'.repeat(32)}`
		};
		const patientName = `${row.patient_last_name}, ${row.patient_first_name}`;
		const { container } = render(AuthorizationTable, { authorizations: [row, sampleRows[1]] });

		const patientLink = page.getByRole('link', { name: patientName, exact: true });
		await expect.element(patientLink).toHaveAttribute('href', '/authorizations/1');
		for (const [locator, value, width] of [
			[patientLink, patientName, 'max-w-[11rem]'],
			[page.getByText(row.facility_name, { exact: true }), row.facility_name, 'max-w-[10rem]'],
			[page.getByText(row.insurance_name, { exact: true }), row.insurance_name, 'max-w-[10rem]']
		] as const) {
			await expect.element(locator).toHaveAttribute('title', value);
			await expect.element(locator).toHaveClass('truncate', width);
			const element = locator.element();
			expect(getComputedStyle(element).textOverflow).toBe('ellipsis');
			expect(getComputedStyle(element).whiteSpace).toBe('nowrap');
			expect(element.scrollWidth).toBeGreaterThan(element.clientWidth);
		}

		const button = page.getByRole('button', {
			name: `Copy auth number ${row.auth_number}`,
			exact: true
		});
		await expect.element(button).toHaveAttribute('title', `${row.auth_number} — click to copy`);
		const text = button.getByText(row.auth_number, { exact: true });
		await expect.element(text).toHaveClass('truncate');
		expect(text.element().scrollWidth).toBeGreaterThan(text.element().clientWidth);
		expect(button.element().parentElement?.classList.contains('max-w-[10rem]')).toBe(true);
		expect(
			container
				.querySelector<HTMLTableRowElement>('tr[data-authorization-id="2"]')
				?.cells[3].textContent?.trim()
		).toBe('—');

		let copied = '';
		vi.spyOn(document, 'execCommand').mockImplementation(() => {
			const active = document.activeElement;
			if (!(active instanceof HTMLTextAreaElement)) return false;
			copied = active.value.slice(active.selectionStart, active.selectionEnd);
			return true;
		});
		await button.click();
		expect(copied).toBe(row.auth_number);
		expect(toastSuccess).toHaveBeenCalledWith('Auth number copied');
	});

	it('announces the active sort and requests the opposite or a new ascending sort', async () => {
		const onSort = vi.fn();
		render(AuthorizationTable, { authorizations: sampleRows, sort: 'patient', dir: 'asc', onSort });

		const patientHeader = page.getByRole('columnheader', { name: 'Patient', exact: true });
		await expect.element(patientHeader).toHaveAttribute('aria-sort', 'ascending');
		await page.getByRole('button', { name: 'Patient', exact: true }).click();
		expect(onSort).toHaveBeenLastCalledWith('patient', 'desc');
		await page.getByRole('button', { name: 'Start date', exact: true }).click();
		expect(onSort).toHaveBeenLastCalledWith('validity', 'asc');
		await expect
			.element(page.getByRole('columnheader', { name: 'Actions', exact: true }).getByRole('button'))
			.not.toBeInTheDocument();
	});

	it('announces descending on the Start date header under built-in sorting', async () => {
		const onSort = vi.fn();
		render(AuthorizationTable, { authorizations: sampleRows, sort: null, dir: 'asc', onSort });

		const startDateHeader = page.getByRole('columnheader', { name: 'Start date', exact: true });
		await expect.element(startDateHeader).toHaveAttribute('aria-sort', 'descending');
		await expect
			.element(page.getByRole('columnheader', { name: 'Patient', exact: true }))
			.not.toHaveAttribute('aria-sort');

		await page.getByRole('button', { name: 'Start date', exact: true }).click();
		expect(onSort).toHaveBeenLastCalledWith('validity', 'asc');
	});

	it('omits Member ID, keeps Facility and Insurance separate, uses compact row styling, single badge, and kebab actions', async () => {
		const renewed = {
			...sampleRows[2],
			id: 4,
			patient_last_name: 'Renewed',
			is_overdue: false,
			progress: 'received' as const,
			renewal_received_at: '2026-12-04T10:00:00Z'
		};
		const { container } = render(AuthorizationTable, {
			authorizations: [...sampleRows, renewed],
			effectivePermissions: {
				'authorization.read': true,
				'patient.read': true,
				'insurance.read': true,
				'authorization.update': true,
				'authorization.delete': true
			}
		});

		const headers = Array.from(container.querySelectorAll('thead th')).map((th) =>
			th.textContent?.trim()
		);
		expect(headers).toEqual([
			'Patient',
			'Facility',
			'Insurance',
			'Auth #',
			'Qty',
			'Start date',
			'Renew on',
			'Status',
			'Actions'
		]);
		for (const th of container.querySelectorAll('thead th')) {
			expect(th.className).toContain('py-2');
		}
		for (const td of container.querySelectorAll('tbody td')) {
			expect(td.className).toContain('py-2');
			expect(td.className).toContain('align-middle');
		}

		await expect.element(page.getByText('Doe, Jane')).toBeVisible();
		await expect
			.element(page.getByText('Regional Comprehensive Outpatient Dialysis Facility North Wing'))
			.toBeVisible();
		await expect
			.element(page.getByText('Blue Cross Blue Shield Advantage Medicare Supplement Plan'))
			.toBeVisible();
		await expect.element(page.getByText('0042-AUTH')).toBeVisible();
		await expect.element(page.getByText('MEM-9001')).not.toBeInTheDocument();
		await expect.element(page.getByText('Archived patient')).toBeVisible();

		// Single badge per row + future-start secondary text + overdue via red date only
		const badges = Array.from(
			container.querySelectorAll('[data-testid="authorization-status-badge"]')
		).map((el) => el.textContent?.trim());
		expect(badges).toEqual(['Active', 'Expired', 'Active', 'Active']);
		await expect.element(page.getByText('Starts 01/15/2027')).toBeVisible();
		await expect.element(page.getByText('Overdue', { exact: true })).not.toBeInTheDocument();
		await expect.element(page.getByTestId('renewal-progress-badge')).not.toBeInTheDocument();

		const overdueRow = container.querySelector('tr[data-authorization-id="3"]') as HTMLElement;
		const overdueDateSpan = overdueRow.querySelector('span.text-red-700');
		expect(overdueDateSpan?.textContent?.trim()).toBe('12/01/2026');

		const renewedRow = container.querySelector('tr[data-authorization-id="4"]') as HTMLElement;
		expect(renewedRow.textContent).toContain('12/01/2026');
		expect(renewedRow.querySelector('span.text-red-700')).toBeNull();

		// No separate View/Edit buttons outside kebab menu
		await expect
			.element(page.getByRole('link', { name: 'View', exact: true }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('link', { name: 'Edit', exact: true }))
			.not.toBeInTheDocument();

		await page.getByRole('button', { name: 'Actions for Doe, Jane' }).click();
		await expect.element(page.getByRole('menuitem', { name: 'View', exact: true })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible();
		await expect.element(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
	});
});
