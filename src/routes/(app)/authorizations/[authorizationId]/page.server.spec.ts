import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	mockRequireAuthorizationAccess,
	mockGetAuthorization,
	mockGetFacilities,
	mockGetInsurances,
	mockLogAuthorizationReadAudit,
	mockAuthorize,
	mockResolveKnowledgeTitles
} = vi.hoisted(() => ({
	mockRequireAuthorizationAccess: vi.fn(),
	mockGetAuthorization: vi.fn(),
	mockGetFacilities: vi.fn(),
	mockGetInsurances: vi.fn(),
	mockLogAuthorizationReadAudit: vi.fn(),
	mockAuthorize: vi.fn(),
	mockResolveKnowledgeTitles: vi.fn()
}));

vi.mock('$lib/server/authorizationAccess', () => ({
	requireAuthorizationAccess: (...args: unknown[]) => mockRequireAuthorizationAccess(...args)
}));
vi.mock('$lib/server/authorizationAudit', () => ({
	logAuthorizationReadAudit: (...args: unknown[]) => mockLogAuthorizationReadAudit(...args)
}));
vi.mock('$lib/server/authz', () => ({
	authorize: (...args: unknown[]) => mockAuthorize(...args)
}));
vi.mock('$lib/server/knowledge/service', () => ({
	resolveKnowledgeTitles: (...args: unknown[]) => mockResolveKnowledgeTitles(...args)
}));
vi.mock('$lib/server/clinicDate', () => ({
	clinicToday: () => '2026-12-16'
}));
vi.mock('$lib/server/db/authorizations', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/db/authorizations')>(
		'$lib/server/db/authorizations'
	);
	return {
		...actual,
		getAuthorization: (...args: unknown[]) => mockGetAuthorization(...args)
	};
});
vi.mock('$lib/server/db/facilities', () => ({
	getFacilities: (...args: unknown[]) => mockGetFacilities(...args)
}));
vi.mock('$lib/server/db/insurances', () => ({
	getInsurances: (...args: unknown[]) => mockGetInsurances(...args)
}));

import { load } from './+page.server';

function makeDetailEvent(id: string, query = '') {
	const url = new URL(`http://localhost/authorizations/${id}${query ? `?${query}` : ''}`);
	return {
		params: { authorizationId: id },
		url,
		request: new Request(url, { method: 'GET', headers: { 'user-agent': 'DetailTest/1.0' } }),
		locals: {
			supabase: { marker: 'sb' },
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' })
		}
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	mockRequireAuthorizationAccess.mockResolvedValue({ id: 'user-1' });
	mockGetFacilities.mockResolvedValue({ data: [], error: null });
	mockGetInsurances.mockResolvedValue({ data: [], error: null });
	mockLogAuthorizationReadAudit.mockResolvedValue(undefined);
	mockAuthorize.mockResolvedValue({ allowed: false });
	mockResolveKnowledgeTitles.mockResolvedValue(Object.create(null));
});

describe('/authorizations/[authorizationId] load', () => {
	it('rejects non-numeric authorization IDs with 400', async () => {
		await expect(load(makeDetailEvent('not-a-number'))).rejects.toMatchObject({ status: 400 });
		await expect(load(makeDetailEvent('0'))).rejects.toMatchObject({ status: 400 });
	});

	it('returns 404 for missing or soft-deleted authorizations', async () => {
		mockGetAuthorization.mockResolvedValue({ data: null, error: null });
		await expect(load(makeDetailEvent('42'))).rejects.toMatchObject({ status: 404 });
	});

	it('enforces tracker read access', async () => {
		mockRequireAuthorizationAccess.mockImplementation(async () => {
			error(403, 'Forbidden');
		});
		await expect(load(makeDetailEvent('42'))).rejects.toMatchObject({ status: 403 });
	});

	it('loads detail, history, sanitizes returnTo, and audits detail read', async () => {
		mockGetAuthorization.mockResolvedValue({
			data: {
				authorization: {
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
					notes: 'Initial note',
					is_closed: false,
					renewal_requested_at: null,
					renewal_received_at: null,
					created_at: '2026-12-01T00:00:00Z',
					updated_at: '2026-12-16T21:40:12.123456+00:00',
					status: 'active',
					progress: 'not_requested',
					starts_in_future: false,
					is_overdue: false
				},
				history: [],
				history_total: 0
			},
			error: null
		});

		const event = makeDetailEvent('42', 'returnTo=https://evil.example/x');
		const data = (await load(event)) as any;

		expect(data.authorization.id).toBe(42);
		expect(data.returnTo).toBe('/authorizations');
		expect(data.editForm).toBeUndefined();
		expect(data.correctForm).toBeUndefined();
		expect(data.facilitiesLoadFailed).toBe(false);
		expect(data.insurancesLoadFailed).toBe(false);
		expect(data.optionsLoadError).toBeNull();
		expect(mockLogAuthorizationReadAudit).toHaveBeenCalledWith(
			event,
			'user-1',
			{ endpoint: '/authorizations/[authorizationId]', resultCount: 1 },
			'42'
		);
	});

	it('surfaces facility and insurance load failures without dropping detail data', async () => {
		mockGetAuthorization.mockResolvedValue({
			data: {
				authorization: {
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
					notes: 'Initial note',
					is_closed: false,
					renewal_requested_at: null,
					renewal_received_at: null,
					created_at: '2026-12-01T00:00:00Z',
					updated_at: '2026-12-16T21:40:12.123456+00:00',
					status: 'active',
					progress: 'not_requested',
					starts_in_future: false,
					is_overdue: false
				},
				history: [],
				history_total: 0
			},
			error: null
		});
		mockGetFacilities.mockResolvedValue({
			data: null,
			error: { code: 'XX000', message: 'db timeout' }
		});
		mockGetInsurances.mockResolvedValue({
			data: null,
			error: { code: 'XX000', message: 'db timeout' }
		});

		const data = (await load(makeDetailEvent('42'))) as any;

		expect(data.authorization.id).toBe(42);
		expect(data.facilities).toEqual([]);
		expect(data.insurances).toEqual([]);
		expect(data.facilitiesLoadFailed).toBe(true);
		expect(data.insurancesLoadFailed).toBe(true);
		expect(data.optionsLoadError).toContain('Unable to load facility or insurance options');
	});
	it.each([
		[true, false, null, 'receive'],
		[false, false, null, null],
		[true, true, null, null],
		[true, false, 'receipt-time', null]
	] as const)(
		'gates approval mode by patient activity, close state and receipt',
		async (active, closed, receivedAt, initialMode) => {
			mockGetAuthorization.mockResolvedValue({
				data: {
					authorization: {
						id: 42,
						patient_is_active: active,
						is_closed: closed,
						renewal_received_at: receivedAt
					},
					history: [],
					history_total: 0
				},
				error: null
			});

			const event = makeDetailEvent('42', 'mode=receive');
			expect(await load(event)).toMatchObject({ initialMode });
			expect(mockRequireAuthorizationAccess).toHaveBeenCalledWith(event, 'receive', 42);
		}
	);

	it('resolves [[Title]] links in authorization notes only when caller has knowledge.read and preserves read audit', async () => {
		mockGetAuthorization.mockResolvedValue({
			data: {
				authorization: {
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
					notes: '    Indented [[Prior Authorization]]\n\nFollow [[Missing Page]].',
					is_closed: false,
					renewal_requested_at: null,
					renewal_received_at: null,
					created_at: '2026-12-01T00:00:00Z',
					updated_at: '2026-12-16T21:40:12.123456+00:00',
					status: 'active',
					progress: 'not_requested',
					starts_in_future: false,
					is_overdue: false
				},
				history: [],
				history_total: 0
			},
			error: null
		});

		// Without knowledge.read: empty map, no service call
		mockAuthorize.mockResolvedValueOnce({ allowed: false });
		const unauthorized = (await load(makeDetailEvent('42'))) as any;
		expect(unauthorized.knowledgeLinks).toEqual({});
		expect(mockResolveKnowledgeTitles).not.toHaveBeenCalled();

		// With knowledge.read: batched resolution returned as plain POJO
		mockAuthorize.mockResolvedValueOnce({ allowed: true });
		const nullProtoMap = Object.create(null);
		nullProtoMap['prior authorization'] = {
			page_id: '11111111-1111-4111-8111-111111111111',
			title: 'Prior Authorization',
			slug: 'prior-authorization',
			path: '/knowledge/prior-authorization'
		};
		mockResolveKnowledgeTitles.mockResolvedValueOnce(nullProtoMap);

		const authorized = (await load(makeDetailEvent('42'))) as any;
		expect(Object.getPrototypeOf(authorized.knowledgeLinks)).toBe(Object.prototype);
		expect(authorized.knowledgeLinks['prior authorization']).toMatchObject({
			slug: 'prior-authorization',
			path: '/knowledge/prior-authorization'
		});
		expect(mockResolveKnowledgeTitles).toHaveBeenCalledWith(
			expect.objectContaining({ source: 'ui' }),
			['prior authorization', 'missing page']
		);
		expect(mockLogAuthorizationReadAudit).toHaveBeenCalledTimes(2);
	});
});
