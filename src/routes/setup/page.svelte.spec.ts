import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { PageData } from './$types';

const mockEnhance = vi.hoisted(() =>
	vi.fn(() => ({
		destroy() {}
	}))
);

vi.mock('$app/forms', () => ({
	enhance: mockEnhance
}));

vi.mock('sveltekit-superforms/client', async () => {
	const { readable, writable } = await import('svelte/store');
	return {
		superForm: <T extends { data: Record<string, unknown>; errors: Record<string, unknown> }>(
			initial: T
		) => ({
			form: writable(initial.data),
			errors: writable(initial.errors),
			delayed: readable(false),
			enhance: mockEnhance
		})
	};
});

import Page from './+page.svelte';

type SetupFixture = Pick<PageData, 'form'>;

function createPageData(errors: PageData['form']['errors'] = {}): PageData {
	const fixture: SetupFixture = {
		form: {
			id: 'setup-form',
			valid: false,
			posted: false,
			data: {
				username: '',
				email: '',
				password: '',
				confirmPassword: ''
			},
			errors
		}
	};
	return fixture as PageData;
}

function getInputByName(container: HTMLElement, name: string): HTMLInputElement {
	const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`);
	if (!input) {
		throw new Error(`Expected input[name="${name}"] to be rendered`);
	}
	return input;
}

describe('Setup page', () => {
	it('sets autofill attributes on all four fields and omits error ARIA when clean', async () => {
		const { container } = render(Page, { data: createPageData() });

		const usernameInput = getInputByName(container, 'username');
		const emailInput = getInputByName(container, 'email');
		const passwordInput = getInputByName(container, 'password');
		const confirmPasswordInput = getInputByName(container, 'confirmPassword');

		await expect.element(usernameInput).toHaveAttribute('autocomplete', 'username');
		await expect.element(emailInput).toHaveAttribute('autocomplete', 'email');
		await expect.element(passwordInput).toHaveAttribute('autocomplete', 'new-password');
		await expect.element(confirmPasswordInput).toHaveAttribute('autocomplete', 'new-password');

		for (const input of [usernameInput, emailInput, passwordInput, confirmPasswordInput]) {
			await expect.element(input).not.toHaveAttribute('aria-invalid');
			await expect.element(input).not.toHaveAttribute('aria-describedby');
		}
	});

	it('links a confirmPassword error without marking the password field invalid', async () => {
		const { container } = render(Page, {
			data: createPageData({
				confirmPassword: ['Passwords do not match']
			})
		});

		const passwordInput = getInputByName(container, 'password');
		const confirmPasswordInput = getInputByName(container, 'confirmPassword');
		const confirmError = container.querySelector<HTMLParagraphElement>(
			'#setup-confirm-password-error'
		);

		await expect.element(confirmPasswordInput).toHaveAttribute('aria-invalid', 'true');
		await expect
			.element(confirmPasswordInput)
			.toHaveAttribute('aria-describedby', 'setup-confirm-password-error');
		await expect.element(confirmError).toBeInTheDocument();
		await expect.element(confirmError).toHaveTextContent('Passwords do not match');
		await expect.element(confirmPasswordInput).toHaveAccessibleName('Confirm Password');
		await expect.element(confirmPasswordInput).not.toHaveAccessibleName(/Passwords do not match/);
		await expect
			.element(confirmPasswordInput)
			.toHaveAccessibleDescription('Passwords do not match');

		await expect.element(passwordInput).not.toHaveAttribute('aria-invalid');
		await expect.element(passwordInput).not.toHaveAttribute('aria-describedby');
	});

	it('links username, email, and password errors via aria-invalid and aria-describedby', async () => {
		const { container } = render(Page, {
			data: createPageData({
				username: ['Username must be at least 2 characters'],
				email: ['Please enter a valid email address'],
				password: ['Password must be at least 12 characters']
			})
		});

		const usernameInput = getInputByName(container, 'username');
		const emailInput = getInputByName(container, 'email');
		const passwordInput = getInputByName(container, 'password');
		const confirmPasswordInput = getInputByName(container, 'confirmPassword');

		const usernameError = container.querySelector<HTMLParagraphElement>('#setup-username-error');
		const emailError = container.querySelector<HTMLParagraphElement>('#setup-email-error');
		const passwordError = container.querySelector<HTMLParagraphElement>('#setup-password-error');

		await expect.element(usernameInput).toHaveAttribute('aria-invalid', 'true');
		await expect.element(usernameInput).toHaveAttribute('aria-describedby', 'setup-username-error');
		await expect.element(usernameError).toBeInTheDocument();
		await expect.element(usernameError).toHaveTextContent('Username must be at least 2 characters');
		await expect.element(usernameInput).toHaveAccessibleName('Username');
		await expect
			.element(usernameInput)
			.toHaveAccessibleDescription('Username must be at least 2 characters');

		await expect.element(emailInput).toHaveAttribute('aria-invalid', 'true');
		await expect.element(emailInput).toHaveAttribute('aria-describedby', 'setup-email-error');
		await expect.element(emailError).toBeInTheDocument();
		await expect.element(emailError).toHaveTextContent('Please enter a valid email address');
		await expect.element(emailInput).toHaveAccessibleName('Email');
		await expect
			.element(emailInput)
			.toHaveAccessibleDescription('Please enter a valid email address');

		await expect.element(passwordInput).toHaveAttribute('aria-invalid', 'true');
		await expect.element(passwordInput).toHaveAttribute('aria-describedby', 'setup-password-error');
		await expect.element(passwordError).toBeInTheDocument();
		await expect
			.element(passwordError)
			.toHaveTextContent('Password must be at least 12 characters');
		await expect.element(passwordInput).toHaveAccessibleName('Password');
		await expect
			.element(passwordInput)
			.toHaveAccessibleDescription('Password must be at least 12 characters');

		await expect.element(confirmPasswordInput).not.toHaveAttribute('aria-invalid');
		await expect.element(confirmPasswordInput).not.toHaveAttribute('aria-describedby');
	});
});
