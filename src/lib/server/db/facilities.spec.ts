import { describe, expect, it, vi } from 'vitest';
import type { PostgrestError } from '@supabase/supabase-js';
import { createFacility, getFacilities, mapFacilityRpcError, renameFacility } from './facilities';

const AUDIT_CTX = {
	ipAddress: '203.0.113.19',
	userAgent: 'ClinicBrowser/2.0'
};

function makeRpcDb(returnValue: { data: unknown; error: PostgrestError | null }) {
	return {
		rpc: vi.fn(async () => returnValue)
	} as any;
}

function makeSelectDb(returnValue: { data: unknown; error: PostgrestError | null }) {
	const secondOrder = vi.fn(async () => returnValue);
	const firstOrder = vi.fn(() => ({ order: secondOrder }));
	const select = vi.fn(() => ({ order: firstOrder }));
	const from = vi.fn(() => ({ select }));
	return { db: { from } as any, from, select, firstOrder, secondOrder };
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
		const { db, from, select, firstOrder, secondOrder } = makeSelectDb({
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
	});

	it('propagates read errors from getFacilities', async () => {
		const err = { code: '42501', message: 'Denied', details: '', hint: '' } as PostgrestError;
		const { db } = makeSelectDb({ data: null, error: err });
		expect(await getFacilities(db)).toEqual({ data: null, error: err });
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
});
