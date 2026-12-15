import { cdp, page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { SubmitFunction } from '@sveltejs/kit';
import type { PageData } from './$types';
import '../../../layout.css';

const harness = vi.hoisted(() => ({
	submitCount: 0
}));

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement, submit?: SubmitFunction) => {
		const onSubmit = async (event: SubmitEvent) => {
			event.preventDefault();
			let cancelled = false;
			const formData = new FormData(form);
			await submit?.({
				action: new URL(form.action || 'http://localhost/?/createDenial'),
				formData,
				formElement: form,
				controller: new AbortController(),
				submitter: event.submitter,
				cancel: () => {
					cancelled = true;
				}
			});
			if (cancelled) return;
			harness.submitCount += 1;
		};
		form.addEventListener('submit', onSubmit);
		return {
			destroy() {
				form.removeEventListener('submit', onSubmit);
			}
		};
	}
}));

vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn().mockResolvedValue(undefined),
	goto: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('$lib/toast', () => ({
	toastSuccess: vi.fn(),
	toastError: vi.fn()
}));

import RecordPage from './+page.svelte';
import { invalidateAll } from '$app/navigation';

type PatientFixture = {
	id: number;
	first_name: string;
	last_name: string;
	date_of_birth: string;
	note: string | null;
	created_at: string;
};

const patient: PatientFixture = {
	id: 10,
	first_name: 'Ada',
	last_name: 'Lovelace',
	date_of_birth: '1990-01-01',
	note: null,
	created_at: '2024-01-01T00:00:00Z'
};

const openDenial = {
	id: 4,
	patient_id: 10,
	service_start_date: '2024-04-01',
	service_end_date: null,
	billed_amount: 100,
	paid_amount: 0,
	is_closed: false,
	follow_up_date: null,
	created_at: '2024-01-01T00:00:00Z',
	updated_at: '2024-01-01T00:00:00Z',
	insurances: [],
	labels: [],
	notes: []
};

const closedDenial = {
	id: 3,
	patient_id: 10,
	service_start_date: '2024-03-01',
	service_end_date: null,
	billed_amount: 80,
	paid_amount: 40,
	is_closed: true,
	follow_up_date: null,
	created_at: '2024-01-01T00:00:00Z',
	updated_at: '2024-01-01T00:00:00Z',
	insurances: [],
	labels: [],
	notes: [
		{
			id: 9,
			note: 'Paid in full',
			created_at: '2024-03-02T00:00:00Z',
			created_by: 'admin'
		}
	]
};

function renderPage(data: {
	failedQueries: string[];
	denials: unknown[];
	effectivePermissions?: Record<string, boolean>;
	patient?: Partial<PatientFixture>;
}) {
	return render(RecordPage, {
		data: {
			patient: { ...patient, ...data.patient },
			denials: data.denials,
			allInsurances: [],
			allLabels: [],
			patientFiles: [],
			effectivePermissions: data.effectivePermissions ?? {},
			failedQueries: data.failedQueries
		} as unknown as PageData
	});
}

beforeEach(() => {
	vi.mocked(invalidateAll).mockClear();
	harness.submitCount = 0;
});

describe('Patient record page', () => {
	it('shows a claims error instead of an empty list when the denials query failed', async () => {
		renderPage({ failedQueries: ['denials'], denials: [] });

		await expect.element(page.getByRole('alert')).toHaveTextContent("Couldn't load claims.");
		await expect
			.element(page.getByText('No open claims.', { exact: true }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByText('No open claims match your filters.'))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByText('No closed claims.', { exact: true }))
			.not.toBeInTheDocument();

		await page.getByRole('button', { name: 'Retry' }).click();
		expect(invalidateAll).toHaveBeenCalledTimes(1);

		await page.getByRole('button', { name: /Closed Claims/ }).click();
		await expect
			.element(page.getByText('No closed claims.', { exact: true }))
			.not.toBeInTheDocument();
		await expect.element(page.getByText("Couldn't load claims.").first()).toBeInTheDocument();
	});

	it('shows an empty claims list when the denials query succeeded with no rows', async () => {
		renderPage({ failedQueries: [], denials: [] });

		await expect.element(page.getByText('No open claims.', { exact: true })).toBeInTheDocument();
		await expect.element(page.getByText("Couldn't load claims.")).not.toBeInTheDocument();
		await expect.element(page.getByRole('searchbox', { name: 'Search notes' })).toBeInTheDocument();

		await page.getByRole('button', { name: /Closed Claims/ }).click();
		await expect.element(page.getByText('No closed claims.', { exact: true })).toBeInTheDocument();
		await expect
			.element(page.getByText('No closed claims match your filters.'))
			.not.toBeInTheDocument();
	});

	it('shows a filter message for closed claims that do not match the note search', async () => {
		renderPage({ failedQueries: [], denials: [closedDenial] });

		await page.getByRole('searchbox', { name: 'Search notes' }).fill('not-in-the-note');
		await expect
			.element(page.getByText('No closed claims match your filters.'))
			.not.toBeInTheDocument();

		await page.getByRole('button', { name: /Closed Claims/ }).click();
		await expect
			.element(page.getByText('No closed claims match your filters.'))
			.toBeInTheDocument();
		await expect
			.element(page.getByText('No closed claims.', { exact: true }))
			.not.toBeInTheDocument();
	});

	it('shows a notes error instead of an empty note list', async () => {
		renderPage({ failedQueries: ['notes'], denials: [openDenial] });

		await expect.element(page.getByText("Couldn't load notes.")).toBeInTheDocument();
		await expect.element(page.getByText('No notes yet.')).not.toBeInTheDocument();
		await expect.element(page.getByText('Notes (0)')).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('heading', { name: 'Notes', exact: true }))
			.toBeInTheDocument();
	});

	it('names only the insurers and files that failed to load', async () => {
		renderPage({ failedQueries: ['insurances', 'files'], denials: [openDenial] });

		await expect
			.element(page.getByRole('alert'))
			.toHaveTextContent("Couldn't load insurers and files.");
		await expect.element(page.getByText("Couldn't load claims.")).not.toBeInTheDocument();
		await expect.element(page.getByText("Couldn't load notes.")).not.toBeInTheDocument();
		await expect.element(page.getByText('$100.00')).toBeInTheDocument();
	});

	it('counts the first create denial submit and cancels the second', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'denial.create': true }
		});

		await page.getByRole('button', { name: 'New Denial' }).click();
		const form = document.querySelector('form[action="?/createDenial"]') as HTMLFormElement;
		expect(form).not.toBeNull();
		form.noValidate = true;
		form.requestSubmit();
		form.requestSubmit();

		await expect.poll(() => harness.submitCount).toBe(1);
		const submitBtn = page.getByRole('button', { name: 'Creating…' });
		await expect.element(submitBtn).toBeDisabled();
		await expect.element(submitBtn).toHaveAttribute('aria-busy', 'true');
		expect(form.querySelector('.animate-spin')).not.toBeNull();
		const cancel = Array.from(form.querySelectorAll('button')).find(
			(button) => button.textContent?.trim() === 'Cancel'
		) as HTMLButtonElement;
		expect(cancel.disabled).toBe(false);
	});

	it('does not show a Closed checkbox on the new denial form', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'denial.create': true }
		});

		await page.getByRole('button', { name: 'New Denial' }).click();
		await expect.element(page.getByRole('checkbox', { name: 'Closed' })).not.toBeInTheDocument();
	});

	it('opens the patient actions menu from the keyboard without a focus ring and stacks above page content', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.update': true }
		});

		const trigger = page.getByRole('button', { name: 'Patient actions' });
		await expect.element(trigger).toHaveAttribute('aria-haspopup', 'menu');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');
		(trigger.element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');

		await expect.element(page.getByRole('menu')).toBeVisible();
		const menuEl = document.querySelector('[role="menu"]') as HTMLElement | null;
		expect(menuEl).not.toBeNull();
		await expect.poll(() => document.activeElement).toBe(menuEl);
		expect(menuEl!.getAttribute('tabindex')).not.toBeNull();
		expect(menuEl!.matches(':focus-visible')).toBe(true);
		expect(getComputedStyle(menuEl!).outlineStyle).toBe('none');
		expect(menuEl!.classList.contains('z-50')).toBe(true);
		const positioner = menuEl!.parentElement as HTMLElement | null;
		expect(positioner).not.toBeNull();
		expect(positioner!.getAttribute('data-part')).toBe('positioner');
		await expect.poll(() => getComputedStyle(positioner!).zIndex).toBe('50');
	});

	it('hides the quick action and kebab menu without patient or file permissions and renders no note row when empty', async () => {
		const { container } = renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'denial.create': true }
		});

		await expect
			.element(page.getByRole('button', { name: 'Edit patient note' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Patient actions' }))
			.not.toBeInTheDocument();

		const card = container.querySelector('.card') as HTMLElement | null;
		expect(card).not.toBeNull();
		expect(card!.children).toHaveLength(1);
	});

	it.each(['patient.update', 'file.upload', 'file.delete'] as const)(
		'renders the Edit patient note quick action before the kebab menu when %s is granted',
		async (permission) => {
			const { container } = renderPage({
				failedQueries: [],
				denials: [],
				effectivePermissions: { [permission]: true }
			});

			const quickButton = page.getByRole('button', { name: 'Edit patient note', exact: true });
			const kebabButton = page.getByRole('button', { name: 'Patient actions', exact: true });
			await expect.element(quickButton).toBeInTheDocument();
			await expect.element(quickButton).toHaveAttribute('type', 'button');
			await expect.element(quickButton).toHaveAttribute('title', 'Edit patient note');
			await expect.element(quickButton).toHaveAttribute('aria-label', 'Edit patient note');
			await expect.element(kebabButton).toBeInTheDocument();

			const quickEl = container.querySelector(
				'button[aria-label="Edit patient note"]'
			) as HTMLButtonElement | null;
			const kebabEl = container.querySelector(
				'button[aria-label="Patient actions"]'
			) as HTMLButtonElement | null;
			expect(quickEl).not.toBeNull();
			expect(kebabEl).not.toBeNull();

			const cluster = quickEl!.parentElement;
			expect(cluster).not.toBeNull();
			expect(cluster!.contains(kebabEl!)).toBe(true);
			expect(
				Boolean(quickEl!.compareDocumentPosition(kebabEl!) & Node.DOCUMENT_POSITION_FOLLOWING)
			).toBe(true);

			const svgs = quickEl!.querySelectorAll('svg');
			expect(svgs).toHaveLength(1);
			expect(svgs[0].classList.contains('h-4')).toBe(true);
			expect(svgs[0].classList.contains('w-4')).toBe(true);
			expect(svgs[0].getAttribute('aria-hidden')).toBe('true');

			expect(quickEl!.classList.contains('text-surface-600')).toBe(true);
			expect(quickEl!.classList.contains('hover:bg-surface-100')).toBe(true);
			expect(quickEl!.classList.contains('hover:text-surface-900')).toBe(true);
			for (const el of [quickEl!, ...Array.from(quickEl!.querySelectorAll('*'))]) {
				const cls = el.getAttribute('class') ?? '';
				expect(cls).not.toContain('success');
				expect(cls).not.toContain('green');
			}
		}
	);

	it('opens the patient note editor prefilled when clicking the quick action button', async () => {
		const fixtureNote = 'Verify secondary payer address before submitting appeal.';
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.update': true },
			patient: { note: fixtureNote }
		});

		await page.getByRole('button', { name: 'Edit patient note', exact: true }).click();
		const textarea = page.getByPlaceholder('Patient note…');
		await expect.element(textarea).toBeVisible();
		await expect.element(textarea).toHaveValue(fixtureNote);
	});

	it('keeps the draft intact when clicking the quick action while already editing', async () => {
		const fixtureNote = 'Saved patient note.';
		const draftNote = 'Unsaved draft patient note.';
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.update': true },
			patient: { note: fixtureNote }
		});

		const quickAction = page.getByRole('button', { name: 'Edit patient note', exact: true });
		await quickAction.click();
		const textarea = page.getByPlaceholder('Patient note…');
		await expect.element(textarea).toBeVisible();
		await expect.element(textarea).toHaveValue(fixtureNote);

		await textarea.fill(draftNote);
		await expect.element(textarea).toHaveValue(draftNote);

		await quickAction.click();
		await expect.element(textarea).toBeVisible();
		await expect.element(textarea).toHaveValue(draftNote);
	});

	it('renders the kebab Edit item with a decorative icon and left alignment and opens the prefilled editor', async () => {
		const fixtureNote = 'Patient prefers afternoon callbacks after 2pm.';
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.update': true },
			patient: { note: fixtureNote }
		});

		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		await expect.element(page.getByRole('menu')).toBeVisible();

		const editItem = document.querySelector(
			'[role="menuitem"][data-value="edit"]'
		) as HTMLElement | null;
		expect(editItem).not.toBeNull();
		expect(getComputedStyle(editItem!).justifyContent).toBe('flex-start');

		const svgs = editItem!.querySelectorAll('svg');
		expect(svgs).toHaveLength(1);
		expect(svgs[0].getAttribute('aria-hidden')).toBe('true');
		expect(svgs[0].classList.contains('h-4')).toBe(true);
		expect(svgs[0].classList.contains('w-4')).toBe(true);

		const label = editItem!.querySelector('span');
		expect(label).not.toBeNull();
		expect(label!.textContent?.trim()).toBe('Edit');

		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
		const textarea = page.getByPlaceholder('Patient note…');
		await expect.element(textarea).toBeVisible();
		await expect.element(textarea).toHaveValue(fixtureNote);
	});

	function stylePageContainer(container: HTMLElement) {
		container.style.boxSizing = 'border-box';
		container.style.width = '100%';
		container.className = 'w-full p-4 lg:p-8';
	}

	async function withViewport(width: number, height: number, run: () => Promise<void>) {
		const previousWidth = window.innerWidth;
		const previousHeight = window.innerHeight;
		const iframeHost = window.frameElement?.parentElement as HTMLElement | null;
		const previousHostStyle = iframeHost?.style.cssText ?? '';
		const previousHostScale = iframeHost?.getAttribute('data-scale') ?? null;

		try {
			await cdp().send('Emulation.setDeviceMetricsOverride', {
				width,
				height,
				deviceScaleFactor: 1,
				mobile: false
			});
			await page.viewport(width, height);
			await expect.poll(() => window.innerWidth).toBe(width);

			if (iframeHost) {
				await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
				iframeHost.style.position = 'fixed';
				iframeHost.style.top = '0';
				iframeHost.style.left = '0';
				iframeHost.style.width = `${width}px`;
				iframeHost.style.height = `${height}px`;
				iframeHost.style.margin = '0';
				iframeHost.style.transform = 'none';
				iframeHost.style.zIndex = '2147483647';
				iframeHost.style.setProperty('--tester-transform', 'none');
				iframeHost.style.setProperty('--tester-margin-left', '0px');
				iframeHost.setAttribute('data-scale', '1');
				await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
			}

			await run();
		} finally {
			if (iframeHost) {
				iframeHost.style.cssText = previousHostStyle;
				if (previousHostScale === null) {
					iframeHost.removeAttribute('data-scale');
				} else {
					iframeHost.setAttribute('data-scale', previousHostScale);
				}
			}
			await cdp().send('Emulation.clearDeviceMetricsOverride');
			await page.viewport(previousWidth, previousHeight);
			await expect.poll(() => window.innerWidth).toBe(previousWidth);
		}
	}

	function getHeaderLayoutNodes(container: HTMLElement) {
		const pageWrapper = container.querySelector('.max-w-5xl') as HTMLElement | null;
		expect(pageWrapper).not.toBeNull();
		const card = pageWrapper!.querySelector('.card') as HTMLElement | null;
		expect(card).not.toBeNull();
		const row1 = card!.firstElementChild as HTMLElement | null;
		expect(row1).not.toBeNull();
		const heading = row1!.querySelector('h1') as HTMLElement | null;
		expect(heading).not.toBeNull();
		const quickButton = row1!.querySelector(
			'button[aria-label="Edit patient note"]'
		) as HTMLButtonElement | null;
		const kebabButton = row1!.querySelector(
			'button[aria-label="Patient actions"]'
		) as HTMLButtonElement | null;
		expect(quickButton).not.toBeNull();
		expect(kebabButton).not.toBeNull();
		const actionCluster = quickButton!.parentElement as HTMLElement | null;
		expect(actionCluster).not.toBeNull();
		expect(actionCluster!.contains(kebabButton!)).toBe(true);

		return {
			pageWrapper: pageWrapper!,
			card: card!,
			row1: row1!,
			heading: heading!,
			actionCluster: actionCluster!,
			quickButton: quickButton!,
			kebabButton: kebabButton!
		};
	}

	it('wraps a long heading inside row 1 and spans note and editor full-width below row 1 at 390px', async () => {
		await withViewport(390, 900, async () => {
			document.documentElement.dataset.theme = 'meridian';
			const { container } = renderPage({
				failedQueries: [],
				denials: [],
				effectivePermissions: { 'patient.update': true },
				patient: {
					last_name: 'Bartholomew-Featherstonehaugh',
					first_name: 'AlexandriaMontgomeryExtraordinary',
					note: 'Patient note spanning the full card width beneath the header row.'
				}
			});
			stylePageContainer(container);

			const { card, row1, heading, actionCluster, quickButton, kebabButton } =
				getHeaderLayoutNodes(container);
			const noteBlock = card.querySelector('.prose') as HTMLElement | null;
			expect(noteBlock).not.toBeNull();

			const row1Rect = row1.getBoundingClientRect();
			const headingRect = heading.getBoundingClientRect();
			const clusterRect = actionCluster.getBoundingClientRect();
			const quickRect = quickButton.getBoundingClientRect();
			const kebabRect = kebabButton.getBoundingClientRect();
			const noteRect = noteBlock!.getBoundingClientRect();

			expect(Math.abs(headingRect.top - clusterRect.top)).toBeLessThanOrEqual(1);
			expect(clusterRect.left).toBeGreaterThanOrEqual(headingRect.right - 1);
			expect(quickRect.width).toBeGreaterThan(0);
			expect(quickRect.height).toBeGreaterThan(0);
			expect(kebabRect.width).toBeGreaterThan(0);
			expect(kebabRect.height).toBeGreaterThan(0);
			expect(kebabRect.right).toBeLessThanOrEqual(row1Rect.right + 1);

			const lineHeight = parseFloat(getComputedStyle(heading).lineHeight);
			expect(headingRect.height).toBeGreaterThan(lineHeight * 1.5);
			expect(heading.scrollWidth).toBeLessThanOrEqual(heading.clientWidth + 1);

			expect(noteRect.top).toBeGreaterThanOrEqual(row1Rect.bottom - 1);
			expect(Math.abs(noteRect.left - row1Rect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(noteRect.right - row1Rect.right)).toBeLessThanOrEqual(1);

			await page.getByRole('button', { name: 'Edit patient note', exact: true }).click();
			await expect.element(page.getByPlaceholder('Patient note…')).toBeVisible();

			const form = card.querySelector(
				'form[action="?/updatePatientNote"]'
			) as HTMLFormElement | null;
			expect(form).not.toBeNull();
			const updatedRow1Rect = row1.getBoundingClientRect();
			const formRect = form!.getBoundingClientRect();
			expect(formRect.top).toBeGreaterThanOrEqual(updatedRow1Rect.bottom - 1);
			expect(Math.abs(formRect.left - updatedRow1Rect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(formRect.right - updatedRow1Rect.right)).toBeLessThanOrEqual(1);
		});
	});

	it('aligns row 1, spans note and editor full-width, and keeps the card inside max-w-5xl at 1440px', async () => {
		await withViewport(1440, 900, async () => {
			document.documentElement.dataset.theme = 'meridian';
			const { container } = renderPage({
				failedQueries: [],
				denials: [],
				effectivePermissions: { 'patient.update': true },
				patient: {
					note: 'Patient note spanning the full width of the desktop patient card.'
				}
			});
			stylePageContainer(container);

			const { pageWrapper, card, row1, heading, actionCluster, quickButton, kebabButton } =
				getHeaderLayoutNodes(container);
			const noteBlock = card.querySelector('.prose') as HTMLElement | null;
			expect(noteBlock).not.toBeNull();

			const wrapperRect = pageWrapper.getBoundingClientRect();
			const cardRect = card.getBoundingClientRect();
			const row1Rect = row1.getBoundingClientRect();
			const headingRect = heading.getBoundingClientRect();
			const clusterRect = actionCluster.getBoundingClientRect();
			const quickRect = quickButton.getBoundingClientRect();
			const kebabRect = kebabButton.getBoundingClientRect();
			const noteRect = noteBlock!.getBoundingClientRect();

			expect(wrapperRect.width).toBeGreaterThanOrEqual(1018);
			expect(wrapperRect.width).toBeLessThanOrEqual(1030);
			expect(cardRect.left).toBeGreaterThanOrEqual(wrapperRect.left - 1);
			expect(cardRect.right).toBeLessThanOrEqual(wrapperRect.right + 1);
			expect(cardRect.width).toBeLessThanOrEqual(1030);

			expect(Math.abs(headingRect.top - clusterRect.top)).toBeLessThanOrEqual(1);
			expect(clusterRect.left).toBeGreaterThanOrEqual(headingRect.right - 1);
			expect(quickRect.width).toBeGreaterThan(0);
			expect(quickRect.height).toBeGreaterThan(0);
			expect(kebabRect.width).toBeGreaterThan(0);
			expect(kebabRect.height).toBeGreaterThan(0);
			expect(kebabRect.right).toBeLessThanOrEqual(row1Rect.right + 1);

			expect(noteRect.top).toBeGreaterThanOrEqual(row1Rect.bottom - 1);
			expect(Math.abs(noteRect.left - row1Rect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(noteRect.right - row1Rect.right)).toBeLessThanOrEqual(1);

			await page.getByRole('button', { name: 'Edit patient note', exact: true }).click();
			await expect.element(page.getByPlaceholder('Patient note…')).toBeVisible();

			const form = card.querySelector(
				'form[action="?/updatePatientNote"]'
			) as HTMLFormElement | null;
			expect(form).not.toBeNull();
			const updatedRow1Rect = row1.getBoundingClientRect();
			const formRect = form!.getBoundingClientRect();
			expect(formRect.top).toBeGreaterThanOrEqual(updatedRow1Rect.bottom - 1);
			expect(Math.abs(formRect.left - updatedRow1Rect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(formRect.right - updatedRow1Rect.right)).toBeLessThanOrEqual(1);
		});
	});
});
