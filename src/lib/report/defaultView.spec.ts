import { describe, expect, it } from 'vitest';
import { clinicToday } from '$lib/server/clinicDate';
import {
	BUILT_IN_REPORT_DEFAULT_VIEW,
	canonicalizeReportColumns,
	deriveReportColumnPreset,
	encodeReportDefaultView,
	normalizeBilledAmount,
	parseBilledAmountString,
	parseReportDefaultViewFormData,
	parseReportDefaultViewJson,
	resolveEffectiveReportSortKey,
	resolveReportDatePreset,
	resolveReportDateRange,
	validateReportDefaultView,
	type ReportDefaultView
} from './defaultView';

function makeValidView(overrides: Partial<ReportDefaultView> = {}): ReportDefaultView {
	return {
		...BUILT_IN_REPORT_DEFAULT_VIEW,
		...overrides
	};
}

describe('Report default view codec (v1)', () => {
	it('validates and canonicalizes the built-in view and full valid configurations', () => {
		const builtInRes = validateReportDefaultView(BUILT_IN_REPORT_DEFAULT_VIEW);
		expect(builtInRes).toEqual({ ok: true, value: BUILT_IN_REPORT_DEFAULT_VIEW });

		const customRes = validateReportDefaultView({
			version: 1,
			dateMode: 'service',
			dateRange: { kind: 'custom', from: '2026-01-01', through: '2026-01-31' },
			includeClosed: true,
			status: 'closed',
			insuranceIds: [12, 3, 12, 7],
			labelIds: [9, 2, 9],
			followUpUrgency: 'overdue',
			followUpDateRange: { from: '2026-02-01', through: null },
			serviceDateRange: { from: null, through: '2026-03-15' },
			billed: { min: 0, max: 1250.5 },
			noteDateRange: { from: '2026-01-10', through: '2026-01-10' },
			sort: { key: 'status', dir: 'asc' },
			columns: {
				preset: null,
				visible: ['last_note', 'patient']
			}
		});

		expect(customRes.ok).toBe(true);
		if (customRes.ok) {
			expect(customRes.value.insuranceIds).toEqual([3, 7, 12]);
			expect(customRes.value.labelIds).toEqual([2, 9]);
			expect(customRes.value.billed).toEqual({ min: 0, max: 1250.5 });
			expect(customRes.value.columns).toEqual({
				preset: null,
				visible: ['patient', 'last_note']
			});
			// Sort column may be hidden
			expect(customRes.value.sort).toEqual({ key: 'status', dir: 'asc' });
		}
	});

	it('rejects unknown keys at top level and inside every nested object', () => {
		const topLevel = validateReportDefaultView({
			...BUILT_IN_REPORT_DEFAULT_VIEW,
			pf: 'Jane'
		});
		expect(topLevel.ok).toBe(false);

		const nestedCases = [
			{ dateRange: { kind: 'last_30', extra: true } },
			{ dateRange: { kind: 'custom', from: '2026-01-01', through: '2026-01-02', extra: 1 } },
			{ followUpDateRange: { from: null, through: null, extra: 1 } },
			{ serviceDateRange: { from: null, through: null, extra: 1 } },
			{ billed: { min: null, max: null, currency: 'USD' } },
			{ noteDateRange: { from: null, through: null, extra: 1 } },
			{ sort: { key: null, dir: 'desc', extra: 1 } },
			{
				columns: {
					preset: 'all',
					visible: [...BUILT_IN_REPORT_DEFAULT_VIEW.columns.visible],
					extra: 1
				}
			}
		];

		for (const patch of nestedCases) {
			const res = validateReportDefaultView({
				...BUILT_IN_REPORT_DEFAULT_VIEW,
				...patch
			});
			expect(res.ok).toBe(false);
		}
	});

	it('rejects missing required fields and unsupported versions', () => {
		expect(validateReportDefaultView({ ...BUILT_IN_REPORT_DEFAULT_VIEW, version: 2 }).ok).toBe(
			false
		);

		const { status: _omitted, ...withoutStatus } = BUILT_IN_REPORT_DEFAULT_VIEW;
		expect(validateReportDefaultView(withoutStatus).ok).toBe(false);
	});

	it('rejects status "closed" when includeClosed is false', () => {
		const res = validateReportDefaultView(
			makeValidView({ includeClosed: false, status: 'closed' })
		);
		expect(res.ok).toBe(false);
		if (!res.ok) {
			expect(res.error).toMatch(/closed/i);
		}

		const allowed = validateReportDefaultView(
			makeValidView({ includeClosed: true, status: 'closed' })
		);
		expect(allowed.ok).toBe(true);
	});

	it('validates calendar dates, custom ranges, and open-ended ranges strictly', () => {
		// Invalid calendar dates
		expect(
			validateReportDefaultView(
				makeValidView({
					dateRange: { kind: 'custom', from: '2026-02-30', through: '2026-03-01' }
				})
			).ok
		).toBe(false);

		// Reversed custom date range
		expect(
			validateReportDefaultView(
				makeValidView({
					dateRange: { kind: 'custom', from: '2026-12-20', through: '2026-12-10' }
				})
			).ok
		).toBe(false);

		// Reversed open ranges
		expect(
			validateReportDefaultView(
				makeValidView({
					followUpDateRange: { from: '2026-05-10', through: '2026-05-01' }
				})
			).ok
		).toBe(false);
		expect(
			validateReportDefaultView(
				makeValidView({
					serviceDateRange: { from: '2026-05-10', through: '2026-05-01' }
				})
			).ok
		).toBe(false);
		expect(
			validateReportDefaultView(
				makeValidView({
					noteDateRange: { from: '2026-05-10', through: '2026-05-01' }
				})
			).ok
		).toBe(false);

		// Equal bounds are valid
		expect(
			validateReportDefaultView(
				makeValidView({
					dateRange: { kind: 'custom', from: '2026-02-28', through: '2026-02-28' }
				})
			).ok
		).toBe(true);
	});

	it('validates positive safe integer IDs and nonnegative safe-cent billed amounts', () => {
		for (const badIds of [[0], [-1], [1.5], [Number.MAX_SAFE_INTEGER + 1], ['1' as any]]) {
			expect(validateReportDefaultView(makeValidView({ insuranceIds: badIds })).ok).toBe(false);
			expect(validateReportDefaultView(makeValidView({ labelIds: badIds })).ok).toBe(false);
		}

		expect(normalizeBilledAmount(0)).toBe(0);
		expect(normalizeBilledAmount(-0)).toBe(0);
		expect(normalizeBilledAmount(19.99)).toBe(19.99);
		expect(normalizeBilledAmount(1.234)).toBeNull();
		expect(normalizeBilledAmount(1.005)).toBeNull();
		expect(normalizeBilledAmount(-0.01)).toBeNull();
		expect(normalizeBilledAmount(Number.NaN)).toBeNull();
		expect(normalizeBilledAmount(Number.POSITIVE_INFINITY)).toBeNull();
		expect(normalizeBilledAmount(90071992547410)).toBeNull();

		expect(parseBilledAmountString('0')).toBe(0);
		expect(parseBilledAmountString('42.50')).toBe(42.5);
		expect(parseBilledAmountString('42.555')).toBeNull();
		expect(parseBilledAmountString('-5')).toBeNull();
		expect(parseBilledAmountString('1e4')).toBeNull();

		// min > max rejected
		expect(validateReportDefaultView(makeValidView({ billed: { min: 100.01, max: 100 } })).ok).toBe(
			false
		);
		// min === max accepted
		expect(validateReportDefaultView(makeValidView({ billed: { min: 50, max: 50 } })).ok).toBe(
			true
		);
	});

	it('enforces column uniqueness, nonemptiness, canonical order, and preset consistency', () => {
		// Empty columns rejected
		expect(
			validateReportDefaultView(makeValidView({ columns: { preset: null, visible: [] } })).ok
		).toBe(false);

		// Duplicate columns rejected
		expect(
			validateReportDefaultView(
				makeValidView({ columns: { preset: null, visible: ['patient', 'patient'] } })
			).ok
		).toBe(false);

		// Preset disagrees with column set (all has 7 columns, not 8 with status)
		expect(
			validateReportDefaultView(
				makeValidView({
					columns: {
						preset: 'all',
						visible: [
							'patient',
							'service_date',
							'follow_up_date',
							'billed',
							'insurances',
							'labels',
							'last_note',
							'status'
						]
					}
				})
			).ok
		).toBe(false);

		// Column set matching billing preset must declare preset: 'billing', not null
		expect(
			validateReportDefaultView(
				makeValidView({
					columns: {
						preset: null,
						visible: ['patient', 'service_date', 'billed', 'insurances']
					}
				})
			).ok
		).toBe(false);

		// Scrambled billing columns with preset: 'billing' canonicalize to ALL_COLS order
		const scrambled = validateReportDefaultView(
			makeValidView({
				columns: {
					preset: 'billing',
					visible: ['insurances', 'billed', 'patient', 'service_date']
				}
			})
		);
		expect(scrambled.ok).toBe(true);
		if (scrambled.ok) {
			expect(scrambled.value.columns).toEqual({
				preset: 'billing',
				visible: ['patient', 'service_date', 'billed', 'insurances']
			});
		}

		expect(canonicalizeReportColumns(['status', 'patient'])).toEqual(['patient', 'status']);
		expect(deriveReportColumnPreset(['patient', 'status'])).toBeNull();
		expect(deriveReportColumnPreset(BUILT_IN_REPORT_DEFAULT_VIEW.columns.visible)).toBe('all');
	});

	it('resolves all five relative date presets accurately using clinic calendar dates', () => {
		expect(resolveReportDatePreset('today', '2026-12-18')).toEqual({
			from: '2026-12-18',
			through: '2026-12-18'
		});
		expect(resolveReportDatePreset('last_30', '2026-12-18')).toEqual({
			from: '2026-11-19',
			through: '2026-12-18'
		});
		expect(resolveReportDatePreset('last_90', '2026-12-18')).toEqual({
			from: '2026-09-20',
			through: '2026-12-18'
		});
		expect(resolveReportDatePreset('this_year', '2026-12-18')).toEqual({
			from: '2026-01-01',
			through: '2026-12-31'
		});
		expect(resolveReportDatePreset('last_year', '2026-12-18')).toEqual({
			from: '2025-01-01',
			through: '2025-12-31'
		});

		expect(resolveReportDateRange({ kind: 'all' }, '2026-12-18')).toEqual({
			all: true,
			startDate: '',
			endDate: ''
		});
		expect(
			resolveReportDateRange(
				{ kind: 'custom', from: '2026-02-01', through: '2026-02-28' },
				'2026-12-18'
			)
		).toEqual({
			all: false,
			startDate: '2026-02-01',
			endDate: '2026-02-28'
		});
	});

	it('resolves clinic day near Los Angeles midnight when UTC is already the next day', () => {
		const beforeMidnightLa = clinicToday(new Date('2026-12-19T07:59:59Z'));
		expect(beforeMidnightLa).toBe('2026-12-18');
		expect(resolveReportDatePreset('last_30', beforeMidnightLa)).toEqual({
			from: '2026-11-19',
			through: '2026-12-18'
		});

		const atMidnightLa = clinicToday(new Date('2026-12-19T08:00:00Z'));
		expect(atMidnightLa).toBe('2026-12-19');
		expect(resolveReportDatePreset('last_30', atMidnightLa)).toEqual({
			from: '2026-11-20',
			through: '2026-12-19'
		});
	});

	it('resolves effective sort key from date mode when sort.key is null', () => {
		expect(resolveEffectiveReportSortKey(null, 'lastNote')).toBe('last_note');
		expect(resolveEffectiveReportSortKey(null, 'service')).toBe('service_date');
		expect(resolveEffectiveReportSortKey('billed', 'lastNote')).toBe('billed');
	});

	it('parses JSON strings and encodes canonically', () => {
		expect(parseReportDefaultViewJson(null).ok).toBe(false);
		expect(parseReportDefaultViewJson('').ok).toBe(false);
		expect(parseReportDefaultViewJson('{bad').ok).toBe(false);

		const encoded = encodeReportDefaultView(BUILT_IN_REPORT_DEFAULT_VIEW);
		expect(parseReportDefaultViewJson(encoded)).toEqual({
			ok: true,
			value: BUILT_IN_REPORT_DEFAULT_VIEW
		});
	});

	it('parses FormData for Settings saves and rejects invalid combinations', () => {
		const invalidClosed = new FormData();
		invalidClosed.set('dateMode', 'lastNote');
		invalidClosed.set('dateRangeKind', 'last_30');
		invalidClosed.set('status', 'closed');
		invalidClosed.append('visibleCols', 'patient');
		expect(parseReportDefaultViewFormData(invalidClosed).ok).toBe(false);

		const validForm = new FormData();
		validForm.set('dateMode', 'service');
		validForm.set('dateRangeKind', 'this_year');
		validForm.set('includeClosed', 'true');
		validForm.set('status', 'closed');
		validForm.append('insuranceIds', '12');
		validForm.append('insuranceIds', '4');
		validForm.append('labelIds', '7');
		validForm.set('followUpUrgency', 'this_week');
		validForm.set('billedMin', '0');
		validForm.set('billedMax', '500.25');
		validForm.set('sortKey', '');
		validForm.set('sortDir', 'asc');
		validForm.append('visibleCols', 'status');
		validForm.append('visibleCols', 'patient');

		const parsed = parseReportDefaultViewFormData(validForm);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.value).toEqual({
				version: 1,
				dateMode: 'service',
				dateRange: { kind: 'this_year' },
				includeClosed: true,
				status: 'closed',
				insuranceIds: [4, 12],
				labelIds: [7],
				followUpUrgency: 'this_week',
				followUpDateRange: { from: null, through: null },
				serviceDateRange: { from: null, through: null },
				billed: { min: 0, max: 500.25 },
				noteDateRange: { from: null, through: null },
				sort: { key: null, dir: 'asc' },
				columns: { preset: null, visible: ['patient', 'status'] }
			});
		}
	});
});
