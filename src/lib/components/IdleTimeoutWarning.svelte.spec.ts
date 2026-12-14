import { page } from 'vitest/browser';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'vitest-browser-svelte';
import IdleTimeoutWarning from './IdleTimeoutWarning.svelte';

// Mock SvelteKit modules
vi.mock('$app/forms', () => ({
	enhance: () => () => {}
}));

describe('IdleTimeoutWarning.svelte', () => {
	let requestSubmitSpy: ReturnType<typeof vi.spyOn> | null = null;

	function spyOnHiddenSignOutForm() {
		const form = document.getElementById('idle-signout-form') as HTMLFormElement | null;
		expect(form).not.toBeNull();
		requestSubmitSpy = vi.spyOn(form!, 'requestSubmit').mockImplementation(() => {});
		return requestSubmitSpy;
	}

	beforeEach(() => {
		localStorage.clear();
		vi.useFakeTimers();
	});

	afterEach(() => {
		requestSubmitSpy?.mockRestore();
		requestSubmitSpy = null;
		vi.useRealTimers();
	});

	it('does not show warning initially', async () => {
		render(IdleTimeoutWarning);

		await expect.element(page.getByText('Session Expiring')).not.toBeInTheDocument();
	});

	it('renders hidden signout form', async () => {
		render(IdleTimeoutWarning);

		const form = document.getElementById('idle-signout-form');
		expect(form).not.toBeNull();
		expect(form?.getAttribute('action')).toBe('/signout');
	});

	it('shows warning after idle timeout minus warning period', async () => {
		render(IdleTimeoutWarning);

		// Default 15 min timeout, 2 min warning → warning at 13 min
		vi.advanceTimersByTime(13 * 60 * 1000 + 100);

		await expect.element(page.getByText('Session Expiring')).toBeInTheDocument();
	});

	it('respects custom timeoutMinutes prop', async () => {
		render(IdleTimeoutWarning, { props: { timeoutMinutes: 10 } });

		// 10 min timeout - 2 min warning = 8 min
		vi.advanceTimersByTime(8 * 60 * 1000 + 100);

		await expect.element(page.getByText('Session Expiring')).toBeInTheDocument();
	});

	it('does not show warning before custom timeout threshold', async () => {
		render(IdleTimeoutWarning, { props: { timeoutMinutes: 10 } });

		// 7 min is before the 8 min warning threshold
		vi.advanceTimersByTime(7 * 60 * 1000);

		await expect.element(page.getByText('Session Expiring')).not.toBeInTheDocument();
	});

	it('shows Continue Session button in warning dialog', async () => {
		render(IdleTimeoutWarning);

		vi.advanceTimersByTime(13 * 60 * 1000 + 100);

		await expect.element(page.getByText('Continue Session')).toBeInTheDocument();
	});

	it('shows Sign Out Now button in warning dialog', async () => {
		render(IdleTimeoutWarning);

		vi.advanceTimersByTime(13 * 60 * 1000 + 100);

		await expect.element(page.getByText('Sign Out Now')).toBeInTheDocument();
	});

	it('sets last activity in localStorage', async () => {
		render(IdleTimeoutWarning);

		const storedVal = localStorage.getItem('denials_tracker_last_activity');
		expect(storedVal).not.toBeNull();
	});

	it('hides warning after Continue Session is clicked', async () => {
		render(IdleTimeoutWarning);

		// Trigger warning
		vi.advanceTimersByTime(13 * 60 * 1000 + 100);

		await expect.element(page.getByText('Session Expiring')).toBeInTheDocument();

		// Click Continue Session
		await page.getByText('Continue Session').click();

		await expect.element(page.getByText('Session Expiring')).not.toBeInTheDocument();
	});

	it('caps warning to 30 seconds and submits once at 60 seconds for a 1-minute session', async () => {
		render(IdleTimeoutWarning, { props: { timeoutMinutes: 1 } });
		const requestSubmit = spyOnHiddenSignOutForm();

		await expect.element(page.getByText('Session Expiring')).not.toBeInTheDocument();

		vi.advanceTimersByTime(29_999);
		await expect.element(page.getByText('Session Expiring')).not.toBeInTheDocument();

		vi.advanceTimersByTime(1);
		await expect.element(page.getByText('Session Expiring')).toBeInTheDocument();
		await expect
			.element(page.getByText('Your session will expire in 30 seconds due to inactivity.'))
			.toBeInTheDocument();

		vi.advanceTimersByTime(29_999);
		expect(requestSubmit).toHaveBeenCalledTimes(0);

		vi.advanceTimersByTime(1);
		expect(requestSubmit).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(1000);
		expect(requestSubmit).toHaveBeenCalledTimes(1);
	});

	it('caps warning to 60 seconds for a 2-minute session', async () => {
		render(IdleTimeoutWarning, { props: { timeoutMinutes: 2 } });
		spyOnHiddenSignOutForm();

		vi.advanceTimersByTime(59_999);
		await expect.element(page.getByText('Session Expiring')).not.toBeInTheDocument();

		vi.advanceTimersByTime(1);
		await expect.element(page.getByText('Session Expiring')).toBeInTheDocument();
		await expect
			.element(page.getByText('Your session will expire in 60 seconds due to inactivity.'))
			.toBeInTheDocument();
	});

	it('derives the warning countdown from the deadline after a clock jump', async () => {
		render(IdleTimeoutWarning, { props: { timeoutMinutes: 1 } });
		spyOnHiddenSignOutForm();

		vi.advanceTimersByTime(30_000);
		await expect
			.element(page.getByText('Your session will expire in 30 seconds due to inactivity.'))
			.toBeInTheDocument();

		vi.setSystemTime(Date.now() + 10_000);
		vi.advanceTimersByTime(1000);

		await expect
			.element(page.getByText('Your session will expire in 19 seconds due to inactivity.'))
			.toBeInTheDocument();
	});

	it('resets the deadline cleanly when Continue Session is clicked during a 1-minute warning', async () => {
		render(IdleTimeoutWarning, { props: { timeoutMinutes: 1 } });
		const requestSubmit = spyOnHiddenSignOutForm();

		vi.advanceTimersByTime(30_000);
		await expect.element(page.getByText('Session Expiring')).toBeInTheDocument();

		vi.advanceTimersByTime(10_000);
		await page.getByText('Continue Session').click();
		await expect.element(page.getByText('Session Expiring')).not.toBeInTheDocument();

		vi.advanceTimersByTime(20_000);
		expect(requestSubmit).toHaveBeenCalledTimes(0);
		await expect.element(page.getByText('Session Expiring')).not.toBeInTheDocument();

		vi.advanceTimersByTime(10_000);
		await expect.element(page.getByText('Session Expiring')).toBeInTheDocument();
		await expect
			.element(page.getByText('Your session will expire in 30 seconds due to inactivity.'))
			.toBeInTheDocument();

		vi.advanceTimersByTime(30_000);
		expect(requestSubmit).toHaveBeenCalledTimes(1);
	});
});
