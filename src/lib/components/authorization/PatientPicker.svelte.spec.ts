import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import PatientPicker from './PatientPicker.svelte';

describe('PatientPicker.svelte', () => {
	it('searches active patients, lets staff select one, and allows changing selection', async () => {
		const onSearch = vi.fn().mockResolvedValue({
			patients: [{ id: 42, first_name: 'Jane', last_name: 'Doe', date_of_birth: '1980-05-01' }],
			truncated: false
		});

		const { container } = render(PatientPicker, {
			canCreatePatient: false,
			onSearch
		});

		await expect
			.element(page.getByRole('button', { name: 'Create patient' }))
			.not.toBeInTheDocument();

		await page.getByPlaceholder('Last name').fill('Doe');
		await page.getByRole('button', { name: 'Find patient' }).click();

		expect(onSearch).toHaveBeenCalledWith({
			first_name: '',
			last_name: 'Doe',
			date_of_birth: ''
		});

		// Results use semantic list + plain buttons rather than listbox/option without arrow keys
		expect(container.querySelector('[role="listbox"]')).toBeNull();
		expect(container.querySelector('[role="option"]')).toBeNull();
		await expect
			.element(page.getByRole('list', { name: 'Matching active patients' }))
			.toBeVisible();

		await page.getByRole('button', { name: /Doe, Jane/ }).click();
		await expect.element(page.getByTestId('selected-patient-summary')).toBeVisible();
		await expect.element(page.getByText('Doe, Jane')).toBeVisible();

		await page.getByRole('button', { name: 'Change patient' }).click();
		await expect.element(page.getByPlaceholder('Last name')).toBeVisible();
	});

	it('offers inline patient creation only after a meaningful search shows possible matches and renders exactly first name, last name, and DOB', async () => {
		const onSearch = vi.fn().mockResolvedValue({
			patients: [
				{ id: 99, first_name: 'Janet', last_name: 'Newperson', date_of_birth: '1979-02-02' }
			],
			truncated: false
		});

		const { container } = render(PatientPicker, {
			canCreatePatient: true,
			onSearch
		});

		// Not offered before any search
		await expect
			.element(page.getByRole('button', { name: 'Create patient' }))
			.not.toBeInTheDocument();

		// Non-meaningful search (<2 chars) fails validation and still does not offer Create patient
		await page.getByPlaceholder('Last name').fill('N');
		await page.getByRole('button', { name: 'Find patient' }).click();
		expect(onSearch).not.toHaveBeenCalled();
		await expect
			.element(
				page.getByText('Enter at least 2 characters of a name or a date of birth to search.')
			)
			.toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Create patient' }))
			.not.toBeInTheDocument();

		// Meaningful search displays possible matches first, then offers Create patient
		await page.getByPlaceholder('Last name').fill('Newperson');
		await page.getByRole('button', { name: 'Find patient' }).click();
		expect(onSearch).toHaveBeenCalledWith({
			first_name: '',
			last_name: 'Newperson',
			date_of_birth: ''
		});

		await expect.element(page.getByRole('button', { name: /Newperson, Janet/ })).toBeVisible();
		await page.getByRole('button', { name: 'Create patient' }).click();
		await expect.element(page.getByTestId('inline-create-patient-section')).toBeVisible();

		const inputs = Array.from(
			container.querySelectorAll('[data-testid="inline-create-patient-section"] input')
		).map((el) => el.getAttribute('name'));
		expect(inputs).toEqual([
			'new_patient.first_name',
			'new_patient.last_name',
			'new_patient.date_of_birth'
		]);
		await expect
			.element(page.getByTestId('inline-create-patient-section').getByLabelText(/Last name/))
			.toHaveValue('Newperson');
	});
});
