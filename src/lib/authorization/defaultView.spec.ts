import { describe, expect, it } from 'vitest';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_VERSION,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
	areDefaultViewsEqual,
	encodeAuthorizationsDefaultView,
	parseAuthorizationsDefaultViewFormData,
	parseAuthorizationsDefaultViewJson,
	projectTrackerFiltersToDefaultView,
	resolveAuthorizationsDefaultView,
	type AuthorizationsDefaultView
} from './defaultView';

const SAMPLE_VIEW: AuthorizationsDefaultView = {
	version: AUTHORIZATIONS_DEFAULT_VIEW_VERSION,
	facilityId: 4,
	insuranceId: 9,
	closed: 'closed',
	status: 'active',
	progress: 'requested',
	renewalWindow: { kind: 'this_month' },
	sort: { key: 'qty', dir: 'desc' },
	pageSize: 50
};

describe('authorizations default view codec', () => {
	it('round-trips a valid version 1 view JSON', () => {
		const encoded = encodeAuthorizationsDefaultView(SAMPLE_VIEW);
		const parsed = parseAuthorizationsDefaultViewJson(encoded);
		expect(parsed).toEqual({ ok: true, value: SAMPLE_VIEW });
		expect(areDefaultViewsEqual(SAMPLE_VIEW, parsed.ok ? parsed.value : null)).toBe(true);
	});

	it('forces closed to open for overdue on both read and write while honoring closed for other windows', () => {
		const rawOverdueClosed = JSON.stringify({
			...SAMPLE_VIEW,
			closed: 'closed',
			renewalWindow: { kind: 'overdue' }
		});
		const parsed = parseAuthorizationsDefaultViewJson(rawOverdueClosed);
		expect(parsed.ok).toBe(true);
		if (parsed.ok) {
			expect(parsed.value.closed).toBe('open');
		}

		const encoded = encodeAuthorizationsDefaultView({
			...SAMPLE_VIEW,
			closed: 'all',
			renewalWindow: { kind: 'overdue' }
		});
		expect(JSON.parse(encoded).closed).toBe('open');

		for (const kind of ['none', 'this_month', 'next_30_days'] as const) {
			const result = parseAuthorizationsDefaultViewJson(
				JSON.stringify({ ...SAMPLE_VIEW, closed: 'closed', renewalWindow: { kind } })
			);
			expect(result.ok).toBe(true);
			if (result.ok) {
				expect(result.value.closed).toBe('closed');
			}
		}

		const customClosed = parseAuthorizationsDefaultViewJson(
			JSON.stringify({
				...SAMPLE_VIEW,
				closed: 'closed',
				renewalWindow: { kind: 'custom', from: '2026-12-01', through: null }
			})
		);
		expect(customClosed.ok).toBe(true);
		if (customClosed.ok) {
			expect(customClosed.value.closed).toBe('closed');
		}
	});

	it('validates custom renewal ranges with one or both bounds and rejects invalid ranges', () => {
		expect(
			parseAuthorizationsDefaultViewJson(
				JSON.stringify({
					...SAMPLE_VIEW,
					renewalWindow: { kind: 'custom', from: '2026-12-01', through: '2026-12-01' }
				})
			).ok
		).toBe(true);

		expect(
			parseAuthorizationsDefaultViewJson(
				JSON.stringify({
					...SAMPLE_VIEW,
					renewalWindow: { kind: 'custom', from: null, through: '2026-12-31' }
				})
			).ok
		).toBe(true);

		expect(
			parseAuthorizationsDefaultViewJson(
				JSON.stringify({
					...SAMPLE_VIEW,
					renewalWindow: { kind: 'custom', from: null, through: null }
				})
			).ok
		).toBe(false);

		expect(
			parseAuthorizationsDefaultViewJson(
				JSON.stringify({
					...SAMPLE_VIEW,
					renewalWindow: { kind: 'custom', from: '2026-12-31', through: '2026-12-01' }
				})
			).ok
		).toBe(false);

		expect(
			parseAuthorizationsDefaultViewJson(
				JSON.stringify({
					...SAMPLE_VIEW,
					renewalWindow: { kind: 'custom', from: '2026-02-30', through: null }
				})
			).ok
		).toBe(false);
	});

	it('rejects missing fields, unsupported versions, unknown keys, and invalid values', () => {
		expect(parseAuthorizationsDefaultViewJson(null).ok).toBe(false);
		expect(parseAuthorizationsDefaultViewJson('   ').ok).toBe(false);
		expect(parseAuthorizationsDefaultViewJson('{bad json').ok).toBe(false);
		expect(
			parseAuthorizationsDefaultViewJson(JSON.stringify({ ...SAMPLE_VIEW, version: 2 })).ok
		).toBe(false);

		const { pageSize: _omitted, ...missingField } = SAMPLE_VIEW;
		expect(parseAuthorizationsDefaultViewJson(JSON.stringify(missingField)).ok).toBe(false);

		for (const extra of [
			{ search: 'Doe' },
			{ patientId: 12 },
			{ page: 2 },
			{ renewBefore: '2027-01-01' }
		]) {
			expect(
				parseAuthorizationsDefaultViewJson(JSON.stringify({ ...SAMPLE_VIEW, ...extra })).ok
			).toBe(false);
		}

		for (const badPatch of [
			{ facilityId: 0 },
			{ facilityId: -1 },
			{ facilityId: 1.5 },
			{ facilityId: '4' },
			{ facilityId: Number.MAX_SAFE_INTEGER + 2 },
			{ insuranceId: 0 },
			{ pageSize: 0 },
			{ pageSize: 101 },
			{ sort: { key: 'actions', dir: 'asc' } },
			{ sort: { key: 'patient', dir: 'up' } }
		]) {
			expect(
				parseAuthorizationsDefaultViewJson(JSON.stringify({ ...SAMPLE_VIEW, ...badPatch })).ok
			).toBe(false);
		}
	});

	it('resolves personal -> system -> built-in and skips malformed values in full', () => {
		const systemView: AuthorizationsDefaultView = {
			...BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			closed: 'open',
			pageSize: 50
		};

		const personalRes = resolveAuthorizationsDefaultView({
			personalRow: { user_value: encodeAuthorizationsDefaultView(SAMPLE_VIEW) },
			systemRaw: encodeAuthorizationsDefaultView(systemView)
		});
		expect(personalRes).toMatchObject({
			effectiveView: SAMPLE_VIEW,
			effectiveSource: 'personal',
			hasPersonalOverride: true,
			personalInvalid: false
		});

		const malformedPersonal = resolveAuthorizationsDefaultView({
			personalRow: { user_value: '{"version":99}' },
			systemRaw: encodeAuthorizationsDefaultView(systemView)
		});
		expect(malformedPersonal).toMatchObject({
			effectiveView: systemView,
			effectiveSource: 'system',
			hasPersonalOverride: true,
			personalView: null,
			personalInvalid: true
		});

		const malformedBoth = resolveAuthorizationsDefaultView({
			personalRow: { user_value: '' },
			systemRaw: 'not-json'
		});
		expect(malformedBoth).toMatchObject({
			effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			effectiveSource: 'builtin',
			hasPersonalOverride: true,
			personalInvalid: true,
			systemInvalid: true
		});

		const noOverride = resolveAuthorizationsDefaultView({
			personalRow: null,
			systemRaw: null
		});
		expect(noOverride).toMatchObject({
			effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			effectiveSource: 'builtin',
			hasPersonalOverride: false,
			personalInvalid: false,
			systemInvalid: false
		});
	});

	it.each(['pending_approval', 'renewal_due', 'expiring_soon'])(
		'classifies a stored %s status before validating other fields',
		(status) => {
			const legacy = JSON.stringify({ ...SAMPLE_VIEW, status, pageSize: 101 });
			expect(parseAuthorizationsDefaultViewJson(legacy)).toMatchObject({
				ok: false,
				reason: 'legacy_status',
				error: expect.any(String)
			});

			const form = new FormData();
			form.set('status', status);
			expect(parseAuthorizationsDefaultViewFormData(form)).toMatchObject({ ok: false });

			const valid = encodeAuthorizationsDefaultView(SAMPLE_VIEW);
			expect(
				resolveAuthorizationsDefaultView({
					personalRow: { user_value: legacy },
					systemRaw: valid
				})
			).toMatchObject({
				effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
				effectiveSource: 'builtin',
				hasPersonalOverride: true,
				personalView: null,
				personalInvalid: true,
				personalInvalidReason: 'legacy_status',
				systemView: SAMPLE_VIEW
			});

			expect(
				resolveAuthorizationsDefaultView({ personalRow: null, systemRaw: legacy })
			).toMatchObject({
				effectiveView: BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
				effectiveSource: 'builtin',
				systemInvalid: true,
				systemInvalidReason: 'legacy_status'
			});

			expect(
				resolveAuthorizationsDefaultView({
					personalRow: { user_value: valid },
					systemRaw: legacy
				})
			).toMatchObject({
				effectiveView: SAMPLE_VIEW,
				effectiveSource: 'personal',
				systemInvalidReason: 'legacy_status'
			});
		}
	);

	it('projects applied tracker filters without search, patientId, page, or SQL date bounds', () => {
		const projected = projectTrackerFiltersToDefaultView({
			facilityId: 4,
			insuranceId: null,
			closed: 'open',
			status: 'expired',
			progress: null,
			overdue: false,
			window: 'custom',
			renewFrom: '2026-12-01',
			renewTo: '2026-12-31',
			sort: 'validity',
			dir: 'desc',
			pageSize: 50
		});

		expect(projected).toEqual({
			version: 1,
			facilityId: 4,
			insuranceId: null,
			closed: 'open',
			status: 'expired',
			progress: null,
			renewalWindow: { kind: 'custom', from: '2026-12-01', through: '2026-12-31' },
			sort: { key: 'validity', dir: 'desc' },
			pageSize: 50
		});
		expect(projected).not.toHaveProperty('search');
		expect(projected).not.toHaveProperty('patientId');
		expect(projected).not.toHaveProperty('page');
		expect(projected).not.toHaveProperty('renewBefore');

		const emptyCustom = projectTrackerFiltersToDefaultView({
			facilityId: null,
			insuranceId: null,
			closed: 'all',
			status: null,
			progress: null,
			overdue: false,
			window: 'custom',
			renewFrom: '',
			renewTo: '',
			sort: null,
			dir: 'asc',
			pageSize: 25
		});
		expect(emptyCustom.renewalWindow).toEqual({ kind: 'none' });
	});

	it('parses structured form data and forces overdue closure to open', () => {
		const fd = new FormData();
		fd.set('facilityId', '4');
		fd.set('insuranceId', '');
		fd.set('closed', 'closed');
		fd.set('status', '');
		fd.set('progress', 'requested');
		fd.set('renewalWindowKind', 'overdue');
		fd.set('sortKey', 'qty');
		fd.set('sortDir', 'desc');
		fd.set('pageSize', '50');

		const parsed = parseAuthorizationsDefaultViewFormData(fd);
		expect(parsed).toEqual({
			ok: true,
			value: {
				version: 1,
				facilityId: 4,
				insuranceId: null,
				closed: 'open',
				status: null,
				progress: 'requested',
				renewalWindow: { kind: 'overdue' },
				sort: { key: 'qty', dir: 'desc' },
				pageSize: 50
			}
		});
	});
});
