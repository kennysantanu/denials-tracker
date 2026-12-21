import { page, userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import type { TrackerUiFilters } from '$lib/authorization/filters';
import AuthorizationFilters from './AuthorizationFilters.svelte';

const baseFilters: TrackerUiFilters = {
	sort: null,
	dir: 'asc',
	search: '',
	patientId: null,
	facilityId: null,
	insuranceId: null,
	closed: 'all',
	status: null,
	progress: null,
	overdue: false,
	window: '',
	renewFrom: '',
	renewTo: '',
	page: 1,
	pageSize: 25
};

const facilities = [
	{ id: 1, name: 'North Dialysis Center', created_at: '2026-01-01', updated_at: '2026-01-01' },
	{ id: 2, name: 'South Kidney Clinic', created_at: '2026-01-01', updated_at: '2026-01-01' }
];
const insurances = [
	{ id: 10, name: 'Blue Cross Blue Shield' },
	{ id: 11, name: 'Medicare Part B' }
];

describe('AuthorizationFilters.svelte', () => {
	it('applies search, dropdown filters, and preset renewal windows at page 1', async () => {
		const onApply = vi.fn();
		const onClear = vi.fn();
		render(AuthorizationFilters, {
			filters: baseFilters,
			facilities,
			insurances,
			onApply,
			onClear
		});

		await page.getByPlaceholder('Patient name, auth #, or member ID').fill('Smith');
		const toggle = page.getByTestId('authorization-advanced-filters-toggle');
		const panel = page.getByTestId('authorization-advanced-filters-panel');
		await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
		await expect.element(panel).not.toBeVisible();
		await userEvent.keyboard('{Enter}');
		expect(onApply).toHaveBeenCalledWith(
			expect.objectContaining({ search: 'Smith', page: 1, closed: 'all' })
		);

		await toggle.click();
		await expect.element(panel).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Apply', exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Overdue', exact: true }).click();
		expect(onApply).toHaveBeenLastCalledWith(
			expect.objectContaining({ window: 'overdue', overdue: true, closed: 'open', page: 1 })
		);

		await page.getByRole('button', { name: 'This month', exact: true }).click();
		expect(onApply).toHaveBeenLastCalledWith(
			expect.objectContaining({ window: 'this_month', overdue: false, page: 1 })
		);
	});

	it('validates reversed custom renewal date ranges before applying', async () => {
		const onApply = vi.fn();
		render(AuthorizationFilters, {
			filters: { ...baseFilters, window: 'custom' },
			facilities,
			insurances,
			onApply,
			onClear: vi.fn()
		});

		await page.getByLabelText('Renew from (inclusive)').fill('2026-12-31');
		await page.getByLabelText('Renew through (inclusive)').fill('2026-12-01');
		await page.getByRole('button', { name: 'Apply', exact: true }).click();

		await expect
			.element(page.getByText('Renew through date must be on or after renew from date.'))
			.toBeVisible();
		expect(onApply).not.toHaveBeenCalled();
	});

	it('preserves patientId, pageSize, and renewal preset in the GET form and counts Overdue once', async () => {
		const onApply = vi.fn();
		const onClear = vi.fn();
		const { container } = render(AuthorizationFilters, {
			filters: {
				...baseFilters,
				patientId: 42,
				search: 'Doe',
				sort: 'qty',
				dir: 'desc',
				facilityId: 1,
				closed: 'open',
				window: 'overdue',
				overdue: true,
				page: 3,
				pageSize: 50
			},
			facilities,
			insurances,
			onApply,
			onClear
		});

		const toggle = page.getByTestId('authorization-advanced-filters-toggle');
		await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
		await expect.element(toggle).toHaveTextContent('More filters (2)');
		await expect.element(page.getByRole('button', { name: 'Clear filters' })).toBeVisible();
		expect(container.querySelector('input[type="hidden"][name="pageSize"]')?.getAttribute('value')).toBe(
			'50'
		);
		expect(container.querySelector('input[type="hidden"][name="overdue"]')?.getAttribute('value')).toBe(
			'1'
		);
		await toggle.click();
		await page.getByRole('button', { name: 'Apply', exact: true }).click();
		expect(onApply).toHaveBeenCalledWith(
			expect.objectContaining({
				patientId: 42,
				facilityId: 1,
				sort: 'qty',
				dir: 'desc',
				pageSize: 50,
				page: 1
			})
		);
		await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
	});
});
