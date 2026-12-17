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

		render(PatientPicker, {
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

		await page.getByRole('option', { name: /Doe, Jane/ }).click();
		await expect.element(page.getByTestId('selected-patient-summary')).toBeVisible();
		await expect.element(page.getByText('Doe, Jane')).toBeVisible();

		await page.getByRole('button', { name: 'Change patient' }).click();
		await expect.element(page.getByPlaceholder('Last name')).toBeVisible();
	});

	it('expands inline patient creation with exactly first name, last name, and DOB when permitted', async () => {
		const { container } = render(PatientPicker, {
			canCreatePatient: true,
			onSearch: vi.fn()
		});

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
	});
});
