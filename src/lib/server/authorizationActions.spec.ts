import { error } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	mockRequireAuthorizationAccess,
	mockRequireInlinePatientCreateAccess,
	mockResolveAuditContext,
	mockLogPatientLookupAudit,
	mockSearchPatientOptions,
	mockGetAuthorization,
	mockCreateAuthorization,
	mockUpdateAuthorization,
	mockCorrectAuthorization,
	mockSetAuthorizationClosed,
	mockDeleteAuthorization
} = vi.hoisted(() => ({
	mockRequireAuthorizationAccess: vi.fn(),
	mockRequireInlinePatientCreateAccess: vi.fn(),
	mockResolveAuditContext: vi.fn(),
	mockLogPatientLookupAudit: vi.fn(),
	mockSearchPatientOptions: vi.fn(),
	mockGetAuthorization: vi.fn(),
	mockCreateAuthorization: vi.fn(),
	mockUpdateAuthorization: vi.fn(),
	mockCorrectAuthorization: vi.fn(),
	mockSetAuthorizationClosed: vi.fn(),
	mockDeleteAuthorization: vi.fn()
}));

vi.mock('$lib/server/authorizationAccess', () => ({
	requireAuthorizationAccess: (...args: unknown[]) => mockRequireAuthorizationAccess(...args),
	requireInlinePatientCreateAccess: (...args: unknown[]) =>
		mockRequireInlinePatientCreateAccess(...args)
}));
vi.mock('$lib/server/authorizationAudit', () => ({
	resolveAuthorizationAuditContext: (...args: unknown[]) => mockResolveAuditContext(...args),
	logPatientLookupAudit: (...args: unknown[]) => mockLogPatientLookupAudit(...args)
}));
vi.mock('$lib/server/clinicDate', () => ({
	clinicToday: () => '2026-12-16'
}));
vi.mock('$lib/server/db/patients', () => ({
	searchPatientOptions: (...args: unknown[]) => mockSearchPatientOptions(...args)
}));
vi.mock('$lib/server/db/authorizations', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/db/authorizations')>(
		'$lib/server/db/authorizations'
	);
	return {
		...actual,
		getAuthorization: (...args: unknown[]) => mockGetAuthorization(...args),
		createAuthorization: (...args: unknown[]) => mockCreateAuthorization(...args),
		updateAuthorization: (...args: unknown[]) => mockUpdateAuthorization(...args),
		correctAuthorization: (...args: unknown[]) => mockCorrectAuthorization(...args),
		setAuthorizationClosed: (...args: unknown[]) => mockSetAuthorizationClosed(...args),
		deleteAuthorization: (...args: unknown[]) => mockDeleteAuthorization(...args)
	};
});

import {
	handleCorrectAuthorizationAction,
	handleCreateAuthorizationAction,
	handleDeleteAuthorizationAction,
	handleFindPatientAction,
	handleSetAuthorizationClosedAction,
	handleUpdateAuthorizationAction
} from './authorizationActions';

const TOKEN = '2026-12-16T21:40:12.123456+00:00';

function makePostEvent(fields: Record<string, string>, url = 'http://localhost/authorizations') {
	return {
		request: new Request(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				'user-agent': 'AuthActionTest/1.0'
			},
			body: new URLSearchParams(fields)
		}),
		locals: {
			supabase: { marker: 'sb' },
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' })
		},
		url: new URL(url)
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	mockRequireAuthorizationAccess.mockResolvedValue({ id: 'user-1' });
	mockRequireInlinePatientCreateAccess.mockResolvedValue(undefined);
	mockResolveAuditContext.mockResolvedValue({
		actorId: 'user-1',
		requestId: '11111111-2222-4333-8444-555555555555',
		ipAddress: '198.51.100.12',
		userAgent: 'AuthActionTest/1.0'
	});
	mockLogPatientLookupAudit.mockResolvedValue(undefined);
});

describe('authorizationActions', () => {
	it('findPatient validates meaningful query, returns options, and audits view|patients', async () => {
		const emptyRes = (await handleFindPatientAction(makePostEvent({ last_name: 'a' }))) as any;
		expect(emptyRes.status).toBe(400);
		expect(mockSearchPatientOptions).not.toHaveBeenCalled();

		const matches = [{ id: 10, first_name: 'Jane', last_name: 'Doe', date_of_birth: '1980-05-01' }];
		mockSearchPatientOptions.mockResolvedValue({
			data: { patients: matches, truncated: false },
			error: null
		});

		const event = makePostEvent({ last_name: 'Doe' }, 'http://localhost/authorizations/new');
		const okRes = (await handleFindPatientAction(event)) as any;

		expect(okRes).toEqual({ patients: matches, truncated: false, searched: true });
		expect(mockLogPatientLookupAudit).toHaveBeenCalledWith(event, 'user-1', {
			endpoint: '/authorizations/new?/findPatient',
			resultCount: 1
		});
	});

	it('create enforces patient.create for inline mode and redirects on success', async () => {
		mockRequireInlinePatientCreateAccess.mockImplementation(async () => {
			error(403, 'Forbidden');
		});

		await expect(
			handleCreateAuthorizationAction(
				makePostEvent({
					patient_mode: 'new',
					'new_patient.first_name': 'Jane',
					'new_patient.last_name': 'Doe',
					'new_patient.date_of_birth': '1980-05-01',
					facility_id: '1',
					insurance_id: '2'
				})
			)
		).rejects.toMatchObject({ status: 403 });
		expect(mockCreateAuthorization).not.toHaveBeenCalled();

		mockRequireInlinePatientCreateAccess.mockResolvedValue(undefined);
		mockCreateAuthorization.mockResolvedValue({ data: 77, error: null });

		await expect(
			handleCreateAuthorizationAction(
				makePostEvent({
					patient_mode: 'new',
					'new_patient.first_name': 'Jane',
					'new_patient.last_name': 'Doe',
					'new_patient.date_of_birth': '1980-05-01',
					facility_id: '1',
					insurance_id: '2'
				})
			)
		).rejects.toMatchObject({ status: 303, location: '/authorizations/77' });

		expect(mockCreateAuthorization).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{
				patient: {
					mode: 'new',
					firstName: 'Jane',
					lastName: 'Doe',
					dateOfBirth: '1980-05-01'
				},
				fields: {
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
				}
			},
			expect.objectContaining({ ipAddress: '198.51.100.12' })
		);
	});

	it('correct rejects open records with invalid_transition without calling update RPC', async () => {
		mockGetAuthorization.mockResolvedValue({
			data: {
				authorization: { id: 15, is_closed: false },
				history: [],
				history_total: 0
			},
			error: null
		});

		const res = (await handleCorrectAuthorizationAction(
			makePostEvent({
				id: '15',
				expected_updated_at: TOKEN,
				auth_number: 'AUTH-15',
				member_id: 'MEM-1',
				notes: 'Attempted correction on open record',
				confirm_correction: 'true'
			}),
			15
		)) as any;

		expect(res.status).toBe(409);
		expect(res.data.code).toBe('invalid_transition');
		expect(mockCorrectAuthorization).not.toHaveBeenCalled();
	});

	it('correct maps auth_number clearing RPC error to a 400 field validation error', async () => {
		mockGetAuthorization.mockResolvedValue({
			data: {
				authorization: { id: 15, is_closed: true },
				history: [],
				history_total: 0
			},
			error: null
		});
		mockCorrectAuthorization.mockResolvedValue({
			data: null,
			error: {
				code: '22023',
				hint: 'validation_error',
				details: 'auth_number',
				message: 'Authorization number cannot be cleared on a received authorization'
			}
		});

		const res = (await handleCorrectAuthorizationAction(
			makePostEvent({
				id: '15',
				expected_updated_at: TOKEN,
				auth_number: '',
				member_id: 'MEM-1',
				notes: 'Updated',
				confirm_correction: 'true'
			}),
			15
		)) as any;

		expect(res.status).toBe(400);
		expect(res.data.code).toBe('validation_error');
		expect(res.data.correctForm.errors.auth_number).toContain(
			'Authorization number cannot be cleared on a received authorization'
		);
	});

	it('update, close, reopen, and delete preserve opaque microsecond tokens and map 409 conflicts', async () => {
		mockUpdateAuthorization.mockResolvedValue({
			data: null,
			error: {
				code: 'P0001',
				hint: 'conflict',
				details: 'stale_record',
				message: 'stale'
			}
		});

		const updateRes = (await handleUpdateAuthorizationAction(
			makePostEvent({
				id: '12',
				expected_updated_at: TOKEN,
				facility_id: '1',
				insurance_id: '2'
			}),
			12
		)) as any;
		expect(updateRes.status).toBe(409);
		expect(updateRes.data.code).toBe('stale_record');
		expect(mockUpdateAuthorization).toHaveBeenCalledWith(
			{ marker: 'sb' },
			expect.objectContaining({ id: 12, expectedUpdatedAt: TOKEN }),
			expect.anything()
		);

		mockSetAuthorizationClosed.mockResolvedValue({ data: 12, error: null });
		const closeRes = (await handleSetAuthorizationClosedAction(
			makePostEvent({ id: '12', expected_updated_at: TOKEN }),
			true,
			12
		)) as any;
		expect(closeRes.success).toBe(true);
		expect(closeRes.closed).toBe(true);
		expect(mockSetAuthorizationClosed).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{ id: 12, expectedUpdatedAt: TOKEN, closed: true },
			expect.anything()
		);

		const reopenRes = (await handleSetAuthorizationClosedAction(
			makePostEvent({ id: '12', expected_updated_at: TOKEN }),
			false,
			12
		)) as any;
		expect(reopenRes.success).toBe(true);
		expect(reopenRes.closed).toBe(false);
		expect(mockSetAuthorizationClosed).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{ id: 12, expectedUpdatedAt: TOKEN, closed: false },
			expect.anything()
		);

		mockDeleteAuthorization.mockResolvedValue({ data: 12, error: null });
		await expect(
			handleDeleteAuthorizationAction(
				makePostEvent({
					id: '12',
					expected_updated_at: TOKEN,
					return_to: '/authorizations?search=Doe'
				}),
				{ routeAuthId: 12, redirectOnSuccess: true }
			)
		).rejects.toMatchObject({ status: 303, location: '/authorizations?search=Doe' });
	});
});
