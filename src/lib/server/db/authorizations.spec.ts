import { describe, expect, it, vi } from 'vitest';
import type { PostgrestError } from '@supabase/supabase-js';
import {
	correctAuthorization,
	createAuthorization,
	getAuthorization,
	listAuthorizations,
	listRenewals,
	mapAuthorizationRpcError,
	printRenewals,
	receiveAuthorizationRenewal,
	resetAuthorizationRenewalToRequested,
	updateAuthorization
} from './authorizations';

const AUDIT_CTX = {
	ipAddress: '203.0.113.5',
	userAgent: 'ClinicBrowser/1.0'
};

function makeDb(returnValue: { data: unknown; error: PostgrestError | null }) {
	return {
		rpc: vi.fn(async () => returnValue)
	} as any;
}

describe('authorization DB wrappers', () => {
	it('forwards search filters, sorting, pagination, and clinic date to search_authorizations', async () => {
		const db = makeDb({ data: { rows: [], total: 0 }, error: null });
		const res = await listAuthorizations(
			db,
			{
				search: 'Doe, Jane',
				status: 'expired',
				sort: 'patient',
				dir: 'desc',
				page: 2,
				pageSize: 50
			},
			'2026-12-16'
		);

		expect(res).toEqual({ data: { rows: [], total: 0 }, error: null });
		expect(db.rpc).toHaveBeenCalledWith('search_authorizations', {
			p_search: 'Doe, Jane',
			p_patient_id: null,
			p_facility_id: null,
			p_insurance_id: null,
			p_closed: 'all',
			p_status: 'expired',
			p_progress: null,
			p_renew_from: null,
			p_renew_before: null,
			p_today: '2026-12-16',
			p_limit: 50,
			p_offset: 50,
			p_sort: 'patient',
			p_sort_dir: 'desc'
		});
	});

	it('uses the default SQL ordering and all-records closure when omitted', async () => {
		const db = makeDb({ data: { rows: [], total: 0 }, error: null });
		await listAuthorizations(db, {}, '2026-12-16');
		expect(db.rpc).toHaveBeenCalledWith(
			'search_authorizations',
			expect.objectContaining({ p_closed: 'all', p_sort: null, p_sort_dir: 'asc' })
		);
	});

	it('forwards detail and renewal read calls with expected RPC names', async () => {
		const detailDb = makeDb({ data: null, error: null });
		expect(await getAuthorization(detailDb, 9, '2026-12-16')).toEqual({
			data: null,
			error: null
		});
		expect(detailDb.rpc).toHaveBeenCalledWith('get_authorization_detail', {
			p_id: 9,
			p_today: '2026-12-16'
		});

		const renewalPage = {
			datedRows: [{ id: 1 }],
			datedTotal: 75,
			noRenewalDateRows: [{ id: 2, renew_on: null }],
			noRenewalDateTotal: 100
		};
		const renewalsDb = makeDb({ data: renewalPage, error: null });
		const renewalRes = await listRenewals(
			renewalsDb,
			{
				monthStart: '2026-12-01',
				nextMonthStart: '2027-01-01',
				includeEarlier: false,
				renewalStatus: 'renewed',
				page: 2,
				noDatePage: 3
			},
			'2026-12-16'
		);
		expect(renewalRes).toEqual({ data: renewalPage, error: null });
		expect(renewalsDb.rpc).toHaveBeenCalledWith('list_authorization_renewals', {
			p_month_start: '2026-12-01',
			p_next_month_start: '2027-01-01',
			p_facility_id: null,
			p_insurance_id: null,
			p_renewal_status: 'renewed',
			p_today: '2026-12-16',
			p_include_earlier: false,
			p_limit: 25,
			p_offset: 25,
			p_no_date_offset: 50
		});

		const printDb = makeDb({ data: { rows: [], count: 0 }, error: null });
		const printRes = await printRenewals(
			printDb,
			{
				monthStart: '2026-12-01',
				nextMonthStart: '2027-01-01',
				facilityId: 5,
				includeEarlier: true
			},
			'2026-12-16'
		);
		expect(printRes).toEqual({ data: { rows: [], count: 0 }, error: null });
		expect(printDb.rpc).toHaveBeenCalledWith('print_authorization_renewals', {
			p_month_start: '2026-12-01',
			p_next_month_start: '2027-01-01',
			p_facility_id: 5,
			p_insurance_id: null,
			p_renewal_status: null,
			p_today: '2026-12-16',
			p_include_earlier: true
		});

		// Count mismatch must be treated as a print-load failure
		const mismatchDb = makeDb({ data: { rows: [{ id: 1 }], count: 2 }, error: null });
		const mismatchRes = await printRenewals(
			mismatchDb,
			{ monthStart: '2026-12-01', nextMonthStart: '2027-01-01' },
			'2026-12-16'
		);
		expect(mismatchRes).toEqual({ data: null, error: null, countMismatch: true });
	});

	it('forwards inline patient creation, audit context, opaque timestamps, and correction-only fields', async () => {
		const db = makeDb({ data: 101, error: null });
		const created = await createAuthorization(
			db,
			{
				patient: {
					mode: 'new',
					firstName: 'Jane',
					lastName: 'Doe',
					dateOfBirth: '1980-05-01'
				},
				fields: { facility_id: 1, insurance_id: 2 }
			},
			AUDIT_CTX
		);
		expect(created).toEqual({ data: 101, error: null });
		expect(db.rpc).toHaveBeenCalledWith('create_authorization', {
			p_patient_id: null,
			p_new_patient: {
				first_name: 'Jane',
				last_name: 'Doe',
				date_of_birth: '1980-05-01'
			},
			p_fields: {
				facility_id: 1,
				insurance_id: 2,
				auth_number: null,
				member_id: null,
				qty: null,
				start_date: null,
				end_date: null,
				renew_on: null,
				request_method: null,
				notes: null
			},
			p_ip_address: '203.0.113.5',
			p_user_agent: 'ClinicBrowser/1.0'
		});

		const token = '2026-12-16T21:40:12.123456+00:00';
		await correctAuthorization(
			db,
			{ id: 101, expectedUpdatedAt: token, fields: { auth_number: '009', notes: 'Fixed' } },
			AUDIT_CTX
		);
		expect(db.rpc).toHaveBeenLastCalledWith('update_authorization', {
			p_id: 101,
			p_expected_updated_at: token,
			p_fields: { auth_number: '009', notes: 'Fixed' },
			p_ip_address: '203.0.113.5',
			p_user_agent: 'ClinicBrowser/1.0'
		});

		await updateAuthorization(
			db,
			{ id: 101, expectedUpdatedAt: token, fields: { auth_number: null, renew_on: null } },
			AUDIT_CTX
		);
		expect(db.rpc).toHaveBeenLastCalledWith('update_authorization', {
			p_id: 101,
			p_expected_updated_at: token,
			p_fields: { auth_number: null, renew_on: null },
			p_ip_address: '203.0.113.5',
			p_user_agent: 'ClinicBrowser/1.0'
		});
		await receiveAuthorizationRenewal(
			db,
			{ id: 101, expectedUpdatedAt: token, fields: { facility_id: 1, insurance_id: 2 } },
			AUDIT_CTX
		);
		await resetAuthorizationRenewalToRequested(
			db,
			{ id: 101, expectedUpdatedAt: token },
			AUDIT_CTX
		);
		expect(db.rpc).toHaveBeenLastCalledWith('reset_authorization_renewal_to_requested', {
			p_id: 101,
			p_expected_updated_at: token,
			p_ip_address: '203.0.113.5',
			p_user_agent: 'ClinicBrowser/1.0'
		});
	});
});

describe('mapAuthorizationRpcError', () => {
	function pgError(code: string, message: string, details = '', hint = ''): PostgrestError {
		return { code, message, details, hint, name: 'PostgrestError' } as PostgrestError;
	}

	it('maps permission, validation, not-found, conflict, audit-context, and generic errors safely', () => {
		expect(mapAuthorizationRpcError(pgError('42501', 'Denied', '', 'forbidden'))).toMatchObject({
			status: 403,
			code: 'forbidden'
		});
		expect(
			mapAuthorizationRpcError(pgError('42501', 'Auth req', '', 'unauthenticated'))
		).toMatchObject({
			status: 401,
			code: 'unauthenticated'
		});
		expect(
			mapAuthorizationRpcError(
				pgError(
					'22023',
					'Authorization number must be 150 characters or fewer',
					'auth_number',
					'validation_error'
				)
			)
		).toEqual({
			status: 400,
			code: 'validation_error',
			field: 'auth_number',
			message: 'Authorization number must be 150 characters or fewer'
		});
		expect(mapAuthorizationRpcError(pgError('P0002', 'Missing', 'id', 'not_found'))).toMatchObject({
			status: 404,
			code: 'not_found'
		});
		expect(
			mapAuthorizationRpcError(pgError('P0001', 'Stale', 'stale_record', 'conflict'))
		).toMatchObject({
			status: 409,
			code: 'stale_record'
		});
		expect(
			mapAuthorizationRpcError(pgError('P0001', '', 'renewal_receipt_exists', 'conflict'))
		).toMatchObject({
			status: 409,
			code: 'renewal_receipt_exists',
			message: 'Use Reset to Requested before deleting this authorization.'
		});

		expect(mapAuthorizationRpcError(pgError('23505', 'duplicate key', '', ''))).toMatchObject({
			status: 500,
			code: 'database_error'
		});
		expect(
			mapAuthorizationRpcError(
				pgError('P0001', 'Missing ctx', 'audit_context_missing', 'audit_context')
			)
		).toMatchObject({
			status: 500,
			code: 'audit_context_unavailable'
		});
		// Raw database error must be sanitized
		const sanitized = mapAuthorizationRpcError(
			pgError('23514', 'new row for relation "authorizations" violates check constraint', '', '')
		);
		expect(sanitized.status).toBe(500);
		expect(sanitized.code).toBe('database_error');
		expect(sanitized.message).not.toContain('authorizations');

		// 22023 without validation_error hint (e.g. write_event or internal PG error) must be sanitized to 500
		const internalInvalidParam = mapAuthorizationRpcError(
			pgError(
				'22023',
				'Missing required payload key "operation" for audit:update|dialysis_authorization',
				'',
				''
			)
		);
		expect(internalInvalidParam.status).toBe(500);
		expect(internalInvalidParam.code).toBe('database_error');
		expect(internalInvalidParam.message).not.toContain('payload');
	});
});
