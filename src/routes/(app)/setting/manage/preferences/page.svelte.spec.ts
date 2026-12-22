import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../../layout.css';
import { BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW } from '$lib/authorization/defaultView';
import { BUILT_IN_REPORT_DEFAULT_VIEW } from '$lib/report/defaultView';

type EnhanceSubmitFn = (input: {
	action: URL;
	formElement: HTMLFormElement;
	formData: FormData;
}) =>
	| void
	| ((callbackInput: {
			result: { type: string; data?: Record<string, unknown> };
			update: (options?: { reset?: boolean }) => Promise<void>;
	  }) => Promise<void>);

const { enhanceHandlers, nextEnhanceResult, mockToastSuccess, mockToastError } = vi.hoisted(() => ({
	enhanceHandlers: new Map<string, { deferred?: () => Promise<void> }>(),
	nextEnhanceResult: {
		current: { type: 'success', data: { success: true, section: 'report' } } as {
			type: string;
			data?: Record<string, unknown>;
		},
		defer: false
	},
	mockToastSuccess: vi.fn(),
	mockToastError: vi.fn()
}));

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement, submitFn?: EnhanceSubmitFn) => {
		const handler = async (e: Event) => {
			e.preventDefault();
			const actionUrl = new URL(form.action || window.location.href, window.location.href);
			const cb = submitFn?.({
				action: actionUrl,
				formElement: form,
				formData: new FormData(form)
			});
			if (typeof cb === 'function') {
				const runCallback = async () => {
					await cb({
						result: nextEnhanceResult.current,
						update: async () => {}
					});
				};
				if (nextEnhanceResult.defer) {
					enhanceHandlers.set(form.getAttribute('action') ?? '', { deferred: runCallback });
				} else {
					await runCallback();
				}
			}
		};
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));
vi.mock('$lib/toast', () => ({
	toastSuccess: (...args: unknown[]) => mockToastSuccess(...args),
	toastError: (...args: unknown[]) => mockToastError(...args)
}));

import ManagePreferencesPage from './+page.svelte';

function makeAuthDefault(overrides: Record<string, unknown> = {}) {
	return {
		available: true,
		effectiveView: { ...BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW },
		effectiveSource: 'builtin' as const,
		hasPersonalOverride: false,
		personalInvalid: false,
		systemInvalid: false,
		facilities: [{ id: 1, name: 'North Dialysis' }],
		insurances: [{ id: 10, name: 'Blue Cross' }],
		optionsLoadError: null,
		...overrides
	};
}

function makeReportDefault(overrides: Record<string, unknown> = {}) {
	return {
		available: true,
		effectiveView: { ...BUILT_IN_REPORT_DEFAULT_VIEW },
		effectiveSource: 'builtin' as const,
		hasPersonalOverride: false,
		personalInvalid: false,
		systemInvalid: false,
		insurances: {
			permissionGranted: true,
			loadError: null,
			options: [{ id: 10, name: 'Blue Cross' }]
		},
		labels: {
			permissionGranted: true,
			loadError: null,
			options: [{ id: 20, name: 'Urgent', bgColor: '#fee2e2', txtColor: '#991b1b' }]
		},
		...overrides
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	enhanceHandlers.clear();
	nextEnhanceResult.defer = false;
	nextEnhanceResult.current = { type: 'success', data: { success: true, section: 'report' } };
});

describe('/setting/manage/preferences +page.svelte', () => {
	it.each([
		[
			{ hasPersonalOverride: true, personalInvalid: true, personalInvalidReason: 'legacy_status' },
			/personal default uses a removed status/i
		],
		[
			{ systemInvalid: true, systemInvalidReason: 'legacy_status' },
			/system default uses a removed status/i
		]
	])(
		'explains the built-in fallback for a removed authorization status',
		async (overrides, copy) => {
			render(ManagePreferencesPage, {
				data: {
					userPreferences: [],
					systemPreferences: [],
					authorizationDefaultView: makeAuthDefault(overrides),
					reportDefaultView: null
				} as any
			});

			const card = page.getByTestId('authorizations-default-view-card');
			await expect.element(card.getByText(copy)).toBeVisible();
			await expect
				.element(card.getByRole('combobox', { name: 'Status', exact: true }))
				.toHaveValue('');
			await expect.element(card.getByRole('button', { name: /save/i })).toBeEnabled();
			if ('hasPersonalOverride' in overrides && overrides.hasPersonalOverride) {
				await expect.element(card.getByRole('button', { name: /remove/i })).toBeEnabled();
			}
		}
	);

	it('renders Default views heading with both Authorizations and Report cards and the default sort label', async () => {
		render(ManagePreferencesPage, {
			data: {
				userPreferences: [],
				systemPreferences: [],
				authorizationDefaultView: makeAuthDefault(),
				reportDefaultView: makeReportDefault()
			} as any
		});

		await expect.element(page.getByRole('heading', { name: 'Default views' })).toBeVisible();
		await expect.element(page.getByTestId('authorizations-default-view-card')).toBeVisible();
		await expect.element(page.getByTestId('report-default-view-card')).toBeVisible();

		const reportCard = page.getByTestId('report-default-view-card');
		await expect
			.element(reportCard.getByRole('option', { name: 'Default (follows date mode)' }))
			.toBeInTheDocument();
	});

	it('renders Authorizations or Report card in isolation when only one permission is granted', async () => {
		const { unmount } = render(ManagePreferencesPage, {
			data: {
				userPreferences: [],
				systemPreferences: [],
				authorizationDefaultView: makeAuthDefault(),
				reportDefaultView: null
			} as any
		});

		await expect.element(page.getByTestId('authorizations-default-view-card')).toBeVisible();
		await expect.element(page.getByTestId('report-default-view-card')).not.toBeInTheDocument();
		unmount();

		render(ManagePreferencesPage, {
			data: {
				userPreferences: [],
				systemPreferences: [],
				authorizationDefaultView: null,
				reportDefaultView: makeReportDefault()
			} as any
		});

		await expect.element(page.getByTestId('report-default-view-card')).toBeVisible();
		await expect
			.element(page.getByTestId('authorizations-default-view-card'))
			.not.toBeInTheDocument();
	});

	it('enforces the last-column guard and preserves hidden input for the final remaining column', async () => {
		render(ManagePreferencesPage, {
			data: {
				userPreferences: [],
				systemPreferences: [],
				authorizationDefaultView: null,
				reportDefaultView: makeReportDefault({
					effectiveView: {
						...BUILT_IN_REPORT_DEFAULT_VIEW,
						columns: { preset: null, visible: ['patient'] }
					}
				})
			} as any
		});

		const reportCard = page.getByTestId('report-default-view-card');
		const patientCheckbox = reportCard.getByRole('checkbox', { name: 'Patient' });
		await expect.element(patientCheckbox).toBeChecked();
		await expect.element(patientCheckbox).toBeDisabled();

		const hiddenCol = document.querySelector(
			'[data-testid="report-default-view-card"] input[type="hidden"][name="visibleCols"]'
		) as HTMLInputElement | null;
		expect(hiddenCol?.value).toBe('patient');
	});

	it('resets changes without writing, scopes feedback and pending state per section, and retains drafts in the other card', async () => {
		render(ManagePreferencesPage, {
			data: {
				userPreferences: [],
				systemPreferences: [],
				authorizationDefaultView: makeAuthDefault(),
				reportDefaultView: makeReportDefault()
			} as any
		});

		const authCard = page.getByTestId('authorizations-default-view-card');
		const reportCard = page.getByTestId('report-default-view-card');

		// Edit Auth draft (unsaved)
		await authCard.getByLabelText('Records').selectOptions('open');
		await expect.element(authCard.getByLabelText('Records')).toHaveValue('open');

		// Edit Report draft and reset it without writing
		const dateModeSelect = reportCard.getByLabelText(/^Date mode/);
		await dateModeSelect.selectOptions('service');
		await expect.element(dateModeSelect).toHaveValue('service');
		await reportCard.getByRole('button', { name: 'Reset changes' }).click();
		await expect.element(dateModeSelect).toHaveValue('lastNote');

		// Edit Report draft again and submit with deferred pending state
		await dateModeSelect.selectOptions('service');
		nextEnhanceResult.defer = true;
		nextEnhanceResult.current = {
			type: 'failure',
			data: { error: 'Status "Closed" requires "Include closed" to be enabled.', section: 'report' }
		};
		await reportCard.getByRole('button', { name: 'Save' }).click();

		// Report card shows pending state while Auth card stays enabled
		await expect.element(reportCard.getByRole('button', { name: 'Saving...' })).toBeDisabled();
		await expect.element(authCard.getByRole('button', { name: 'Save' })).toBeEnabled();

		// Resolve Report failure
		await enhanceHandlers.get('?/saveReportDefaultView')?.deferred?.();

		await expect
			.element(page.getByTestId('report-default-view-card-feedback'))
			.toHaveTextContent(/Include closed/i);
		await expect
			.element(page.getByTestId('authorizations-default-view-card-feedback'))
			.not.toBeInTheDocument();

		// Auth unsaved draft survived intact!
		await expect.element(authCard.getByLabelText('Records')).toHaveValue('open');
	});

	it('keeps access-limited selected catalog IDs retained and removable when report.read user lacks catalog permissions', async () => {
		render(ManagePreferencesPage, {
			data: {
				userPreferences: [],
				systemPreferences: [],
				authorizationDefaultView: null,
				reportDefaultView: makeReportDefault({
					effectiveView: {
						...BUILT_IN_REPORT_DEFAULT_VIEW,
						insuranceIds: [42],
						labelIds: [99]
					},
					insurances: { permissionGranted: false, loadError: null, options: [] },
					labels: { permissionGranted: false, loadError: null, options: [] }
				})
			} as any
		});

		await expect.element(page.getByTestId('report-pref-insurances-limited')).toBeVisible();
		await expect.element(page.getByTestId('report-pref-labels-limited')).toBeVisible();
		await expect
			.element(page.getByTestId('report-pref-insurance-chips'))
			.toHaveTextContent('Insurance #42 (access limited)');
		await expect
			.element(page.getByTestId('report-pref-label-chips'))
			.toHaveTextContent('Label #99 (access limited)');

		// Remove insurance chip
		await page.getByRole('button', { name: 'Remove Insurance #42 (access limited)' }).click();
		await expect.element(page.getByTestId('report-pref-insurance-chips')).not.toBeInTheDocument();
		// Label #99 still retained in hidden input
		const remainingLabel = document.querySelector(
			'[data-testid="report-default-view-card"] input[type="hidden"][name="labelIds"]'
		) as HTMLInputElement | null;
		expect(remainingLabel?.value).toBe('99');
	});
});
