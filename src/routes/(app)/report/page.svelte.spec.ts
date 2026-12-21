import { page } from 'vitest/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../layout.css';
import { parseExplicitReportQuery } from '$lib/report/query';

const { mockGoto, mockReplaceState, mockAfterNavigate, mockPageState } = vi.hoisted(() => ({
	mockGoto: vi.fn().mockResolvedValue(undefined),
	mockReplaceState: vi.fn(),
	mockAfterNavigate: vi.fn(),
	mockPageState: {
		url: new URL('http://localhost/report?sortKey=billed'),
		state: {},
		data: {
			effectivePermissions: {
				'report.read': true,
				'report.export': true
			} as Record<string, boolean>
		}
	}
}));

vi.mock('$app/navigation', () => ({
	goto: (...args: unknown[]) => mockGoto(...args),
	replaceState: (...args: unknown[]) => mockReplaceState(...args),
	afterNavigate: (...args: unknown[]) => mockAfterNavigate(...args)
}));
vi.mock('$app/state', () => ({
	page: {
		get url() {
			return mockPageState.url;
		},
		get state() {
			return mockPageState.state;
		},
		get data() {
			return mockPageState.data;
		}
	}
}));

import ReportPage from './+page.svelte';

const SAMPLE_ROWS = [
	{
		id: 1,
		service_start_date: '2026-12-10',
		follow_up_date: '2026-12-20',
		billed_amount: 500,
		paid_amount: 0,
		is_closed: false,
		patient: { id: 101, first_name: 'Jane', last_name: 'Doe', date_of_birth: '1980-01-01' },
		insurances: [{ id: 10, name: 'Blue Cross' }],
		labels: [{ id: 20, label_name: 'Urgent', bg_color: '#fee2e2', txt_color: '#991b1b' }],
		last_note: {
			id: 1,
			note: 'Waiting on payer',
			created_at: '2026-12-12T10:00:00Z',
			username: 'alice'
		}
	}
];

function makeData(search: string, overrides: Record<string, unknown> = {}) {
	const url = new URL(`http://localhost/report${search}`);
	mockPageState.url = url;
	window.history.replaceState({}, '', url.pathname + url.search);
	const today = '2026-12-18';
	const query = parseExplicitReportQuery(url.searchParams, today);
	return {
		reportData: SAMPLE_ROWS,
		startDate: query.startDate,
		endDate: query.endDate,
		showAll: query.showAll,
		includeClosed: query.includeClosed,
		dateMode: query.dateMode,
		today,
		query,
		catalogLookups: {
			insurances: { status: 'ok' as const, names: {} },
			labels: { status: 'ok' as const, names: {} }
		},
		grouped: { overdue: [], today: [], upcoming: [], noDate: [] },
		...overrides
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	localStorage.clear();
});

describe('/report +page.svelte', () => {
	it('does not call replaceState on initial mount and ignores conflicting report_visible_cols localStorage', async () => {
		localStorage.setItem('report_visible_cols', JSON.stringify(['patient', 'billed']));
		const data = makeData('?cols=patient,status&sortKey=billed&sortDir=asc');

		render(ReportPage, { data: data as any });

		expect(mockReplaceState).not.toHaveBeenCalled();

		// Custom columns applied from URL, NOT localStorage
		const table = page.getByRole('table');
		await expect.element(table.getByRole('button', { name: 'Patient' })).toBeVisible();
		await expect.element(table.getByRole('button', { name: 'Status' })).toBeVisible();
		await expect.element(table.getByRole('button', { name: 'Billed' })).not.toBeInTheDocument();

		// Custom layout does NOT highlight All preset button
		const presetAllButton = page.getByRole('button', { name: 'All', exact: true }).nth(1);
		await expect.element(presetAllButton).not.toHaveClass(/preset-tonal-primary/);
	});

	it('keeps Generate drafts independent of shallow client edits and preserves omitted scope keys on Clear', async () => {
		const data = makeData('?st=open&sortKey=billed&sortDir=desc&preset=all');

		render(ReportPage, { data: data as any });

		// Change Generate draft (click Service Date and All) -> must NOT call replaceState
		await page.getByRole('button', { name: 'Service Date', exact: true }).first().click();
		await page.getByRole('button', { name: 'All', exact: true }).first().click();
		expect(mockReplaceState).not.toHaveBeenCalled();

		// Shallow client edit (Clear all) -> serializes against applied scope (omitted scope keys stay omitted!)
		await page.getByRole('button', { name: 'Clear all' }).click();
		expect(mockReplaceState).toHaveBeenCalledTimes(1);
		const replacedUrl = mockReplaceState.mock.calls[0][0] as URL;
		expect(replacedUrl.searchParams.has('all')).toBe(false);
		expect(replacedUrl.searchParams.has('dateMode')).toBe(false);
		expect(replacedUrl.searchParams.has('startDate')).toBe(false);
		expect(replacedUrl.searchParams.has('st')).toBe(false);
		expect(replacedUrl.searchParams.get('sortKey')).toBe('billed');
		expect(replacedUrl.searchParams.get('preset')).toBe('all');

		// Clicking Generate Report calls goto with complete explicit URL using submitted drafts
		await page.getByRole('button', { name: 'Generate Report' }).click();
		expect(mockGoto).toHaveBeenCalledTimes(1);
		const gotoUrl = mockGoto.mock.calls[0][0] as URL;
		expect(gotoUrl.searchParams.get('all')).toBe('1');
		expect(gotoUrl.searchParams.get('dateMode')).toBe('service');
		expect(gotoUrl.searchParams.get('includeClosed')).toBe('false');
		expect(gotoUrl.searchParams.get('sortKey')).toBe('billed');
	});

	it('skips replaceState when a client edit produces the exact current URL', async () => {
		const data = makeData(
			'?startDate=2026-11-19&endDate=2026-12-18&includeClosed=false&dateMode=lastNote&sortKey=last_note&sortDir=desc&preset=all'
		);

		render(ReportPage, { data: data as any });

		// Clicking already-active preset 'All' produces the exact same URL -> no replaceState
		await page.getByRole('button', { name: 'All', exact: true }).nth(1).click();
		expect(mockReplaceState).not.toHaveBeenCalled();
	});

	it('renders removable catalog chips for resolved names outside the dataset, access-limited IDs, and lookup failures', async () => {
		const data = makeData('?ins=55,99&lbl=77&sortKey=last_note&sortDir=desc&preset=all', {
			reportData: [],
			catalogLookups: {
				insurances: { status: 'ok' as const, names: { 55: 'Aetna Out-of-Range' } },
				labels: { status: 'access_limited' as const, names: {} }
			}
		});

		render(ReportPage, { data: data as any });

		const chips = page.getByTestId('report-active-filter-chips');
		await expect.element(chips).toHaveTextContent('Insurance: Aetna Out-of-Range');
		await expect.element(chips).toHaveTextContent('Insurance: #99 (not found)');
		await expect.element(chips).toHaveTextContent('Label: #77 (access limited)');

		// Removing access-limited chip updates URL cleanly
		await page.getByRole('button', { name: 'Remove Label: #77 (access limited)' }).click();
		expect(mockReplaceState).toHaveBeenCalledTimes(1);
		const nextUrl = mockReplaceState.mock.calls[0][0] as URL;
		expect(nextUrl.searchParams.has('lbl')).toBe(false);
		expect(nextUrl.searchParams.get('ins')).toBe('55,99');
	});
});
