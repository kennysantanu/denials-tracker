import { page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../layout.css';

const { mockPageData } = vi.hoisted(() => ({
	mockPageData: {
		effectivePermissions: {
			'authorization.read': true,
			'authorization.update': true,
			'patient.read': true,
			'insurance.read': true,
			'knowledge.read': true
		} as Record<string, boolean>
	}
}));

vi.mock('$app/state', () => ({
	page: {
		get data() {
			return mockPageData;
		},
		url: new URL('http://localhost/authorizations/42'),
		state: {}
	}
}));

vi.mock('$app/navigation', () => ({
	afterNavigate: vi.fn(),
	invalidateAll: vi.fn().mockResolvedValue(undefined),
	replaceState: vi.fn()
}));

vi.mock('$app/forms', () => ({
	deserialize: vi.fn(),
	enhance: (form: HTMLFormElement) => {
		const handler = (e: Event) => e.preventDefault();
		form.addEventListener('submit', handler);
		return { destroy: () => form.removeEventListener('submit', handler) };
	}
}));

vi.mock('$lib/toast', () => ({
	toastSuccess: vi.fn(),
	toastError: vi.fn()
}));

import AuthorizationDetailPage from './+page.svelte';

const baseAuthorization = {
	id: 42,
	patient_id: 10,
	patient_first_name: 'Jane',
	patient_last_name: 'Doe',
	patient_is_active: true,
	facility_id: 1,
	facility_name: 'North Dialysis',
	insurance_id: 2,
	insurance_name: 'Blue Cross',
	auth_number: '00123',
	member_id: 'MEM-9',
	qty: 36,
	start_date: '2026-12-01',
	end_date: '2027-02-28',
	renew_on: '2027-02-10',
	request_method: 'Online',
	notes: 'Status: <pending>\n\n\n    #1 *star* _under_\nSee [[Prior Authorization]] and [[Missing Page]].',
	is_closed: true,
	renewal_requested_at: null,
	renewal_received_at: null,
	created_at: '2026-12-01T00:00:00Z',
	updated_at: '2026-12-16T21:40:12.123456+00:00',
	status: 'closed',
	progress: 'not_requested',
	starts_in_future: false,
	is_overdue: false
};

beforeEach(() => {
	mockPageData.effectivePermissions = {
		'authorization.read': true,
		'authorization.update': true,
		'patient.read': true,
		'insurance.read': true,
		'knowledge.read': true
	};
});

describe('/authorizations/[authorizationId] +page.svelte', () => {
	it('renders plain-text authorization notes preserving whitespace and special characters while linking resolved [[Title]] tokens', async () => {
		const fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						suggestions: [
							{
								title: 'Prior Authorization',
								slug: 'prior-authorization',
								path: '/knowledge/prior-authorization'
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
		);

		try {
			const { container } = render(AuthorizationDetailPage, {
				data: {
					authorization: baseAuthorization,
					history: [],
					historyTotal: 0,
					today: '2026-12-30',
					facilities: [],
					insurances: [],
					facilitiesLoadFailed: false,
					insurancesLoadFailed: false,
					optionsLoadError: null,
					knowledgeLinks: {
						'prior authorization': {
							slug: 'prior-authorization',
							title: 'Prior Authorization',
							path: '/knowledge/prior-authorization'
						}
					},
					returnTo: '/authorizations',
					initialMode: 'correct'
				} as any,
				form: null
			});

			const notesBox = container.querySelector('[data-testid="authorization-notes"]') as HTMLElement | null;
			expect(notesBox).not.toBeNull();
			expect(notesBox!.className).toContain('whitespace-pre-wrap');
			expect(notesBox!.querySelector('p, h1, h2, em, strong, code, pre')).toBeNull();
			expect(notesBox!.textContent).toBe(
				'Status: <pending>\n\n\n    #1 *star* _under_\nSee Prior Authorization and [[Missing Page]].'
			);

			const link = notesBox!.querySelector('a.knowledge-link') as HTMLAnchorElement | null;
			expect(link).not.toBeNull();
			expect(link!.getAttribute('href')).toBe('/knowledge/prior-authorization');
			expect(link!.textContent).toBe('Prior Authorization');

			const corrSection = page.getByTestId('historical-correction-section');
			const corrNotes = corrSection.getByLabelText('Notes');
			const textareaEl = corrNotes.element() as HTMLTextAreaElement;
			textareaEl.focus();
			textareaEl.setSelectionRange(textareaEl.value.length, textareaEl.value.length);
			await userEvent.type(corrNotes, ' [[[[Pri');

			await expect
				.element(page.getByRole('listbox', { name: 'Knowledge Base page suggestions' }))
				.toBeVisible();
			await userEvent.keyboard('{Enter}');
			await expect
				.element(corrNotes)
				.toHaveValue(
					'Status: <pending>\n\n\n    #1 *star* _under_\nSee [[Prior Authorization]] and [[Missing Page]]. [[Prior Authorization]]'
				);
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it('disables knowledge autocomplete when knowledge.read is absent from effectivePermissions', async () => {
		mockPageData.effectivePermissions = {
			'authorization.read': true,
			'authorization.update': true,
			'patient.read': true,
			'insurance.read': true
		};
		const fetchSpy = vi.spyOn(window, 'fetch');

		try {
			render(AuthorizationDetailPage, {
				data: {
					authorization: baseAuthorization,
					history: [],
					historyTotal: 0,
					today: '2026-12-30',
					facilities: [],
					insurances: [],
					facilitiesLoadFailed: false,
					insurancesLoadFailed: false,
					optionsLoadError: null,
					knowledgeLinks: {},
					returnTo: '/authorizations',
					initialMode: 'correct'
				} as any,
				form: null
			});

			const corrSection = page.getByTestId('historical-correction-section');
			const corrNotes = corrSection.getByLabelText('Notes');
			const textareaEl = corrNotes.element() as HTMLTextAreaElement;
			textareaEl.focus();
			textareaEl.setSelectionRange(textareaEl.value.length, textareaEl.value.length);
			await userEvent.type(corrNotes, ' [[[[Pri');

			await new Promise((r) => setTimeout(r, 220));
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
