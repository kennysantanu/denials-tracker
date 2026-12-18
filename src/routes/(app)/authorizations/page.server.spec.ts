import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	mockRequireAuthorizationAccess,
	mockListAuthorizations,
	mockGetFacilities,
	mockGetInsurances,
	mockLogAuthorizationReadAudit
} = vi.hoisted(() => ({
	mockRequireAuthorizationAccess: vi.fn(),
	mockListAuthorizations: vi.fn(),
	mockGetFacilities: vi.fn(),
	mockGetInsurances: vi.fn(),
	mockLogAuthorizationReadAudit: vi.fn()
}));

vi.mock('$lib/server/authorizationAccess', () => ({
	requireAuthorizationAccess: (...args: unknown[]) => mockRequireAuthorizationAccess(...args)
}));
vi.mock('$lib/server/authorizationAudit', () => ({
	logAuthorizationReadAudit: (...args: unknown[]) => mockLogAuthorizationReadAudit(...args)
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
		listAuthorizations: (...args: unknown[]) => mockListAuthorizations(...args)
	};
});
vi.mock('$lib/server/db/facilities', () => ({
	getFacilities: (...args: unknown[]) => mockGetFacilities(...args)
}));
vi.mock('$lib/server/db/insurances', () => ({
	getInsurances: (...args: unknown[]) => mockGetInsurances(...args)
}));

import { load } from './+page.server';

function makeGetEvent(query = '') {
	const url = new URL(`http://localhost/authorizations${query ? `?${query}` : ''}`);
	return {
		url,
		request: new Request(url, { method: 'GET', headers: { 'user-agent': 'TrackerTest/1.0' } }),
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
});

describe('/authorizations load', () => {
	it('enforces tracker read access and returns 403 when missing permission', async () => {
		mockRequireAuthorizationAccess.mockImplementation(async () => {
			error(403, 'Forbidden');
		});

		await expect(load(makeGetEvent())).rejects.toMatchObject({ status: 403 });
		expect(mockListAuthorizations).not.toHaveBeenCalled();
	});

	it('returns 400 for invalid filter query parameters', async () => {
		await expect(
			load(makeGetEvent('renewFrom=2026-12-31&renewTo=2026-12-01'))
		).rejects.toMatchObject({
			status: 400
		});
		await expect(load(makeGetEvent('pageSize=150'))).rejects.toMatchObject({ status: 400 });
		await expect(load(makeGetEvent('sort=actions'))).rejects.toMatchObject({ status: 400 });
		await expect(load(makeGetEvent('sort=patient&dir=up'))).rejects.toMatchObject({ status: 400 });
		expect(mockListAuthorizations).not.toHaveBeenCalled();
	});

	it('forwards converted inclusive/exclusive bounds and audits read without query PHI', async () => {
		mockListAuthorizations.mockResolvedValue({
			data: {
				rows: [{ id: 1, patient_first_name: 'Jane', patient_last_name: 'Doe' }],
				total: 26
			},
			error: null
		});

		const event = makeGetEvent('search=Doe&renewFrom=2026-12-01&renewTo=2026-12-31&page=2');
		const data = (await load(event)) as any;

		expect(mockListAuthorizations).toHaveBeenCalledWith(
			{ marker: 'sb' },
			expect.objectContaining({
				search: 'Doe',
				closed: 'open',
				renewFrom: '2026-12-01',
				renewBefore: '2027-01-01',
				page: 2,
				pageSize: 25
			}),
			'2026-12-16'
		);
		expect(data.hasAnyAuthorizations).toBe(true);
		expect(mockLogAuthorizationReadAudit).toHaveBeenCalledWith(event, 'user-1', {
			endpoint: '/authorizations',
			resultCount: 1
		});
	});

	it('redirects out-of-range pages to the last valid page while preserving filters', async () => {
		mockListAuthorizations.mockResolvedValueOnce({
			data: { rows: [], total: 25 },
			error: null
		});

		await expect(
			load(makeGetEvent('search=Doe&patientId=7&facilityId=4&page=2&pageSize=25'))
		).rejects.toMatchObject({
			status: 303,
			location: '/authorizations?search=Doe&patientId=7&facilityId=4'
		});
		expect(mockLogAuthorizationReadAudit).not.toHaveBeenCalled();

		mockListAuthorizations.mockResolvedValueOnce({
			data: { rows: [], total: 50 },
			error: null
		});

		await expect(load(makeGetEvent('search=Doe&page=5&pageSize=25'))).rejects.toMatchObject({
			status: 303,
			location: '/authorizations?search=Doe&page=2'
		});
	});

	it('returns a sanitized 500 error when the list query fails', async () => {
		mockListAuthorizations.mockResolvedValue({
			data: null,
			error: {
				code: 'XX000',
				message: 'raw SQL failure leaking secret patient Doe',
				details: 'internal stack',
				hint: null
			}
		});

		await expect(load(makeGetEvent())).rejects.toMatchObject({
			status: 500,
			body: {
				message: 'Unable to load authorizations. Please refresh and try again.'
			}
		});
		expect(mockLogAuthorizationReadAudit).not.toHaveBeenCalled();
	});

	it('distinguishes empty database from filtered no-match states', async () => {
		mockListAuthorizations
			.mockResolvedValueOnce({ data: { rows: [], total: 0 }, error: null })
			.mockResolvedValueOnce({ data: { rows: [{ id: 9 }], total: 1 }, error: null });

		const data = (await load(makeGetEvent('search=NoMatch'))) as any;
		expect(data.total).toBe(0);
		expect(data.hasAnyAuthorizations).toBe(true);
	});
});
