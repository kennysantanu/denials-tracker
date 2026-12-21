import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { resolveReportDateRange } from '$lib/report/defaultView';
import {
	hasRecognizedReportQuery,
	parseExplicitReportQuery,
	projectReportDefaultViewToUrl
} from '$lib/report/query';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import { requirePermission } from '$lib/server/authz';
import { clinicToday } from '$lib/server/clinicDate';
import { getOpenFollowUps, getNoFollowUpDenials, groupFollowUps } from '$lib/server/db/followups';
import type { FollowUpDenial } from '$lib/server/db/followups';
import { getInsurances } from '$lib/server/db/insurances';
import { getLabels } from '$lib/server/db/labels';
import { loadReportDefaultViewPreference } from '$lib/server/db/preferences';
import { getReportData } from '$lib/server/db/reports';

export type ReportCatalogLookupStatus = 'ok' | 'access_limited' | 'error';

export interface ReportSelectedCatalogLookup {
	status: ReportCatalogLookupStatus;
	names: Record<number, string>;
}

export const load: PageServerLoad = async (event) => {
	const { locals, url } = event;
	const user = await locals.getUser();
	if (!user) redirect(303, '/signin');

	await requirePermission(event, 'report.read', { resourceType: 'report' });

	const today = clinicToday();

	if (!hasRecognizedReportQuery(url.searchParams)) {
		const defaultViewState = await loadReportDefaultViewPreference(locals.supabase, user.id);
		const targetUrl = projectReportDefaultViewToUrl(defaultViewState.effectiveView, today);
		const resolvedRange = resolveReportDateRange(defaultViewState.effectiveView.dateRange, today);

		logAudit(buildEventContext(locals, user.id), 'view', 'report', null, {
			startDate: resolvedRange.startDate,
			endDate: resolvedRange.endDate,
			includeClosed: defaultViewState.effectiveView.includeClosed,
			dateMode: defaultViewState.effectiveView.dateMode,
			defaultSource: defaultViewState.effectiveSource,
			phase: 'landing_redirect'
		});

		redirect(303, targetUrl);
	}

	const query = parseExplicitReportQuery(url.searchParams, today);
	const parentData = await event.parent();
	const effectivePermissions = parentData?.effectivePermissions ?? {};
	const canReadInsurances = effectivePermissions['insurance.read'] === true;
	const canReadLabels = effectivePermissions['label.read'] === true;

	const shouldLookupInsurances = canReadInsurances && query.insuranceIds.length > 0;
	const shouldLookupLabels = canReadLabels && query.labelIds.length > 0;

	const [reportResult, followUpsResult, noDateResult, insurancesResult, labelsResult] =
		await Promise.all([
			getReportData(locals.supabase, {
				startDate: query.startDate,
				endDate: query.endDate,
				includeClosed: query.includeClosed,
				dateMode: query.dateMode
			}),
			getOpenFollowUps(locals.supabase),
			getNoFollowUpDenials(locals.supabase),
			shouldLookupInsurances ? getInsurances(locals.supabase) : Promise.resolve(null),
			shouldLookupLabels ? getLabels(locals.supabase) : Promise.resolve(null)
		]);

	if (reportResult.error) error(500, 'Failed to load report data');

	let insuranceLookup: ReportSelectedCatalogLookup;
	if (!canReadInsurances) {
		insuranceLookup = { status: 'access_limited', names: {} };
	} else if (insurancesResult?.error) {
		console.error('[report] Failed to load selected insurance names', {
			code: insurancesResult.error.code
		});
		insuranceLookup = { status: 'error', names: {} };
	} else {
		const selectedSet = new Set(query.insuranceIds);
		const names: Record<number, string> = {};
		for (const ins of insurancesResult?.data ?? []) {
			if (selectedSet.has(ins.id)) {
				names[ins.id] = ins.name;
			}
		}
		insuranceLookup = { status: 'ok', names };
	}

	let labelLookup: ReportSelectedCatalogLookup;
	if (!canReadLabels) {
		labelLookup = { status: 'access_limited', names: {} };
	} else if (labelsResult?.error) {
		console.error('[report] Failed to load selected label names', {
			code: labelsResult.error.code
		});
		labelLookup = { status: 'error', names: {} };
	} else {
		const selectedSet = new Set(query.labelIds);
		const names: Record<number, string> = {};
		for (const lbl of labelsResult?.data ?? []) {
			if (selectedSet.has(lbl.id)) {
				names[lbl.id] = lbl.label_name;
			}
		}
		labelLookup = { status: 'ok', names };
	}

	const grouped = groupFollowUps((followUpsResult.data ?? []) as unknown as FollowUpDenial[]);
	grouped.noDate = (noDateResult.data ?? []) as unknown as FollowUpDenial[];

	logAudit(buildEventContext(locals, user.id), 'view', 'report', null, {
		startDate: query.startDate,
		endDate: query.endDate,
		includeClosed: query.includeClosed,
		dateMode: query.dateMode,
		defaultSource: 'explicit',
		phase: 'render'
	});

	return {
		reportData: reportResult.data ?? [],
		startDate: query.startDate,
		endDate: query.endDate,
		showAll: query.showAll,
		includeClosed: query.includeClosed,
		dateMode: query.dateMode,
		today,
		query,
		catalogLookups: {
			insurances: insuranceLookup,
			labels: labelLookup
		},
		grouped
	};
};
