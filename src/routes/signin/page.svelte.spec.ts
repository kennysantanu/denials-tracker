import { page, userEvent } from 'vitest/browser';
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

type SignInFixture = Pick<PageData, 'form' | 'redirectTo'>;

function createPageData(errors: PageData['form']['errors'] = {}): PageData {
	const fixture: SignInFixture = {
		form: {
			id: 'signin-form',
			valid: false,
			posted: false,
			data: {
				email: '',
				password: ''
			},
			errors
		},
		redirectTo: '/record'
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

describe('Sign-in page', () => {
	it('sets autofill attributes, omits error ARIA when clean, and supports keyboard password visibility toggle in tab order', async () => {
		const { container } = render(Page, { data: createPageData() });

		const emailInput = getInputByName(container, 'email');
		const passwordInput = getInputByName(container, 'password');
		const toggleButton = page.getByRole('button', { name: 'Show password' });

		await expect.element(emailInput).toHaveAttribute('autocomplete', 'email');
		await expect.element(emailInput).not.toHaveAttribute('aria-invalid');
		await expect.element(emailInput).not.toHaveAttribute('aria-describedby');

		await expect.element(passwordInput).toHaveAttribute('autocomplete', 'current-password');
		await expect.element(passwordInput).toHaveAttribute('type', 'password');
		await expect.element(passwordInput).not.toHaveAttribute('aria-invalid');
		await expect.element(passwordInput).not.toHaveAttribute('aria-describedby');

		await expect.element(toggleButton).toHaveAttribute('type', 'button');
		await expect.element(toggleButton).not.toHaveAttribute('tabindex');
		await expect.element(toggleButton).toHaveAccessibleName('Show password');
		await expect.element(toggleButton).toHaveAttribute('aria-pressed', 'false');

		await page.getByRole('heading', { name: 'Denials Tracker' }).click();

		await userEvent.tab();
		await expect.element(emailInput).toHaveFocus();

		await userEvent.tab();
		await expect.element(passwordInput).toHaveFocus();

		await userEvent.tab();
		await expect.element(toggleButton).toHaveFocus();

		await userEvent.keyboard('{Enter}');
		await expect.element(passwordInput).toHaveAttribute('type', 'text');
		const hideButton = page.getByRole('button', { name: 'Hide password' });
		await expect.element(hideButton).toHaveAccessibleName('Hide password');
		await expect.element(hideButton).toHaveAttribute('aria-pressed', 'true');

		await userEvent.keyboard(' ');
		await expect.element(passwordInput).toHaveAttribute('type', 'password');
		await expect.element(toggleButton).toHaveAccessibleName('Show password');
		await expect.element(toggleButton).toHaveAttribute('aria-pressed', 'false');
	});

	it('links email and password validation errors via aria-invalid and aria-describedby', async () => {
		const { container } = render(Page, {
			data: createPageData({
				email: ['Enter a valid email address'],
				password: ['Password is required']
			})
		});

		const emailInput = getInputByName(container, 'email');
		const passwordInput = getInputByName(container, 'password');
		const emailError = container.querySelector<HTMLParagraphElement>('#signin-email-error');
		const passwordError = container.querySelector<HTMLParagraphElement>('#signin-password-error');

		await expect.element(emailInput).toHaveAttribute('aria-invalid', 'true');
		await expect.element(emailInput).toHaveAttribute('aria-describedby', 'signin-email-error');
		await expect.element(emailError).toBeInTheDocument();
		await expect.element(emailError).toHaveTextContent('Enter a valid email address');
		await expect.element(emailInput).toHaveAccessibleName('Email');
		await expect.element(emailInput).not.toHaveAccessibleName(/Enter a valid email address/);
		await expect.element(emailInput).toHaveAccessibleDescription('Enter a valid email address');

		await expect.element(passwordInput).toHaveAttribute('aria-invalid', 'true');
		await expect
			.element(passwordInput)
			.toHaveAttribute('aria-describedby', 'signin-password-error');
		await expect.element(passwordError).toBeInTheDocument();
		await expect.element(passwordError).toHaveTextContent('Password is required');
		await expect.element(passwordInput).toHaveAccessibleName('Password');
		await expect.element(passwordInput).not.toHaveAccessibleName(/Password is required/);
		await expect.element(passwordInput).toHaveAccessibleDescription('Password is required');
	});
});
