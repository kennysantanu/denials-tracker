import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_REPORT_DEFAULT_VIEW, type ReportDefaultView } from '$lib/report/defaultView';

const {
	mockRequirePermission,
	mockClinicToday,
	mockLoadReportDefaultViewPreference,
	mockGetReportData,
	mockGetOpenFollowUps,
	mockGetNoFollowUpDenials,
	mockGetInsurances,
	mockGetLabels,
	mockLogAudit
} = vi.hoisted(() => ({
	mockRequirePermission: vi.fn(),
	mockClinicToday: vi.fn(),
	mockLoadReportDefaultViewPreference: vi.fn(),
	mockGetReportData: vi.fn(),
	mockGetOpenFollowUps: vi.fn(),
	mockGetNoFollowUpDenials: vi.fn(),
	mockGetInsurances: vi.fn(),
	mockGetLabels: vi.fn(),
	mockLogAudit: vi.fn()
}));

vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args)
}));
vi.mock('$lib/server/clinicDate', () => ({
	clinicToday: (...args: unknown[]) => mockClinicToday(...args)
}));
vi.mock('$lib/server/db/preferences', () => ({
	loadReportDefaultViewPreference: (...args: unknown[]) =>
		mockLoadReportDefaultViewPreference(...args)
}));
vi.mock('$lib/server/db/reports', () => ({
	getReportData: (...args: unknown[]) => mockGetReportData(...args)
}));
vi.mock('$lib/server/db/followups', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/db/followups')>(
		'$lib/server/db/followups'
	);
	return {
		...actual,
		getOpenFollowUps: (...args: unknown[]) => mockGetOpenFollowUps(...args),
		getNoFollowUpDenials: (...args: unknown[]) => mockGetNoFollowUpDenials(...args)
	};
});
vi.mock('$lib/server/db/insurances', () => ({
	getInsurances: (...args: unknown[]) => mockGetInsurances(...args)
}));
vi.mock('$lib/server/db/labels', () => ({
	getLabels: (...args: unknown[]) => mockGetLabels(...args)
}));
vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));

import { load } from './+page.server';

function makeEvent(
	path: string,
	options: {
		user?: { id: string } | null;
		effectivePermissions?: Record<string, boolean>;
	} = {}
) {
	return {
		url: new URL(`http://localhost${path}`),
		locals: {
			supabase: { marker: 'auth-client' },
			getUser: vi.fn().mockResolvedValue('user' in options ? options.user : { id: 'user-1' }),
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '127.0.0.1'
		},
		parent: vi.fn().mockResolvedValue({
			effectivePermissions: options.effectivePermissions ?? {
				'report.read': true,
				'insurance.read': true,
				'label.read': true
			}
		})
	} as any;
}

const PERSONAL_VIEW: ReportDefaultView = {
	...BUILT_IN_REPORT_DEFAULT_VIEW,
	dateMode: 'service',
	dateRange: { kind: 'this_year' },
	includeClosed: true,
	status: 'open',
	insuranceIds: [5],
	labelIds: [9],
	sort: { key: 'billed', dir: 'asc' },
	columns: { preset: 'billing', visible: ['patient', 'service_date', 'billed', 'insurances'] }
};

beforeEach(() => {
	vi.clearAllMocks();
	mockClinicToday.mockReturnValue('2026-12-18');
	mockRequirePermission.mockResolvedValue(undefined);
	mockLoadReportDefaultViewPreference.mockResolvedValue({
		available: true,
		preferenceId: 22,
		effectiveView: BUILT_IN_REPORT_DEFAULT_VIEW,
		effectiveSource: 'builtin',
		hasPersonalOverride: false,
		personalView: null,
		personalInvalid: false,
		systemView: null,
		systemInvalid: false
	});
	mockGetReportData.mockResolvedValue({ data: [], error: null });
	mockGetOpenFollowUps.mockResolvedValue({ data: [], error: null });
	mockGetNoFollowUpDenials.mockResolvedValue({ data: [], error: null });
	mockGetInsurances.mockResolvedValue({
		data: [{ id: 5, name: 'Blue Shield' }],
		error: null
	});
	mockGetLabels.mockResolvedValue({
		data: [{ id: 9, label_name: 'Urgent', bg_color: '#fee2e2', txt_color: '#991b1b' }],
		error: null
	});
});

describe('/report +page.server.ts', () => {
	it('enforces authentication and report.read before preference, catalog, and report data queries', async () => {
		await expect(load(makeEvent('/report', { user: null }))).rejects.toMatchObject({
			status: 303,
			location: '/signin'
		});
		expect(mockRequirePermission).not.toHaveBeenCalled();
		expect(mockLoadReportDefaultViewPreference).not.toHaveBeenCalled();
		expect(mockGetReportData).not.toHaveBeenCalled();

		mockRequirePermission.mockImplementationOnce(async () => {
			error(403, 'Forbidden');
		});
		await expect(load(makeEvent('/report?sortKey=billed'))).rejects.toMatchObject({ status: 403 });
		expect(mockLoadReportDefaultViewPreference).not.toHaveBeenCalled();
		expect(mockGetReportData).not.toHaveBeenCalled();
		expect(mockGetInsurances).not.toHaveBeenCalled();
		expect(mockGetLabels).not.toHaveBeenCalled();
	});

	it('redirects bare and unrelated-query landings with 303 across personal, system, and builtin sources without running report data queries', async () => {
		for (const source of ['personal', 'system', 'builtin'] as const) {
			vi.clearAllMocks();
			mockClinicToday.mockReturnValue('2026-12-18');
			mockRequirePermission.mockResolvedValue(undefined);
			const effectiveView = source === 'builtin' ? BUILT_IN_REPORT_DEFAULT_VIEW : PERSONAL_VIEW;
			mockLoadReportDefaultViewPreference.mockResolvedValue({
				available: true,
				preferenceId: 22,
				effectiveView,
				effectiveSource: source,
				hasPersonalOverride: source === 'personal',
				personalView: source === 'personal' ? effectiveView : null,
				personalInvalid: false,
				systemView: source === 'system' ? effectiveView : null,
				systemInvalid: false
			});

			let thrown: any;
			try {
				await load(makeEvent(source === 'system' ? '/report?source=nav' : '/report'));
			} catch (err) {
				thrown = err;
			}

			expect(thrown).toMatchObject({ status: 303 });
			const redirectUrl = new URL(thrown.location, 'http://localhost');
			expect(redirectUrl.pathname).toBe('/report');
			expect(redirectUrl.searchParams.has('pf')).toBe(false);
			expect(redirectUrl.searchParams.has('nf')).toBe(false);
			expect(redirectUrl.searchParams.has('sf')).toBe(false);

			if (source === 'builtin') {
				expect(redirectUrl.searchParams.get('startDate')).toBe('2026-11-19');
				expect(redirectUrl.searchParams.get('endDate')).toBe('2026-12-18');
				expect(redirectUrl.searchParams.get('dateMode')).toBe('lastNote');
				expect(redirectUrl.searchParams.get('sortKey')).toBe('last_note');
				expect(redirectUrl.searchParams.get('preset')).toBe('all');
			} else {
				expect(redirectUrl.searchParams.get('startDate')).toBe('2026-01-01');
				expect(redirectUrl.searchParams.get('endDate')).toBe('2026-12-31');
				expect(redirectUrl.searchParams.get('includeClosed')).toBe('true');
				expect(redirectUrl.searchParams.get('dateMode')).toBe('service');
				expect(redirectUrl.searchParams.get('sortKey')).toBe('billed');
				expect(redirectUrl.searchParams.get('sortDir')).toBe('asc');
				expect(redirectUrl.searchParams.get('preset')).toBe('billing');
				expect(redirectUrl.searchParams.get('ins')).toBe('5');
				expect(redirectUrl.searchParams.get('lbl')).toBe('9');
			}

			expect(mockGetReportData).not.toHaveBeenCalled();
			expect(mockGetOpenFollowUps).not.toHaveBeenCalled();
			expect(mockGetNoFollowUpDenials).not.toHaveBeenCalled();
			expect(mockGetInsurances).not.toHaveBeenCalled();
			expect(mockGetLabels).not.toHaveBeenCalled();

			expect(mockLogAudit).toHaveBeenCalledWith(
				expect.objectContaining({ actorRef: 'user-1' }),
				'view',
				'report',
				null,
				expect.objectContaining({
					defaultSource: source,
					phase: 'landing_redirect'
				})
			);
			const logged = JSON.stringify(mockLogAudit.mock.calls[0][4]);
			expect(logged).not.toContain('insuranceIds');
			expect(logged).not.toContain('labelIds');
		}
	});

	it('falls back cleanly on invalid personal, invalid system, or missing seed on bare landing', async () => {
		mockLoadReportDefaultViewPreference.mockResolvedValueOnce({
			available: false,
			preferenceId: null,
			effectiveView: BUILT_IN_REPORT_DEFAULT_VIEW,
			effectiveSource: 'builtin',
			hasPersonalOverride: false,
			personalView: null,
			personalInvalid: false,
			systemView: null,
			systemInvalid: false
		});

		await expect(load(makeEvent('/report'))).rejects.toMatchObject({
			status: 303,
			location: expect.stringContaining('startDate=2026-11-19&endDate=2026-12-18')
		});
		expect(mockGetReportData).not.toHaveBeenCalled();
	});

	it('skips preference lookup for explicit requests and passes applied bounds (including empty bounds for all=1) to getReportData', async () => {
		const res = (await load(makeEvent('/report?all=1&includeClosed=true&dateMode=service'))) as any;

		expect(mockLoadReportDefaultViewPreference).not.toHaveBeenCalled();
		expect(mockGetReportData).toHaveBeenCalledWith(expect.anything(), {
			startDate: '',
			endDate: '',
			includeClosed: true,
			dateMode: 'service'
		});
		expect(res.showAll).toBe(true);
		expect(res.startDate).toBe('');
		expect(res.endDate).toBe('');
		expect(res.today).toBe('2026-12-18');
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'user-1' }),
			'view',
			'report',
			null,
			{
				startDate: '',
				endDate: '',
				includeClosed: true,
				dateMode: 'service',
				defaultSource: 'explicit',
				phase: 'render'
			}
		);
	});

	it('resolves selected catalog names when permitted, skips when unpermitted, and distinguishes missing options from lookup errors', async () => {
		// Permitted: resolves names even when outside reportData, distinguishes missing ID 99
		const permitted = (await load(makeEvent('/report?ins=5,99&lbl=9,77'))) as any;
		expect(mockGetInsurances).toHaveBeenCalledTimes(1);
		expect(mockGetLabels).toHaveBeenCalledTimes(1);
		expect(permitted.catalogLookups).toEqual({
			insurances: { status: 'ok', names: { 5: 'Blue Shield' } },
			labels: { status: 'ok', names: { 9: 'Urgent' } }
		});

		// Unpermitted: report still loads, catalog queries skipped, access_limited returned
		vi.clearAllMocks();
		mockClinicToday.mockReturnValue('2026-12-18');
		mockRequirePermission.mockResolvedValue(undefined);
		mockGetReportData.mockResolvedValue({ data: [], error: null });
		mockGetOpenFollowUps.mockResolvedValue({ data: [], error: null });
		mockGetNoFollowUpDenials.mockResolvedValue({ data: [], error: null });

		const limited = (await load(
			makeEvent('/report?ins=5&lbl=9', {
				effectivePermissions: { 'report.read': true }
			})
		)) as any;
		expect(mockGetInsurances).not.toHaveBeenCalled();
		expect(mockGetLabels).not.toHaveBeenCalled();
		expect(limited.catalogLookups).toEqual({
			insurances: { status: 'access_limited', names: {} },
			labels: { status: 'access_limited', names: {} }
		});

		// Permitted but DB error: status is 'error'
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mockGetInsurances.mockResolvedValueOnce({ data: null, error: { code: '50000' } });
		mockGetLabels.mockResolvedValueOnce({ data: null, error: { code: '50000' } });
		const failed = (await load(makeEvent('/report?ins=5&lbl=9'))) as any;
		expect(failed.catalogLookups).toEqual({
			insurances: { status: 'error', names: {} },
			labels: { status: 'error', names: {} }
		});
		errSpy.mockRestore();
	});
});
