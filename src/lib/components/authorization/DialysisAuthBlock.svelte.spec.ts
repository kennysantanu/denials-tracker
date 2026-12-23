import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import DialysisAuthBlock from './DialysisAuthBlock.svelte';

describe('DialysisAuthBlock.svelte', () => {
	it('renders Name, Facility, Insurance, and Start/End/Units/Auth#/Renewal status columns preserving leading zeros and multiple rows', async () => {
		render(DialysisAuthBlock, {
			block: {
				key: 'overdue:10:1:2',
				patientId: 10,
				patientName: 'Doe, Jane',
				facilityId: 1,
				facilityName: 'Very Long Community Dialysis Treatment Center North Campus',
				insuranceId: 2,
				insuranceName: 'Regional Comprehensive Healthcare Plan Advantage Plus',
				rows: [
					{
						id: 101,
						startDate: '2026-10-01',
						endDate: '2026-11-30',
						units: 36,
						authNumber: '000012345',
						renewalStatus: 'renewed'
					},
					{
						id: 102,
						startDate: null,
						endDate: null,
						units: null,
						authNumber: null,
						renewalStatus: 'not_requested'
					}
				]
			}
		});

		await expect.element(page.getByTestId('print-patient-name')).toHaveTextContent('Doe, Jane');
		await expect
			.element(page.getByTestId('print-facility-name'))
			.toHaveTextContent('Very Long Community Dialysis Treatment Center North Campus');
		await expect
			.element(page.getByTestId('print-insurance-name'))
			.toHaveTextContent('Regional Comprehensive Healthcare Plan Advantage Plus');

		await expect.element(page.getByRole('columnheader', { name: 'Start' })).toBeVisible();
		await expect.element(page.getByRole('columnheader', { name: 'End' })).toBeVisible();
		await expect.element(page.getByRole('columnheader', { name: 'Units' })).toBeVisible();
		await expect.element(page.getByRole('columnheader', { name: 'Auth#' })).toBeVisible();

		await expect.element(page.getByText('10/01/2026')).toBeVisible();
		await expect.element(page.getByText('11/30/2026')).toBeVisible();
		await expect.element(page.getByText('000012345')).toBeVisible();
		await expect.element(page.getByRole('columnheader', { name: 'Renewal status' })).toBeVisible();
		await expect.element(page.getByText('Renewed', { exact: true })).toBeVisible();
		const incompleteRow = page.getByRole('row', { name: /Not requested/ });
		await expect.element(incompleteRow).toHaveTextContent('Not requested');
		await expect.element(incompleteRow).toBeVisible();
		expect(
			Array.from(incompleteRow.element().querySelectorAll('td')).map((cell) =>
				cell.textContent?.trim()
			)
		).toEqual(['—', '—', '—', '—', 'Not requested']);

		// Excluded fields must not appear
		await expect.element(page.getByText(/Member ID/i)).not.toBeInTheDocument();
		await expect.element(page.getByText(/DOB|Date of Birth/i)).not.toBeInTheDocument();
		await expect.element(page.getByText(/Request method/i)).not.toBeInTheDocument();
		await expect.element(page.getByText(/Notes/i)).not.toBeInTheDocument();
	});
});
