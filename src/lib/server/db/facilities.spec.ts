import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PostgrestError } from '@supabase/supabase-js';
import { getHealthCounters } from '$lib/server/auditHealth';
import { createFacility, getFacilities, mapFacilityRpcError, renameFacility } from './facilities';

afterEach(() => {
	vi.restoreAllMocks();
});

const AUDIT_CTX = {
	ipAddress: '203.0.113.19',
	userAgent: 'ClinicBrowser/2.0'
};

function makeRpcDb(returnValue: { data: unknown; error: PostgrestError | null }) {
	return {
		rpc: vi.fn(async () => returnValue)
	} as any;
}

function makeSelectDb(
	pages:
		| { data: unknown; error: PostgrestError | null }
		| Array<{ data: unknown; error: PostgrestError | null }>
) {
	const responses = Array.isArray(pages) ? pages : [pages];
	let callIndex = 0;
	const range = vi.fn(async () => responses[callIndex++] ?? { data: [], error: null });
	const secondOrder = vi.fn(() => ({ range }));
	const firstOrder = vi.fn(() => ({ order: secondOrder }));
	const select = vi.fn(() => ({ order: firstOrder }));
	const from = vi.fn(() => ({ select }));
	return { db: { from } as any, from, select, firstOrder, secondOrder, range };
}

describe('facility DB wrappers', () => {
	it('loads facilities and sorts them alphabetically case-insensitively', async () => {
		const rows = [
			{
				id: 2,
				name: 'zeta Dialysis',
				created_at: '2026-12-16T00:00:00Z',
				updated_at: '2026-12-16T00:00:00Z'
			},
			{
				id: 3,
				name: 'Alpha Care',
				created_at: '2026-12-16T00:00:00Z',
				updated_at: '2026-12-16T00:00:00Z'
			},
			{
				id: 1,
				name: 'beta Center',
				created_at: '2026-12-16T00:00:00Z',
				updated_at: '2026-12-16T00:00:00Z'
			}
		];
		const { db, from, select, firstOrder, secondOrder, range } = makeSelectDb({
			data: rows,
			error: null
		});

		const result = await getFacilities(db);
		expect(result.error).toBeNull();
		expect(result.data?.map((r) => r.name)).toEqual(['Alpha Care', 'beta Center', 'zeta Dialysis']);
		expect(from).toHaveBeenCalledWith('facilities');
		expect(select).toHaveBeenCalledWith('id, name, created_at, updated_at');
		expect(firstOrder).toHaveBeenCalledWith('name', { ascending: true });
		expect(secondOrder).toHaveBeenCalledWith('id', { ascending: true });
		expect(range).toHaveBeenCalledTimes(1);
		expect(range).toHaveBeenCalledWith(0, 999);
	});

	it('pages beyond 1000 facilities without silent truncation', async () => {
		const page1 = Array.from({ length: 1000 }, (_, index) => ({
			id: index + 1,
			name: `Clinic ${String(index + 1).padStart(4, '0')}`,
			created_at: '2026-12-16T00:00:00Z',
			updated_at: '2026-12-16T00:00:00Z'
		}));
		const page2 = [
			{
				id: 1001,
				name: 'AA First Clinic',
				created_at: '2026-12-16T00:00:00Z',
				updated_at: '2026-12-16T00:00:00Z'
			},
			{
				id: 1002,
				name: 'ZZ Last Clinic',
				created_at: '2026-12-16T00:00:00Z',
				updated_at: '2026-12-16T00:00:00Z'
			}
		];
		const { db, range } = makeSelectDb([
			{ data: page1, error: null },
			{ data: page2, error: null }
		]);

		const result = await getFacilities(db);
		expect(result.error).toBeNull();
		expect(result.data).toHaveLength(1002);
		expect(result.data?.[0].name).toBe('AA First Clinic');
		expect(result.data?.[1001].name).toBe('ZZ Last Clinic');
		expect(range).toHaveBeenCalledTimes(2);
		expect(range).toHaveBeenNthCalledWith(1, 0, 999);
		expect(range).toHaveBeenNthCalledWith(2, 1000, 1999);
	});

	it('continues paging past 100 pages without dropping rows after 100,000', async () => {
		const fullPageCount = 101;
		const pages = Array.from({ length: fullPageCount }, (_, pageIndex) => ({
			data: Array.from({ length: 1000 }, (_, rowIndex) => {
				const id = pageIndex * 1000 + rowIndex + 1;
				return {
					id,
					name: `Clinic ${String(id).padStart(6, '0')}`,
					created_at: '2026-12-16T00:00:00Z',
					updated_at: '2026-12-16T00:00:00Z'
				};
			}),
			error: null
		}));
		pages.push({
			data: [
				{
					id: 101001,
					name: 'AAA Earliest Clinic',
					created_at: '2026-12-16T00:00:00Z',
					updated_at: '2026-12-16T00:00:00Z'
				},
				{
					id: 101002,
					name: 'ZZZ Latest Clinic',
					created_at: '2026-12-16T00:00:00Z',
					updated_at: '2026-12-16T00:00:00Z'
				}
			],
			error: null
		});

		const { db, range } = makeSelectDb(pages);

		const result = await getFacilities(db);
		expect(result.error).toBeNull();
		expect(result.data).toHaveLength(101002);
		expect(result.data?.[0].id).toBe(101001);
		expect(result.data?.[101001].id).toBe(101002);
		expect(range).toHaveBeenCalledTimes(102);
		expect(range).toHaveBeenNthCalledWith(1, 0, 999);
		expect(range).toHaveBeenNthCalledWith(101, 100000, 100999);
		expect(range).toHaveBeenNthCalledWith(102, 101000, 101999);
	});

	it('stops cleanly when total rows are an exact multiple of page size', async () => {
		const page1 = Array.from({ length: 1000 }, (_, index) => ({
			id: index + 1,
			name: `Clinic ${String(index + 1).padStart(4, '0')}`,
			created_at: '2026-12-16T00:00:00Z',
			updated_at: '2026-12-16T00:00:00Z'
		}));
		const page2 = Array.from({ length: 1000 }, (_, index) => ({
			id: index + 1001,
			name: `Clinic ${String(index + 1001).padStart(4, '0')}`,
			created_at: '2026-12-16T00:00:00Z',
			updated_at: '2026-12-16T00:00:00Z'
		}));
		const { db, range } = makeSelectDb([
			{ data: page1, error: null },
			{ data: page2, error: null },
			{ data: [], error: null }
		]);

		const result = await getFacilities(db);
		expect(result.error).toBeNull();
		expect(result.data).toHaveLength(2000);
		expect(range).toHaveBeenCalledTimes(3);
		expect(range).toHaveBeenNthCalledWith(3, 2000, 2999);
	});

	it('propagates read errors from getFacilities', async () => {
		const err = { code: '42501', message: 'Denied', details: '', hint: '' } as PostgrestError;
		const { db } = makeSelectDb({ data: null, error: err });
		expect(await getFacilities(db)).toEqual({ data: null, error: err });
	});

	it('propagates read errors on subsequent pages without returning partial data', async () => {
		const page1 = Array.from({ length: 1000 }, (_, index) => ({
			id: index + 1,
			name: `Clinic ${String(index + 1).padStart(4, '0')}`,
			created_at: '2026-12-16T00:00:00Z',
			updated_at: '2026-12-16T00:00:00Z'
		}));
		const err = {
			code: '57014',
			message: 'Statement timeout',
			details: '',
			hint: ''
		} as PostgrestError;
		const { db, range } = makeSelectDb([
			{ data: page1, error: null },
			{ data: null, error: err }
		]);

		expect(await getFacilities(db)).toEqual({ data: null, error: err });
		expect(range).toHaveBeenCalledTimes(2);
	});

	it('forwards name and server audit context to create_facility RPC', async () => {
		const db = makeRpcDb({ data: 55, error: null });
		const res = await createFacility(db, { name: 'North Dialysis' }, AUDIT_CTX);
		expect(res).toEqual({ data: 55, error: null });
		expect(db.rpc).toHaveBeenCalledWith('create_facility', {
			p_name: 'North Dialysis',
			p_ip_address: '203.0.113.19',
			p_user_agent: 'ClinicBrowser/2.0'
		});
	});

	it('forwards null audit fields when absent in createFacility and renameFacility', async () => {
		const db = makeRpcDb({ data: 55, error: null });
		await createFacility(db, { name: 'South Dialysis' }, { ipAddress: null, userAgent: null });
		expect(db.rpc).toHaveBeenCalledWith('create_facility', {
			p_name: 'South Dialysis',
			p_ip_address: null,
			p_user_agent: null
		});

		const token = '2026-12-16T21:40:12.123456+00:00';
		const renamed = await renameFacility(
			db,
			{ id: 55, expectedUpdatedAt: token, name: 'South Dialysis Annex' },
			AUDIT_CTX
		);
		expect(renamed).toEqual({ data: 55, error: null });
		expect(db.rpc).toHaveBeenLastCalledWith('rename_facility', {
			p_id: 55,
			p_expected_updated_at: token,
			p_name: 'South Dialysis Annex',
			p_ip_address: '203.0.113.19',
			p_user_agent: 'ClinicBrowser/2.0'
		});
	});
});

describe('mapFacilityRpcError', () => {
	function pgError(code: string, message: string, details = '', hint = ''): PostgrestError {
		return { code, message, details, hint, name: 'PostgrestError' } as PostgrestError;
	}

	it('maps auth, validation, not-found, conflict, audit-context, and unexpected DB errors safely', () => {
		expect(mapFacilityRpcError(pgError('42501', 'Auth req', '', 'unauthenticated'))).toMatchObject({
			status: 401,
			code: 'unauthenticated'
		});

		expect(mapFacilityRpcError(pgError('42501', 'Denied', '', 'forbidden'))).toMatchObject({
			status: 403,
			code: 'forbidden'
		});

		expect(
			mapFacilityRpcError(pgError('22023', 'Facility name is required', 'name', 'validation_error'))
		).toEqual({
			status: 400,
			code: 'validation_error',
			field: 'name',
			message: 'Facility name is required'
		});

		// 22023 without validation_error hint must be sanitized to 500
		const internalInvalid = mapFacilityRpcError(
			pgError('22023', 'Missing required payload key for audit', '', '')
		);
		expect(internalInvalid.status).toBe(500);
		expect(internalInvalid.code).toBe('database_error');
		expect(internalInvalid.message).not.toContain('payload');

		expect(mapFacilityRpcError(pgError('P0002', 'Missing', 'id', 'not_found'))).toMatchObject({
			status: 404,
			code: 'not_found'
		});

		expect(
			mapFacilityRpcError(pgError('P0001', 'Duplicate', 'duplicate_name', 'conflict'))
		).toEqual({
			status: 409,
			code: 'duplicate_name',
			field: 'name',
			message: 'A facility with this name already exists.'
		});

		expect(mapFacilityRpcError(pgError('23505', 'unique_violation', '', ''))).toEqual({
			status: 409,
			code: 'duplicate_name',
			field: 'name',
			message: 'A facility with this name already exists.'
		});

		expect(
			mapFacilityRpcError(pgError('P0001', 'Stale', 'stale_record', 'conflict'))
		).toMatchObject({
			status: 409,
			code: 'stale_record'
		});

		expect(
			mapFacilityRpcError(pgError('P0001', 'Missing ctx', 'audit_context_missing', 'audit_context'))
		).toMatchObject({
			status: 500,
			code: 'audit_context_unavailable'
		});

		const raw = mapFacilityRpcError(
			pgError('23514', 'new row for relation "facilities" violates check constraint', '', '')
		);
		expect(raw.status).toBe(500);
		expect(raw.code).toBe('database_error');
		expect(raw.message).not.toContain('facilities');
	});

	it('maps tagged audit write failures before code-only branches and stays pure', () => {
		const before = getHealthCounters();

		for (const code of ['42501', 'P0002', '23505', '22023']) {
			const mapped = mapFacilityRpcError(
				pgError(code, 'sensitive database message for audit_log', '', 'audit_write_failed')
			);
			expect(mapped).toEqual({
				status: 500,
				code: 'audit_write_failed',
				message: 'Unable to record the audit entry for this action. No changes were saved.'
			});
			expect(mapped.message).not.toContain('sensitive database');
		}

		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
	});

	it('increments auditWriteFailures in facility mutation wrappers only for tagged errors', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const taggedError = pgError('22023', 'schema rejection', '', 'audit_write_failed');
		const ordinaryError = pgError('23505', 'duplicate_name', '', '');

		let before = getHealthCounters();
		const createRes = await createFacility(
			makeRpcDb({ data: null, error: taggedError }),
			{ name: 'Test Facility' },
			AUDIT_CTX
		);
		expect(createRes).toEqual({ data: null, error: taggedError });
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		const renameRes = await renameFacility(
			makeRpcDb({ data: null, error: taggedError }),
			{ id: 1, expectedUpdatedAt: '2026-12-16T00:00:00Z', name: 'Renamed' },
			AUDIT_CTX
		);
		expect(renameRes).toEqual({ data: null, error: taggedError });
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		await createFacility(
			makeRpcDb({ data: null, error: ordinaryError }),
			{ name: 'Duplicate Facility' },
			AUDIT_CTX
		);
		await renameFacility(
			makeRpcDb({ data: null, error: ordinaryError }),
			{ id: 1, expectedUpdatedAt: '2026-12-16T00:00:00Z', name: 'Duplicate Facility' },
			AUDIT_CTX
		);
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
	});
});
