import { cdp, page, userEvent } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ActionResult, SubmitFunction } from '@sveltejs/kit';
import type { PageData } from './$types';
import '../../../layout.css';

type EnhanceUpdate = (options?: { reset?: boolean; invalidateAll?: boolean }) => Promise<void>;

type EnhanceCallback = (opts: {
	result: ActionResult;
	update: EnhanceUpdate;
}) => Promise<void> | void;

const harness = vi.hoisted(() => ({
	submitCount: 0,
	lastAction: null as string | null,
	lastEnctype: null as string | null,
	lastFormData: null as FormData | null,
	lastUpdate: null as ReturnType<typeof vi.fn<EnhanceUpdate>> | null,
	pendingCallback: null as EnhanceCallback | null
}));

vi.mock('$app/forms', () => ({
	enhance: (form: HTMLFormElement, submit?: SubmitFunction) => {
		const onSubmit = async (event: SubmitEvent) => {
			event.preventDefault();
			let cancelled = false;
			const formData = new FormData(form);
			const callback = await submit?.({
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
			harness.lastAction = form.getAttribute('action');
			harness.lastEnctype = form.getAttribute('enctype');
			harness.lastFormData = formData;
			harness.lastUpdate = vi.fn<EnhanceUpdate>().mockResolvedValue(undefined);
			harness.pendingCallback =
				typeof callback === 'function' ? (callback as EnhanceCallback) : null;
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
import { toastError, toastSuccess } from '$lib/toast';

type PatientFixture = {
	id: number;
	first_name: string;
	last_name: string;
	date_of_birth: string;
	note: string | null;
	oa_pid: string | null;
	created_at: string;
};

type PatientFileFixture = {
	name: string;
	size: number | null;
	mimetype: string | null;
	created_at: string;
};

const patient: PatientFixture = {
	id: 10,
	first_name: 'Ada',
	last_name: 'Lovelace',
	date_of_birth: '1990-01-01',
	note: null,
	oa_pid: null,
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

function makePageData(data: {
	failedQueries: string[];
	denials: unknown[];
	effectivePermissions?: Record<string, boolean>;
	patient?: Partial<PatientFixture>;
	patientFiles?: PatientFileFixture[];
}): PageData {
	return {
		patient: { ...patient, ...data.patient },
		denials: data.denials,
		allInsurances: [],
		allLabels: [],
		patientFiles: data.patientFiles ?? [],
		effectivePermissions: data.effectivePermissions ?? {},
		failedQueries: data.failedQueries
	} as unknown as PageData;
}

function renderPage(data: {
	failedQueries: string[];
	denials: unknown[];
	effectivePermissions?: Record<string, boolean>;
	patient?: Partial<PatientFixture>;
	patientFiles?: PatientFileFixture[];
}) {
	return render(RecordPage, {
		data: makePageData(data)
	});
}

beforeEach(() => {
	vi.mocked(invalidateAll).mockClear();
	vi.mocked(toastSuccess).mockClear();
	vi.mocked(toastError).mockClear();
	harness.submitCount = 0;
	harness.lastAction = null;
	harness.lastEnctype = null;
	harness.lastFormData = null;
	harness.lastUpdate = null;
	harness.pendingCallback = null;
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
			effectivePermissions: { 'patient.read': true, 'patient.update': true },
			patient: { oa_pid: 'OA-777' }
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

	it('activates the Office Ally menu item anchor from the keyboard', async () => {
		const expectedHref =
			'https://pm.officeally.com/pm/ManagePatients/EditPatient.aspx?Tab=P&PageAction=edit&PID=OA-777';

		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.read': true, 'patient.update': true },
			patient: { oa_pid: 'OA-777' }
		});

		const activatedHrefs: string[] = [];
		const onAnchorClick = (event: MouseEvent) => {
			event.preventDefault();
			const anchor = event.currentTarget as HTMLAnchorElement;
			activatedHrefs.push(anchor.getAttribute('href') ?? '');
		};

		const trigger = page.getByRole('button', { name: 'Patient actions', exact: true });
		(trigger.element() as HTMLElement).focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(page.getByRole('menu')).toBeVisible();

		const officeAllyItem = page.getByRole('menuitem', {
			name: 'Open in Office Ally',
			exact: true
		});
		await expect.element(officeAllyItem).toBeVisible();
		const officeAllyAnchor = officeAllyItem.element() as HTMLAnchorElement;
		expect(officeAllyAnchor.tagName).toBe('A');
		officeAllyAnchor.addEventListener('click', onAnchorClick);

		try {
			const menuEl = document.querySelector('[role="menu"]') as HTMLElement;
			await expect.poll(() => document.activeElement).toBe(menuEl);

			await userEvent.keyboard('{ArrowDown}');
			await userEvent.keyboard('{ArrowDown}');
			await expect.element(officeAllyItem).toHaveAttribute('data-highlighted', '');
			expect(menuEl.getAttribute('aria-activedescendant')).toBe(officeAllyAnchor.id);

			await userEvent.keyboard('{Enter}');

			await expect.poll(() => activatedHrefs).toEqual([expectedHref]);
		} finally {
			officeAllyAnchor.removeEventListener('click', onAnchorClick);
		}
	});

	it('hides the quick action and kebab menu without patient permissions and renders no note row when empty', async () => {
		const { container } = renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'denial.create': true, 'file.upload': true, 'file.delete': true },
			patient: { oa_pid: 'OA-123' }
		});

		await expect
			.element(page.getByRole('link', { name: 'Open in Office Ally' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Patient actions' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('menuitem', { name: 'Edit', exact: true }))
			.not.toBeInTheDocument();

		const card = container.querySelector('.card') as HTMLElement | null;
		expect(card).not.toBeNull();
		expect(card!.children).toHaveLength(1);
	});

	it.each([null, '', '   \t\n  '] as const)(
		'hides Office Ally link and kebab when reader has null or blank PID (%j)',
		async (oaPid) => {
			renderPage({
				failedQueries: [],
				denials: [],
				effectivePermissions: { 'patient.read': true },
				patient: { oa_pid: oaPid }
			});

			await expect
				.element(page.getByRole('link', { name: 'Open in Office Ally' }))
				.not.toBeInTheDocument();
			await expect
				.element(page.getByRole('button', { name: 'Patient actions' }))
				.not.toBeInTheDocument();
		}
	);

	it('shows only the Office Ally quick anchor and single-item kebab for a reader with a PID', async () => {
		const { container } = renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.read': true },
			patient: { oa_pid: '  OA-555  ' }
		});

		const expectedHref =
			'https://pm.officeally.com/pm/ManagePatients/EditPatient.aspx?Tab=P&PageAction=edit&PID=OA-555';
		const quickAnchor = page.getByRole('link', { name: 'Open in Office Ally', exact: true });
		const kebabButton = page.getByRole('button', { name: 'Patient actions', exact: true });

		await expect.element(quickAnchor).toBeInTheDocument();
		await expect.element(quickAnchor).toHaveAttribute('href', expectedHref);
		await expect.element(quickAnchor).toHaveAttribute('target', '_blank');
		await expect.element(quickAnchor).toHaveAttribute('rel', 'noopener noreferrer');
		await expect.element(quickAnchor).toHaveAttribute('title', 'Open in Office Ally');
		await expect.element(quickAnchor).toHaveAttribute('aria-label', 'Open in Office Ally');
		await expect.element(kebabButton).toBeInTheDocument();

		const quickEl = container.querySelector(
			'a[aria-label="Open in Office Ally"]'
		) as HTMLAnchorElement | null;
		const kebabEl = container.querySelector(
			'button[aria-label="Patient actions"]'
		) as HTMLButtonElement | null;
		expect(quickEl).not.toBeNull();
		expect(kebabEl).not.toBeNull();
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

		await kebabButton.click();
		await expect.element(page.getByRole('menu')).toBeVisible();
		await expect
			.element(page.getByRole('menuitem', { name: 'Edit', exact: true }))
			.not.toBeInTheDocument();
		const items = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
		expect(items).toHaveLength(1);
		expect(items[0].tagName).toBe('A');
		expect(items[0].getAttribute('href')).toBe(expectedHref);
		expect(items[0].getAttribute('target')).toBe('_blank');
		expect(items[0].getAttribute('rel')).toBe('noopener noreferrer');
		expect(items[0].textContent?.trim()).toBe('Open in Office Ally');
		expect(getComputedStyle(items[0]).justifyContent).toBe('flex-start');
	});

	it('shows only Edit in the kebab and hides Office Ally for an updater without a PID', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.read': true, 'patient.update': true },
			patient: { oa_pid: null }
		});

		await expect
			.element(page.getByRole('link', { name: 'Open in Office Ally' }))
			.not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		await expect.element(page.getByRole('menu')).toBeVisible();

		const items = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
		expect(items).toHaveLength(1);
		expect(items[0].getAttribute('data-value')).toBe('edit');
		expect(items[0].textContent?.trim()).toBe('Edit');
	});

	it('hides Office Ally when patient.update is granted without patient.read', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.update': true },
			patient: { oa_pid: 'OA-999' }
		});

		await expect
			.element(page.getByRole('link', { name: 'Open in Office Ally' }))
			.not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		const items = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
		expect(items).toHaveLength(1);
		expect(items[0].getAttribute('data-value')).toBe('edit');
	});

	it('encodes reserved and non-ASCII PIDs and orders Edit before Open in Office Ally', async () => {
		const rawPid = '  OA/123 & café?=#+  ';
		const expectedHref = `https://pm.officeally.com/pm/ManagePatients/EditPatient.aspx?Tab=P&PageAction=edit&PID=${encodeURIComponent(rawPid.trim())}`;

		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.read': true, 'patient.update': true },
			patient: { oa_pid: rawPid }
		});

		const quickAnchor = page.getByRole('link', { name: 'Open in Office Ally', exact: true });
		await expect.element(quickAnchor).toHaveAttribute('href', expectedHref);
		await expect.element(quickAnchor).toHaveAttribute('target', '_blank');
		await expect.element(quickAnchor).toHaveAttribute('rel', 'noopener noreferrer');

		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		await expect.element(page.getByRole('menu')).toBeVisible();

		const items = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
		expect(items).toHaveLength(2);
		expect(items[0].getAttribute('data-value')).toBe('edit');
		expect(items[0].textContent?.trim()).toBe('Edit');
		expect(getComputedStyle(items[0]).justifyContent).toBe('flex-start');
		expect(items[0].querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

		expect(items[1].getAttribute('data-value')).toBe('open-office-ally');
		expect(items[1].tagName).toBe('A');
		expect(items[1].getAttribute('href')).toBe(expectedHref);
		expect(items[1].getAttribute('target')).toBe('_blank');
		expect(items[1].getAttribute('rel')).toBe('noopener noreferrer');
		expect(items[1].textContent?.trim()).toBe('Open in Office Ally');
		expect(getComputedStyle(items[1]).justifyContent).toBe('flex-start');
		expect(items[1].querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
	});

	it('grants Office Ally, Edit, and file upload/remove controls via break_glass.admin', async () => {
		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'break_glass.admin': true },
			patient: { oa_pid: 'BG-100' },
			patientFiles: [
				{
					name: 'patients/10/1700000000_card.pdf',
					size: 1024,
					mimetype: 'application/pdf',
					created_at: '2024-01-01T00:00:00Z'
				}
			]
		});

		await expect
			.element(page.getByRole('link', { name: 'Open in Office Ally', exact: true }))
			.toBeInTheDocument();

		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		const items = Array.from(document.querySelectorAll('[role="menuitem"]')) as HTMLElement[];
		expect(items.map((el) => el.getAttribute('data-value'))).toEqual(['edit', 'open-office-ally']);

		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
		await expect.element(page.getByLabelText('Upload New Files (optional)')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Remove file' })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: /Attach Existing Files/i }))
			.not.toBeInTheDocument();
	});

	it('gates file upload and remove controls on file.upload and file.delete independently', async () => {
		const patientFiles: PatientFileFixture[] = [
			{
				name: 'patients/10/1700000000_card.pdf',
				size: 1024,
				mimetype: 'application/pdf',
				created_at: '2024-01-01T00:00:00Z'
			}
		];

		const uploadOnly = renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.update': true, 'file.upload': true },
			patientFiles
		});

		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();

		await expect.element(page.getByLabelText('Upload New Files (optional)')).toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Remove file' })).not.toBeInTheDocument();
		expect(uploadOnly.container.querySelectorAll('input[name="remove_files"]')).toHaveLength(0);
		uploadOnly.unmount();

		renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: { 'patient.update': true, 'file.delete': true },
			patientFiles
		});

		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();

		await expect
			.element(page.getByLabelText('Upload New Files (optional)'))
			.not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Remove file' }).click();
		expect(document.querySelectorAll('input[name="remove_files"]')).toHaveLength(1);
		await expect.element(page.getByRole('button', { name: 'Undo remove' })).toBeVisible();
	});

	it('prefills all five fields, keeps draft on re-select, cancels draft and removals, and submits full multipart payload', async () => {
		const fixturePatient = {
			first_name: 'Ada',
			last_name: 'Lovelace',
			date_of_birth: '1990-01-01',
			oa_pid: 'OA-42',
			note: 'Saved patient note.'
		};
		const patientFiles: PatientFileFixture[] = [
			{
				name: 'patients/10/1700000000_id.pdf',
				size: 512,
				mimetype: 'application/pdf',
				created_at: '2024-01-01T00:00:00Z'
			}
		];

		const { rerender } = renderPage({
			failedQueries: [],
			denials: [],
			effectivePermissions: {
				'patient.read': true,
				'patient.update': true,
				'file.upload': true,
				'file.delete': true
			},
			patient: fixturePatient,
			patientFiles
		});

		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();

		const firstNameInput = page.getByLabelText('First name');
		const lastNameInput = page.getByLabelText('Last name');
		const dobInput = page.getByLabelText('Date of birth');
		const oaPidInput = page.getByLabelText('OA PID');
		const noteInput = page.getByPlaceholder('Patient note…');

		await expect.element(firstNameInput).toHaveValue('Ada');
		await expect.element(lastNameInput).toHaveValue('Lovelace');
		await expect.element(dobInput).toHaveValue('1990-01-01');
		await expect.element(oaPidInput).toHaveValue('OA-42');
		await expect.element(noteInput).toHaveValue('Saved patient note.');

		// Edit draft and mark a file for removal, then re-select Edit — draft must stay intact
		await firstNameInput.fill('Grace');
		await oaPidInput.fill('OA-99');
		await noteInput.fill('Unsaved draft note');
		await page.getByRole('button', { name: 'Remove file' }).click();

		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
		await expect.element(firstNameInput).toHaveValue('Grace');
		await expect.element(oaPidInput).toHaveValue('OA-99');
		await expect.element(noteInput).toHaveValue('Unsaved draft note');
		expect(document.querySelectorAll('input[name="remove_files"]')).toHaveLength(1);

		// Cancel discards drafts and pending removals
		await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect.element(oaPidInput).not.toBeInTheDocument();

		await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
		await expect.element(firstNameInput).toHaveValue('Ada');
		await expect.element(oaPidInput).toHaveValue('OA-42');
		await expect.element(noteInput).toHaveValue('Saved patient note.');
		expect(document.querySelectorAll('input[name="remove_files"]')).toHaveLength(0);

		// Edit and submit multipart form
		await firstNameInput.fill('Grace');
		await lastNameInput.fill('Hopper');
		await dobInput.fill('1985-06-15');
		await oaPidInput.fill('OA-888');
		await noteInput.fill('Updated note');
		await page.getByRole('button', { name: 'Remove file' }).click();

		const form = document.querySelector('form[action="?/updatePatient"]') as HTMLFormElement;
		expect(form).not.toBeNull();
		form.requestSubmit();
		form.requestSubmit();

		await expect.poll(() => harness.submitCount).toBe(1);
		expect(harness.lastAction).toBe('?/updatePatient');
		expect(harness.lastEnctype).toBe('multipart/form-data');
		expect(harness.lastFormData?.get('first_name')).toBe('Grace');
		expect(harness.lastFormData?.get('last_name')).toBe('Hopper');
		expect(harness.lastFormData?.get('date_of_birth')).toBe('1985-06-15');
		expect(harness.lastFormData?.get('oa_pid')).toBe('OA-888');
		expect(harness.lastFormData?.get('note')).toBe('Updated note');
		expect(harness.lastFormData?.getAll('remove_files')).toEqual(['patients/10/1700000000_id.pdf']);

		const savingBtn = page.getByRole('button', { name: 'Saving…' });
		await expect.element(savingBtn).toBeDisabled();
		await expect.element(savingBtn).toHaveAttribute('aria-busy', 'true');

		// Failure keeps form open and draft intact
		await harness.pendingCallback?.({
			result: {
				type: 'failure',
				status: 400,
				data: { error: 'A valid date of birth is required' }
			},
			update: harness.lastUpdate!
		});
		expect(toastError).toHaveBeenCalledWith('Error', 'A valid date of birth is required');
		expect(harness.lastUpdate).toHaveBeenCalledWith({ reset: false });
		expect(invalidateAll).not.toHaveBeenCalled();
		await expect.element(firstNameInput).toHaveValue('Grace');
		await expect.element(oaPidInput).toHaveValue('OA-888');
		await expect.element(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();

		// Attachment failure after row save keeps form open and refreshes files via invalidateAll
		form.requestSubmit();
		await expect.poll(() => harness.submitCount).toBe(2);
		await harness.pendingCallback?.({
			result: {
				type: 'failure',
				status: 400,
				data: {
					patientSaved: true,
					error: 'Patient details were saved, but file changes failed: disk error'
				}
			},
			update: harness.lastUpdate!
		});
		expect(invalidateAll).toHaveBeenCalledTimes(1);
		await expect.element(firstNameInput).toHaveValue('Grace');
		await expect.element(oaPidInput).toHaveValue('OA-888');

		// Success closes form, updates data, and refreshes header link/note/files
		form.requestSubmit();
		await expect.poll(() => harness.submitCount).toBe(3);
		await harness.pendingCallback?.({
			result: { type: 'success', status: 200, data: { success: true } },
			update: harness.lastUpdate!
		});
		expect(toastSuccess).toHaveBeenCalledWith('Patient updated');
		expect(harness.lastUpdate).toHaveBeenCalledWith();
		await expect.element(oaPidInput).not.toBeInTheDocument();

		await rerender({
			data: makePageData({
				failedQueries: [],
				denials: [],
				effectivePermissions: {
					'patient.read': true,
					'patient.update': true,
					'file.upload': true,
					'file.delete': true
				},
				patient: {
					first_name: 'Grace',
					last_name: 'Hopper',
					date_of_birth: '1985-06-15',
					oa_pid: 'OA-888',
					note: 'Updated note'
				},
				patientFiles: []
			})
		});

		await expect
			.element(page.getByRole('link', { name: 'Open in Office Ally', exact: true }))
			.toHaveAttribute(
				'href',
				'https://pm.officeally.com/pm/ManagePatients/EditPatient.aspx?Tab=P&PageAction=edit&PID=OA-888'
			);
		await expect.element(page.getByText('Updated note')).toBeVisible();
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
		const quickAnchor = row1!.querySelector(
			'a[aria-label="Open in Office Ally"]'
		) as HTMLAnchorElement | null;
		const kebabButton = row1!.querySelector(
			'button[aria-label="Patient actions"]'
		) as HTMLButtonElement | null;
		expect(quickAnchor).not.toBeNull();
		expect(kebabButton).not.toBeNull();
		const actionCluster = quickAnchor!.parentElement as HTMLElement | null;
		expect(actionCluster).not.toBeNull();
		expect(actionCluster!.contains(kebabButton!)).toBe(true);

		return {
			pageWrapper: pageWrapper!,
			card: card!,
			row1: row1!,
			heading: heading!,
			actionCluster: actionCluster!,
			quickAnchor: quickAnchor!,
			kebabButton: kebabButton!
		};
	}

	it('wraps a long heading inside row 1 and spans note and full edit form full-width below row 1 at 390px', async () => {
		await withViewport(390, 900, async () => {
			document.documentElement.dataset.theme = 'meridian';
			const { container } = renderPage({
				failedQueries: [],
				denials: [],
				effectivePermissions: { 'patient.read': true, 'patient.update': true },
				patient: {
					last_name: 'Bartholomew-Featherstonehaugh',
					first_name: 'AlexandriaMontgomeryExtraordinary',
					oa_pid: 'OA-390',
					note: 'Patient note spanning the full card width beneath the header row.'
				}
			});
			stylePageContainer(container);

			const { card, row1, heading, actionCluster, quickAnchor, kebabButton } =
				getHeaderLayoutNodes(container);
			const noteBlock = card.querySelector('.prose') as HTMLElement | null;
			expect(noteBlock).not.toBeNull();

			const row1Rect = row1.getBoundingClientRect();
			const headingRect = heading.getBoundingClientRect();
			const clusterRect = actionCluster.getBoundingClientRect();
			const quickRect = quickAnchor.getBoundingClientRect();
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

			await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
			await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
			await expect.element(page.getByLabelText('OA PID')).toBeVisible();

			const form = card.querySelector('form[action="?/updatePatient"]') as HTMLFormElement | null;
			expect(form).not.toBeNull();
			const updatedRow1Rect = row1.getBoundingClientRect();
			const formRect = form!.getBoundingClientRect();
			expect(formRect.top).toBeGreaterThanOrEqual(updatedRow1Rect.bottom - 1);
			expect(Math.abs(formRect.left - updatedRow1Rect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(formRect.right - updatedRow1Rect.right)).toBeLessThanOrEqual(1);
		});
	});

	it('aligns row 1, spans note and full edit form full-width, and keeps the card inside max-w-5xl at 1440px', async () => {
		await withViewport(1440, 900, async () => {
			document.documentElement.dataset.theme = 'meridian';
			const { container } = renderPage({
				failedQueries: [],
				denials: [],
				effectivePermissions: { 'patient.read': true, 'patient.update': true },
				patient: {
					oa_pid: 'OA-1440',
					note: 'Patient note spanning the full width of the desktop patient card.'
				}
			});
			stylePageContainer(container);

			const { pageWrapper, card, row1, heading, actionCluster, quickAnchor, kebabButton } =
				getHeaderLayoutNodes(container);
			const noteBlock = card.querySelector('.prose') as HTMLElement | null;
			expect(noteBlock).not.toBeNull();

			const wrapperRect = pageWrapper.getBoundingClientRect();
			const cardRect = card.getBoundingClientRect();
			const row1Rect = row1.getBoundingClientRect();
			const headingRect = heading.getBoundingClientRect();
			const clusterRect = actionCluster.getBoundingClientRect();
			const quickRect = quickAnchor.getBoundingClientRect();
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

			await page.getByRole('button', { name: 'Patient actions', exact: true }).click();
			await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
			await expect.element(page.getByLabelText('OA PID')).toBeVisible();

			const form = card.querySelector('form[action="?/updatePatient"]') as HTMLFormElement | null;
			expect(form).not.toBeNull();
			const updatedRow1Rect = row1.getBoundingClientRect();
			const formRect = form!.getBoundingClientRect();
			expect(formRect.top).toBeGreaterThanOrEqual(updatedRow1Rect.bottom - 1);
			expect(Math.abs(formRect.left - updatedRow1Rect.left)).toBeLessThanOrEqual(1);
			expect(Math.abs(formRect.right - updatedRow1Rect.right)).toBeLessThanOrEqual(1);
		});
	});

	it('resolves [[Title]] links in denial notes while keeping the general patient note literal', async () => {
		const { container } = render(RecordPage, {
			data: {
				patient: {
					...patient,
					note: 'General patient note mentioning [[Aetna Appeals]] stays literal.'
				},
				denials: [
					{
						...openDenial,
						notes: [
							{
								id: 99,
								denial_id: openDenial.id,
								note: 'Follow [[Aetna Appeals]] and [[Unknown Guide]].',
								created_at: '2024-04-02T00:00:00Z',
								created_by: 'u1',
								created_by_user: { username: 'staff' },
								notes_files: []
							}
						]
					}
				],
				allInsurances: [],
				allLabels: [],
				patientFiles: [],
				knowledgeLinks: {
					'aetna appeals': { slug: 'aetna-appeals', title: 'Aetna Appeals', path: '/knowledge/aetna-appeals' }
				},
				effectivePermissions: {
					'patient.read': true,
					'denial.create': true,
					'knowledge.read': true
				},
				failedQueries: []
			} as unknown as PageData
		});

		const links = Array.from(container.querySelectorAll('a.knowledge-link'));
		expect(links).toHaveLength(1);
		expect(links[0].getAttribute('href')).toBe('/knowledge/aetna-appeals');
		expect(links[0].textContent).toBe('Aetna Appeals');
		expect(container.textContent).toContain('General patient note mentioning [[Aetna Appeals]] stays literal.');
		expect(container.textContent).toContain('[[Unknown Guide]]');
	});
});
