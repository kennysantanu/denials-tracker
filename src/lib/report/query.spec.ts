import { describe, expect, it } from 'vitest';
import { clinicToday } from '$lib/server/clinicDate';
import { BUILT_IN_REPORT_DEFAULT_VIEW, type ReportDefaultView } from './defaultView';
import {
	buildCompleteReportUrl,
	buildReportShallowEditUrl,
	extractAppliedReportScopeQuery,
	hasRecognizedReportQuery,
	parseExplicitReportQuery,
	projectReportDefaultViewToUrl,
	REPORT_QUERY_KEYS
} from './query';

describe('Report query allowlist and parsing', () => {
	it('recognizes the exact allowlist even when empty or invalid, and ignores unrelated or action keys', () => {
		expect(Array.from(REPORT_QUERY_KEYS).sort()).toEqual(
			[
				'all',
				'bmax',
				'bmin',
				'cols',
				'dateMode',
				'endDate',
				'fue',
				'fus',
				'fuu',
				'includeClosed',
				'ins',
				'lbl',
				'lne',
				'lns',
				'nf',
				'pf',
				'preset',
				'sde',
				'sds',
				'sf',
				'sortDir',
				'sortKey',
				'st',
				'startDate'
			].sort()
		);

		expect(hasRecognizedReportQuery(new URLSearchParams(''))).toBe(false);
		expect(hasRecognizedReportQuery(new URLSearchParams('source=nav&utm=1'))).toBe(false);
		expect(hasRecognizedReportQuery(new URLSearchParams('/saveDefault'))).toBe(false);
		expect(hasRecognizedReportQuery(new URLSearchParams('?/saveDefault='))).toBe(false);

		expect(hasRecognizedReportQuery(new URLSearchParams('pf=&sf=1'))).toBe(true);
		expect(hasRecognizedReportQuery(new URLSearchParams('preset=invalid'))).toBe(true);
		expect(hasRecognizedReportQuery(new URLSearchParams('cols='))).toBe(true);
	});

	it('uses clinic calendar day near Los Angeles midnight for explicit fallback dates', () => {
		const beforeMidnight = clinicToday(new Date('2026-12-19T07:59:59Z'));
		const parsedBefore = parseExplicitReportQuery(
			new URLSearchParams('sortKey=billed'),
			beforeMidnight
		);
		expect(parsedBefore.startDate).toBe('2026-11-19');
		expect(parsedBefore.endDate).toBe('2026-12-18');
		expect(parsedBefore.sortKey).toBe('billed');
		expect(parsedBefore.sortDir).toBe('desc');
		expect(parsedBefore.dateMode).toBe('lastNote');
		expect(parsedBefore.includeClosed).toBe(false);

		const atMidnight = clinicToday(new Date('2026-12-19T08:00:00Z'));
		const parsedAfter = parseExplicitReportQuery(new URLSearchParams('sortKey=billed'), atMidnight);
		expect(parsedAfter.startDate).toBe('2026-11-20');
		expect(parsedAfter.endDate).toBe('2026-12-19');
	});

	it('handles forgiving explicit queries according to contract', () => {
		const today = '2026-12-18';

		// pf empty + sf=1
		const panelOnly = parseExplicitReportQuery(new URLSearchParams('pf=&sf=1'), today);
		expect(panelOnly.showFilters).toBe(true);
		expect(panelOnly.patientFilter).toBe('');
		expect(panelOnly.startDate).toBe('2026-11-19');
		expect(panelOnly.endDate).toBe('2026-12-18');

		// all=1 clears date bounds
		const allDates = parseExplicitReportQuery(
			new URLSearchParams('all=1&startDate=2026-01-01&endDate=2026-01-31&includeClosed=true'),
			today
		);
		expect(allDates.showAll).toBe(true);
		expect(allDates.startDate).toBe('');
		expect(allDates.endDate).toBe('');
		expect(allDates.includeClosed).toBe(true);

		// valid cols takes precedence over preset
		const customCols = parseExplicitReportQuery(
			new URLSearchParams('preset=billing&cols=status,patient'),
			today
		);
		expect(customCols.visibleCols).toEqual(['patient', 'status']);
		expect(customCols.activePreset).toBeNull();

		// invalid cols falls back to valid preset
		const fallbackPreset = parseExplicitReportQuery(
			new URLSearchParams('preset=billing&cols=badcol'),
			today
		);
		expect(fallbackPreset.activePreset).toBe('billing');
		expect(fallbackPreset.visibleCols).toEqual(['patient', 'service_date', 'billed', 'insurances']);

		// invalid preset falls back to built-in
		const invalidPreset = parseExplicitReportQuery(new URLSearchParams('preset=invalid'), today);
		expect(invalidPreset.activePreset).toBe('all');
		expect(invalidPreset.visibleCols).toEqual(BUILT_IN_REPORT_DEFAULT_VIEW.columns.visible);

		// explicit st=closed & includeClosed=false stay independent
		const closedExcluded = parseExplicitReportQuery(
			new URLSearchParams('st=closed&includeClosed=false'),
			today
		);
		expect(closedExcluded.statusFilter).toBe('closed');
		expect(closedExcluded.includeClosed).toBe(false);

		// malformed ranges fall back while keeping valid independent fields
		const malformed = parseExplicitReportQuery(
			new URLSearchParams(
				'startDate=2026-12-20&endDate=2026-12-01&bmin=500&bmax=100&fus=2026-05-10&fue=2026-05-01&sds=2026-02-01&sde=2026-02-15&sortKey=billed&sortDir=asc'
			),
			today
		);
		expect(malformed.startDate).toBe('2026-11-19');
		expect(malformed.endDate).toBe('2026-12-18');
		expect(malformed.billedMin).toBeNull();
		expect(malformed.billedMax).toBeNull();
		expect(malformed.followUpStart).toBe('');
		expect(malformed.followUpEnd).toBe('');
		expect(malformed.serviceDateStart).toBe('2026-02-01');
		expect(malformed.serviceDateEnd).toBe('2026-02-15');
		expect(malformed.sortKey).toBe('billed');
		expect(malformed.sortDir).toBe('asc');
	});

	it('projects saved defaults onto complete explicit URLs without transient keys and round-trips every key', () => {
		const today = '2026-12-18';
		const saved: ReportDefaultView = {
			version: 1,
			dateMode: 'service',
			dateRange: { kind: 'last_90' },
			includeClosed: true,
			status: 'closed',
			insuranceIds: [2, 8],
			labelIds: [5, 11],
			followUpUrgency: 'overdue',
			followUpDateRange: { from: '2026-10-01', through: '2026-10-31' },
			serviceDateRange: { from: '2026-09-01', through: '2026-09-30' },
			billed: { min: 0, max: 999.95 },
			noteDateRange: { from: '2026-11-01', through: '2026-11-30' },
			sort: { key: null, dir: 'asc' },
			columns: { preset: null, visible: ['patient', 'billed', 'status'] }
		};

		const projected = projectReportDefaultViewToUrl(saved, today);
		const url = new URL(projected, 'http://localhost');
		const sp = url.searchParams;

		expect(url.pathname).toBe('/report');
		expect(sp.get('startDate')).toBe('2026-09-20');
		expect(sp.get('endDate')).toBe('2026-12-18');
		expect(sp.get('includeClosed')).toBe('true');
		expect(sp.get('dateMode')).toBe('service');
		expect(sp.get('sortKey')).toBe('service_date');
		expect(sp.get('sortDir')).toBe('asc');
		expect(sp.get('cols')).toBe('patient,billed,status');
		expect(sp.get('preset')).toBeNull();
		expect(sp.get('st')).toBe('closed');
		expect(sp.get('ins')).toBe('2,8');
		expect(sp.get('lbl')).toBe('5,11');
		expect(sp.get('fuu')).toBe('overdue');
		expect(sp.get('fus')).toBe('2026-10-01');
		expect(sp.get('fue')).toBe('2026-10-31');
		expect(sp.get('sds')).toBe('2026-09-01');
		expect(sp.get('sde')).toBe('2026-09-30');
		expect(sp.get('bmin')).toBe('0');
		expect(sp.get('bmax')).toBe('999.95');
		expect(sp.get('lns')).toBe('2026-11-01');
		expect(sp.get('lne')).toBe('2026-11-30');
		expect(sp.has('pf')).toBe(false);
		expect(sp.has('nf')).toBe(false);
		expect(sp.has('sf')).toBe(false);

		const roundTripped = parseExplicitReportQuery(sp, today);
		expect(roundTripped).toMatchObject({
			showAll: false,
			startDate: '2026-09-20',
			endDate: '2026-12-18',
			includeClosed: true,
			dateMode: 'service',
			sortKey: 'service_date',
			sortDir: 'asc',
			visibleCols: ['patient', 'billed', 'status'],
			activePreset: null,
			statusFilter: 'closed',
			insuranceIds: [2, 8],
			labelIds: [5, 11],
			followUpUrgency: 'overdue',
			followUpStart: '2026-10-01',
			followUpEnd: '2026-10-31',
			serviceDateStart: '2026-09-01',
			serviceDateEnd: '2026-09-30',
			billedMin: 0,
			billedMax: 999.95,
			noteStart: '2026-11-01',
			noteEnd: '2026-11-30'
		});
	});

	it('preserves omitted server-scope params on shallow edits while leaving an explicit URL after Clear', () => {
		const partial = new URL('http://localhost/report?pf=Jane&sf=1');
		const appliedScope = extractAppliedReportScopeQuery(partial.searchParams);

		const afterClear = buildReportShallowEditUrl(partial, appliedScope, {
			sortKey: 'last_note',
			sortDir: 'desc',
			visibleCols: BUILT_IN_REPORT_DEFAULT_VIEW.columns.visible,
			patientFilter: '',
			noteFilter: '',
			insuranceIds: [],
			labelIds: [],
			showFilters: false,
			followUpUrgency: 'all',
			followUpStart: '',
			followUpEnd: '',
			serviceDateStart: '',
			serviceDateEnd: '',
			billedMin: null,
			billedMax: null,
			noteStart: '',
			noteEnd: '',
			statusFilter: 'all'
		});

		expect(hasRecognizedReportQuery(afterClear.searchParams)).toBe(true);
		expect(afterClear.searchParams.has('startDate')).toBe(false);
		expect(afterClear.searchParams.has('endDate')).toBe(false);
		expect(afterClear.searchParams.has('all')).toBe(false);
		expect(afterClear.searchParams.has('includeClosed')).toBe(false);
		expect(afterClear.searchParams.has('dateMode')).toBe(false);
		expect(afterClear.searchParams.get('sortKey')).toBe('last_note');
		expect(afterClear.searchParams.get('sortDir')).toBe('desc');
		expect(afterClear.searchParams.get('preset')).toBe('all');
	});

	it('builds complete explicit URLs for Generate Report including pf, nf, and sf', () => {
		const generated = buildCompleteReportUrl(
			'http://localhost/report',
			{
				showAll: true,
				startDate: '',
				endDate: '',
				includeClosed: true,
				dateMode: 'service',
				sortKey: 'patient',
				sortDir: 'asc',
				visibleCols: ['patient', 'status'],
				patientFilter: '  Doe ',
				noteFilter: 'appeal',
				insuranceIds: [3],
				labelIds: [4],
				showFilters: true,
				followUpUrgency: 'today',
				followUpStart: '2026-12-01',
				followUpEnd: '2026-12-31',
				serviceDateStart: '2026-01-01',
				serviceDateEnd: '2026-01-31',
				billedMin: 10,
				billedMax: 200,
				noteStart: '2026-06-01',
				noteEnd: '2026-06-30',
				statusFilter: 'open'
			},
			'2026-12-18'
		);

		const parsed = parseExplicitReportQuery(generated.searchParams, '2026-12-18');
		expect(parsed).toMatchObject({
			showAll: true,
			startDate: '',
			endDate: '',
			includeClosed: true,
			dateMode: 'service',
			sortKey: 'patient',
			sortDir: 'asc',
			visibleCols: ['patient', 'status'],
			patientFilter: 'Doe',
			noteFilter: 'appeal',
			insuranceIds: [3],
			labelIds: [4],
			showFilters: true,
			followUpUrgency: 'today',
			followUpStart: '2026-12-01',
			followUpEnd: '2026-12-31',
			serviceDateStart: '2026-01-01',
			serviceDateEnd: '2026-01-31',
			billedMin: 10,
			billedMax: 200,
			noteStart: '2026-06-01',
			noteEnd: '2026-06-30',
			statusFilter: 'open'
		});
	});
});
