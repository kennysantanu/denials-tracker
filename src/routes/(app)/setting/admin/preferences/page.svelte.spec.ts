import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../../layout.css';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW
} from '$lib/authorization/defaultView';
import {
	REPORT_DEFAULT_VIEW_EXAMPLE_JSON,
	REPORT_DEFAULT_VIEW_PREFERENCE_NAME
} from '$lib/report/defaultView';

const { mockPageData, mockToastSuccess, mockToastError, submittedForms } = vi.hoisted(() => ({
	mockPageData: {
		effectivePermissions: {
			'system_preferences.read': true,
			'system_preferences.update': true
		} as Record<string, boolean>
	},
	mockToastSuccess: vi.fn(),
	mockToastError: vi.fn(),
	submittedForms: [] as Array<{ action: string; name: string | null; value: string | null }>
}));

vi.mock('$app/state', () => ({
	page: {
		get data() {
			return mockPageData;
		},
		url: new URL('http://localhost/setting/admin/preferences')
	}
}));

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => {
			e.preventDefault();
			const formData = new FormData(form);
			submittedForms.push({
				action: form.getAttribute('action') ?? '',
				name: formData.get('name') as string | null,
				value: formData.get('value') as string | null
			});
		};
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));

vi.mock('$lib/toast', () => ({
	toastSuccess: (...args: unknown[]) => mockToastSuccess(...args),
	toastError: (...args: unknown[]) => mockToastError(...args)
}));

import AdminPreferencesPage from './+page.svelte';

const AUTH_EXAMPLE_JSON = JSON.stringify(BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW, null, 2);

function makePageData(overrides: Record<string, unknown> = {}) {
	return {
		preferences: [
			{
				id: 12,
				name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
				data_type: 'json',
				value: null
			},
			{
				id: 19,
				name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
				data_type: 'json',
				value: '{"version":1}'
			}
		],
		structuredPreferenceNames: [
			AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
			REPORT_DEFAULT_VIEW_PREFERENCE_NAME
		],
		aiBaseUrl: '',
		aiModelName: '',
		idleTimeoutMinutes: 15,
		maxIdleTimeout: 30,
		aiChatSystemPrompt: '',
		aiReasoningEffort: 'low',
		...overrides
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	submittedForms.length = 0;
	mockPageData.effectivePermissions = {
		'system_preferences.read': true,
		'system_preferences.update': true
	};
});

describe('/setting/admin/preferences +page.svelte', () => {
	it('keeps legacy authorization JSON visible alongside the fallback explanation', async () => {
		const legacy = '{"version":1,"status":"expiring_soon"}';
		render(AdminPreferencesPage, {
			data: makePageData({
				legacyAuthorizationDefault: true,
				preferences: [
					{
						id: 12,
						name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
						data_type: 'json',
						value: legacy
					}
				]
			}) as any
		});
		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent(/uses a removed authorization status/);
		await expect
			.element(page.getByRole('textbox', { name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME }))
			.toHaveValue(legacy);
	});

	it('populates the structured preference textarea via Use example without clipboard APIs and keeps the example pre selectable', async () => {
		const hadOwnClipboard = Object.prototype.hasOwnProperty.call(navigator, 'clipboard');
		const ownDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
		Object.defineProperty(navigator, 'clipboard', {
			configurable: true,
			value: undefined
		});

		try {
			render(AdminPreferencesPage, { data: makePageData() as any });

			await expect
				.element(page.getByRole('button', { name: /copy example/i }))
				.not.toBeInTheDocument();

			const reportTextarea = document.getElementById('pref-19') as HTMLTextAreaElement;
			const authTextarea = document.getElementById('pref-12') as HTMLTextAreaElement;
			expect(reportTextarea.value).toBe('{"version":1}');
			expect(authTextarea.value).toBe('');

			const reportForm = reportTextarea.closest('form')!;
			const reportSummary = reportForm.querySelector('summary')!;
			reportSummary.click();

			const reportPre = reportForm.querySelector('pre')!;
			expect(reportPre.textContent).toBe(REPORT_DEFAULT_VIEW_EXAMPLE_JSON);
			expect(getComputedStyle(reportPre).userSelect).not.toBe('none');

			const reportUseExampleBtn = reportForm.querySelector(
				'details button[type="button"]'
			) as HTMLButtonElement;
			expect(reportUseExampleBtn.textContent?.trim()).toBe('Use example');
			reportUseExampleBtn.click();

			const reportField = page.getByLabelText(/report_default_view/);
			await expect.element(reportField).toHaveValue(REPORT_DEFAULT_VIEW_EXAMPLE_JSON);
			expect(authTextarea.value).toBe('');

			await reportField.fill('');
			await expect.element(reportField).toHaveValue('');
			reportUseExampleBtn.click();
			await expect.element(reportField).toHaveValue(REPORT_DEFAULT_VIEW_EXAMPLE_JSON);

			const authForm = authTextarea.closest('form')!;
			authForm.querySelector('summary')!.click();
			(authForm.querySelector('details button[type="button"]') as HTMLButtonElement).click();

			await expect
				.element(page.getByLabelText(/authorizations_default_view/))
				.toHaveValue(AUTH_EXAMPLE_JSON);

			(reportForm.querySelector('button[type="submit"]') as HTMLButtonElement).click();
			expect(submittedForms).toEqual([
				{
					action: '?/setPreference',
					name: REPORT_DEFAULT_VIEW_PREFERENCE_NAME,
					value: REPORT_DEFAULT_VIEW_EXAMPLE_JSON
				}
			]);
			expect(mockToastError).not.toHaveBeenCalled();
		} finally {
			if (hadOwnClipboard && ownDescriptor) {
				Object.defineProperty(navigator, 'clipboard', ownDescriptor);
			} else {
				delete (navigator as unknown as { clipboard?: unknown }).clipboard;
			}
		}
	});

	it('keeps the example pre visible and selectable while hiding Use example for read-only users', async () => {
		mockPageData.effectivePermissions = {
			'system_preferences.read': true,
			'system_preferences.update': false
		};

		render(AdminPreferencesPage, { data: makePageData() as any });

		await expect.element(page.getByRole('button', { name: 'Use example' })).not.toBeInTheDocument();

		const reportTextarea = document.getElementById('pref-19') as HTMLTextAreaElement;
		expect(reportTextarea.disabled).toBe(true);

		const reportForm = reportTextarea.closest('form')!;
		reportForm.querySelector('summary')!.click();
		const reportPre = reportForm.querySelector('pre')!;
		expect(reportPre.textContent).toBe(REPORT_DEFAULT_VIEW_EXAMPLE_JSON);
		expect(getComputedStyle(reportPre).userSelect).not.toBe('none');
	});

	it('omits legacy office wiki controls while keeping AI and session timeout settings', async () => {
		render(AdminPreferencesPage, { data: makePageData() as any });

		await expect.element(page.getByText('Office wiki (AI search)')).not.toBeInTheDocument();
		await expect.element(page.getByLabelText('Enable wiki search')).not.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Test wiki path' })).not.toBeInTheDocument();
		await expect.element(page.getByText('AI configuration')).toBeInTheDocument();
		await expect.element(page.getByText('Session timeout (HIPAA)')).toBeInTheDocument();
	});
});
