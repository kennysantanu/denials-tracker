import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	mockRequirePermission,
	mockGetFacilities,
	mockCreateFacility,
	mockRenameFacility,
	mockLogFacilityReadAudit,
	mockResolveAuditContext
} = vi.hoisted(() => ({
	mockRequirePermission: vi.fn(),
	mockGetFacilities: vi.fn(),
	mockCreateFacility: vi.fn(),
	mockRenameFacility: vi.fn(),
	mockLogFacilityReadAudit: vi.fn(),
	mockResolveAuditContext: vi.fn()
}));

vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args)
}));
vi.mock('$lib/server/authorizationAudit', () => ({
	logFacilityReadAudit: (...args: unknown[]) => mockLogFacilityReadAudit(...args),
	resolveAuthorizationAuditContext: (...args: unknown[]) => mockResolveAuditContext(...args)
}));
vi.mock('$lib/server/db/facilities', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/db/facilities')>(
		'$lib/server/db/facilities'
	);
	return {
		...actual,
		getFacilities: (...args: unknown[]) => mockGetFacilities(...args),
		createFacility: (...args: unknown[]) => mockCreateFacility(...args),
		renameFacility: (...args: unknown[]) => mockRenameFacility(...args)
	};
});

import { actions, load } from './+page.server';

function makeEvent(fields?: Record<string, string>) {
	const request = fields
		? new Request('http://localhost/setting/admin/facilities', {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					'user-agent': 'FacilityTest/1.0'
				},
				body: new URLSearchParams(fields)
			})
		: new Request('http://localhost/setting/admin/facilities', {
				method: 'GET',
				headers: { 'user-agent': 'FacilityTest/1.0' }
			});

	return {
		request,
		locals: {
			supabase: { marker: 'sb' },
			getUser: vi.fn().mockResolvedValue({ id: 'admin-1', email: 'admin@example.com' }),
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '198.51.100.10'
		},
		url: new URL('http://localhost/setting/admin/facilities')
	} as any;
}

beforeEach(() => {
	mockRequirePermission.mockReset();
	mockGetFacilities.mockReset();
	mockCreateFacility.mockReset();
	mockRenameFacility.mockReset();
	mockLogFacilityReadAudit.mockReset();
	mockResolveAuditContext.mockReset();

	mockRequirePermission.mockResolvedValue(undefined);
	mockLogFacilityReadAudit.mockResolvedValue(undefined);
	mockResolveAuditContext.mockResolvedValue({
		actorId: 'admin-1',
		requestId: '11111111-2222-4333-8444-555555555555',
		ipAddress: '198.51.100.10',
		userAgent: 'FacilityTest/1.0'
	});
});

function expectFacilityGuard(event: ReturnType<typeof makeEvent>) {
	expect(mockRequirePermission).toHaveBeenCalledExactlyOnceWith(event, 'facility.manage', {
		resourceType: 'facility'
	});
}

describe('/setting/admin/facilities load and actions', () => {
	it('requires facility.manage on load and logs view|facility audit', async () => {
		const rows = [
			{
				id: 1,
				name: 'Alpha Dialysis',
				created_at: '2026-12-16T00:00:00Z',
				updated_at: '2026-12-16T00:00:00Z'
			}
		];
		mockGetFacilities.mockResolvedValue({ data: rows, error: null });

		const event = makeEvent();
		const data = (await load(event)) as any;

		expectFacilityGuard(event);
		expect(data.facilities).toEqual(rows);
		expect(data.loadError).toBeNull();
		expect(mockLogFacilityReadAudit).toHaveBeenCalledWith(event, 'admin-1', 1);
	});

	it('does not block page load on a pending IP-unavailable read-audit fallback', async () => {
		mockGetFacilities.mockResolvedValue({ data: [], error: null });
		mockLogFacilityReadAudit.mockReturnValue(new Promise(() => {}));

		const event = makeEvent();
		const data = (await load(event)) as any;

		expect(data.facilities).toEqual([]);
		expect(data.loadError).toBeNull();
		expect(mockLogFacilityReadAudit).toHaveBeenCalledWith(event, 'admin-1', 0);
	});

	it.each<{
		name: string;
		handler: typeof load | (typeof actions)[string];
		fields?: Record<string, string>;
	}>([
		{ name: 'load', handler: load, fields: undefined },
		{
			name: 'create',
			handler: actions.createFacility,
			fields: { name: 'North Clinic' }
		},
		{
			name: 'rename',
			handler: actions.renameFacility,
			fields: {
				id: '9',
				expected_updated_at: '2026-12-16T21:40:12.123456+00:00',
				name: 'Updated Clinic'
			}
		}
	])(
		'denies $name before facility access when facility.manage is missing',
		async ({ handler, fields }) => {
			mockRequirePermission.mockImplementation(async () => error(403, 'Forbidden'));
			const event = makeEvent(fields);

			await expect(handler(event)).rejects.toMatchObject({ status: 403 });
			expectFacilityGuard(event);
			expect(mockGetFacilities).not.toHaveBeenCalled();
			expect(mockLogFacilityReadAudit).not.toHaveBeenCalled();
			expect(mockResolveAuditContext).not.toHaveBeenCalled();
			expect(mockCreateFacility).not.toHaveBeenCalled();
			expect(mockRenameFacility).not.toHaveBeenCalled();
		}
	);

	it('rejects blank names and maps duplicate conflict on createFacility', async () => {
		const blankRes = (await actions.createFacility(makeEvent({ name: '   ' }))) as any;
		expect(blankRes.status).toBe(400);
		expect(blankRes.data.createForm.errors.name).toContain('Facility name is required');
		expect(mockCreateFacility).not.toHaveBeenCalled();

		mockRequirePermission.mockClear();
		mockCreateFacility.mockResolvedValue({
			data: null,
			error: {
				code: 'P0001',
				hint: 'conflict',
				details: 'duplicate_name',
				message: 'A facility with this name already exists'
			}
		});

		const event = makeEvent({ name: '  North Clinic  ' });
		const dupRes = (await actions.createFacility(event)) as any;
		expect(dupRes.status).toBe(409);
		expectFacilityGuard(event);
		expect(dupRes.data.code).toBe('duplicate_name');
		expect(dupRes.data.createForm.errors.name).toContain(
			'A facility with this name already exists.'
		);
		expect(mockCreateFacility).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{ name: 'North Clinic' },
			expect.objectContaining({
				ipAddress: '198.51.100.10',
				userAgent: 'FacilityTest/1.0'
			})
		);
	});

	it('forwards opaque concurrency token and maps stale conflict on renameFacility', async () => {
		const token = '2026-12-16T21:40:12.123456+00:00';
		mockRenameFacility.mockResolvedValue({
			data: null,
			error: {
				code: 'P0001',
				hint: 'conflict',
				details: 'stale_record',
				message: 'Facility was modified by another user. Refresh and try again.'
			}
		});

		const event = makeEvent({
			id: '9',
			expected_updated_at: token,
			name: '  Updated Name  '
		});
		const res = (await actions.renameFacility(event)) as any;

		expect(res.status).toBe(409);
		expectFacilityGuard(event);
		expect(res.data.code).toBe('stale_record');
		expect(mockRenameFacility).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{ id: 9, expectedUpdatedAt: token, name: 'Updated Name' },
			expect.objectContaining({
				ipAddress: '198.51.100.10',
				userAgent: 'FacilityTest/1.0'
			})
		);
	});
});
