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
	mockDeleteAuthorization,
	mockRequestAuthorizationRenewal,
	mockUndoAuthorizationRequest,
	mockReceiveAuthorizationRenewal,
	mockResetAuthorizationRenewalToRequested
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
	mockDeleteAuthorization: vi.fn(),
	mockRequestAuthorizationRenewal: vi.fn(),
	mockUndoAuthorizationRequest: vi.fn(),
	mockReceiveAuthorizationRenewal: vi.fn(),
	mockResetAuthorizationRenewalToRequested: vi.fn()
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
		deleteAuthorization: (...args: unknown[]) => mockDeleteAuthorization(...args),
		requestAuthorizationRenewal: (...args: unknown[]) => mockRequestAuthorizationRenewal(...args),
		undoAuthorizationRequest: (...args: unknown[]) => mockUndoAuthorizationRequest(...args),
		receiveAuthorizationRenewal: (...args: unknown[]) => mockReceiveAuthorizationRenewal(...args),
		resetAuthorizationRenewalToRequested: (...args: unknown[]) =>
			mockResetAuthorizationRenewalToRequested(...args)
	};
});

import {
	handleCorrectAuthorizationAction,
	handleCreateAuthorizationAction,
	handleDeleteAuthorizationAction,
	handleFindPatientAction,
	handleReceiveRenewalAction,
	handleRequestRenewalAction,
	handleSetAuthorizationClosedAction,
	handleResetToRequestedAction,
	handleUndoRequestAction,
	handleUpdateAuthorizationAction
} from './authorizationActions';

const TOKEN = '2026-12-16T21:40:12.123456+00:00';

function mockAuthorization(overrides: Record<string, unknown> = {}) {
	mockGetAuthorization.mockResolvedValue({
		data: {
			authorization: {
				id: 20,
				updated_at: TOKEN,
				is_closed: false,
				patient_is_active: true,
				renewal_requested_at: null,
				renewal_received_at: null,
				auth_number: null,
				qty: null,
				start_date: null,
				end_date: null,
				renew_on: null,
				...overrides
			},
			history: [],
			history_total: 0
		},
		error: null
	});
}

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
	mockAuthorization();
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
		mockAuthorization({ id: 15, is_closed: false });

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

	it.each([null, TOKEN])('allows historical correction with receipt %s', async (receivedAt) => {
		mockAuthorization({ id: 15, is_closed: true, renewal_received_at: receivedAt });
		mockCorrectAuthorization.mockResolvedValue({ data: 15, error: null });

		const res = await handleCorrectAuthorizationAction(
			makePostEvent({
				id: '15',
				expected_updated_at: TOKEN,
				auth_number: '  ',
				member_id: 'MEM-1',
				confirm_correction: 'true'
			}),
			15
		);

		expect(res).toMatchObject({ form: { message: 'Historical authorization details updated.' } });
		expect(mockCorrectAuthorization).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{ id: 15, expectedUpdatedAt: TOKEN, fields: { auth_number: null, member_id: 'MEM-1' } },
			expect.anything()
		);
	});

	it('edits a Renewed authorization with blank optional fields and omits absent fields', async () => {
		mockAuthorization({ renewal_requested_at: TOKEN, renewal_received_at: TOKEN });
		mockUpdateAuthorization.mockResolvedValue({ data: 20, error: null });

		const res = await handleUpdateAuthorizationAction(
			makePostEvent({
				id: '20',
				expected_updated_at: TOKEN,
				auth_number: '   ',
				qty: '',
				start_date: '',
				end_date: '',
				renew_on: ''
			}),
			20
		);

		expect(res).toMatchObject({ form: { message: 'Authorization updated successfully.' } });
		expect(mockUpdateAuthorization).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{
				id: 20,
				expectedUpdatedAt: TOKEN,
				fields: { auth_number: null, qty: null, start_date: null, end_date: null, renew_on: null }
			},
			expect.anything()
		);
	});

	it('surfaces field errors from SQL when an edit must validate against the stored values', async () => {
		mockUpdateAuthorization.mockResolvedValue({
			data: null,
			error: {
				code: '22023',
				hint: 'validation_error',
				details: 'end_date',
				message: 'End date must be on or after start date'
			}
		});
		const res = await handleUpdateAuthorizationAction(
			makePostEvent({ id: '20', expected_updated_at: TOKEN, start_date: '2027-01-12' }),
			20
		);
		expect(res).toMatchObject({
			status: 400,
			data: {
				code: 'validation_error',
				editForm: {
					data: { start_date: '2027-01-12' },
					errors: { end_date: ['End date must be on or after start date'] }
				}
			}
		});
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

	it('requests and undoes requests for incomplete authorizations even with archived patients', async () => {
		mockAuthorization({ id: 14, patient_is_active: false });
		mockRequestAuthorizationRenewal.mockResolvedValue({ data: 14, error: null });
		const reqRes = (await handleRequestRenewalAction(
			makePostEvent({ id: '14', expected_updated_at: TOKEN })
		)) as any;
		expect(reqRes).toMatchObject({ success: true, action: 'request', authorizationId: 14 });
		expect(mockRequireAuthorizationAccess).toHaveBeenCalledWith(expect.anything(), 'request', 14);
		expect(mockRequestAuthorizationRenewal).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{ id: 14, expectedUpdatedAt: TOKEN },
			expect.anything()
		);

		mockUndoAuthorizationRequest.mockResolvedValue({
			data: null,
			error: {
				code: 'P0001',
				hint: 'conflict',
				details: 'invalid_transition',
				message: 'cannot undo'
			}
		});
		const undoFail = (await handleUndoRequestAction(
			makePostEvent({ id: '14', expected_updated_at: TOKEN }),
			14
		)) as any;
		expect(undoFail.status).toBe(409);
		expect(undoFail.data.code).toBe('invalid_transition');

		mockUndoAuthorizationRequest.mockResolvedValue({ data: 14, error: null });
		const undoOk = (await handleUndoRequestAction(
			makePostEvent({ id: '14', expected_updated_at: TOKEN }),
			14
		)) as any;
		expect(undoOk).toMatchObject({ success: true, action: 'undoRequest', authorizationId: 14 });
	});

	it('does not submit Mark requested for a requested or closed record', async () => {
		for (const fields of [{ renewal_requested_at: TOKEN }, { is_closed: true }]) {
			mockAuthorization(fields);
			await expect(
				handleRequestRenewalAction(makePostEvent({ id: '20', expected_updated_at: TOKEN }))
			).resolves.toMatchObject({ status: 409, data: { code: 'invalid_transition' } });
		}
		expect(mockRequestAuthorizationRenewal).not.toHaveBeenCalled();
	});

	const approvalFields = {
		id: '20',
		expected_updated_at: TOKEN,
		facility_id: '1',
		insurance_id: '2',
		auth_number: '00999',
		notes: 'Keep this edit'
	};

	it.each([
		[{ facility_id: '' }, 'facility_id'],
		[{ insurance_id: '' }, 'insurance_id'],
		[{ start_date: '2027-01-10', end_date: '' }, 'end_date'],
		[{ start_date: '', end_date: '2027-01-10' }, 'start_date'],
		[{ start_date: '2027-02-10', end_date: '2027-01-10' }, 'end_date'],
		[{ qty: '1.5' }, 'qty']
	] as const)('validates approval fields and preserves edits with %o', async (invalid, field) => {
		const res = await handleReceiveRenewalAction(makePostEvent({ ...approvalFields, ...invalid }));
		expect(res).toMatchObject({
			status: 400,
			data: {
				code: 'validation_error',
				receiveForm: {
					data: { auth_number: '00999', notes: 'Keep this edit', ...invalid },
					errors: { [field]: expect.any(Array) }
				}
			}
		});
		expect(mockReceiveAuthorizationRenewal).not.toHaveBeenCalled();
	});

	it.each([null, TOKEN])(
		'records approval on an incomplete auth with request %s',
		async (requestedAt) => {
			mockAuthorization({ renewal_requested_at: requestedAt });
			mockReceiveAuthorizationRenewal.mockResolvedValue({ data: 21, error: null });
			const res = await handleReceiveRenewalAction(
				makePostEvent({ ...approvalFields, start_date: '', end_date: '', renew_on: '' }),
				20
			);

			expect(res).toMatchObject({
				success: true,
				action: 'receive',
				authorizationId: 20,
				newAuthorizationId: 21,
				message: 'Approval recorded and new authorization created.'
			});
			expect(mockRequireAuthorizationAccess).toHaveBeenCalledWith(expect.anything(), 'receive', 20);
			expect(mockReceiveAuthorizationRenewal).toHaveBeenCalledWith(
				{ marker: 'sb' },
				{
					id: 20,
					expectedUpdatedAt: TOKEN,
					fields: {
						facility_id: 1,
						insurance_id: 2,
						auth_number: '00999',
						member_id: null,
						qty: null,
						start_date: null,
						end_date: null,
						renew_on: null,
						request_method: null,
						notes: 'Keep this edit'
					}
				},
				expect.anything()
			);
		}
	);

	it.each([
		[{ is_closed: true }, 'invalid_transition'],
		[{ patient_is_active: false }, 'archived_patient'],
		[{ renewal_received_at: TOKEN }, 'already_received']
	] as const)('rejects approval when the current authorization has %o', async (row, code) => {
		mockAuthorization(row);
		await expect(handleReceiveRenewalAction(makePostEvent(approvalFields))).resolves.toMatchObject({
			status: 409,
			data: { code }
		});
		expect(mockReceiveAuthorizationRenewal).not.toHaveBeenCalled();
	});

	it('surfaces the transactional stale and archived patient conflicts', async () => {
		mockAuthorization();
		for (const code of ['stale_record', 'archived_patient']) {
			mockReceiveAuthorizationRenewal.mockResolvedValueOnce({
				data: null,
				error: { code: 'P0001', hint: 'conflict', details: code, message: 'conflict' }
			});
			await expect(
				handleReceiveRenewalAction(makePostEvent(approvalFields))
			).resolves.toMatchObject({ status: 409, data: { code } });
		}
	});

	it('resets the receipt with an opaque token and reports a repeat reset conflict', async () => {
		await expect(
			handleResetToRequestedAction(makePostEvent({ id: '20', expected_updated_at: '' }), 20)
		).resolves.toMatchObject({ status: 400, data: { code: 'validation_error' } });
		expect(mockResetAuthorizationRenewalToRequested).not.toHaveBeenCalled();

		mockResetAuthorizationRenewalToRequested.mockResolvedValueOnce({ data: 20, error: null });
		await expect(
			handleResetToRequestedAction(makePostEvent({ id: '20', expected_updated_at: TOKEN }), 20)
		).resolves.toMatchObject({
			success: true,
			action: 'resetToRequested',
			authorizationId: 20,
			message: 'Renewal reset to Requested.'
		});
		expect(mockRequireAuthorizationAccess).toHaveBeenCalledWith(
			expect.anything(),
			'resetToRequested',
			20
		);
		expect(mockResetAuthorizationRenewalToRequested).toHaveBeenCalledWith(
			{ marker: 'sb' },
			{ id: 20, expectedUpdatedAt: TOKEN },
			expect.anything()
		);

		mockResetAuthorizationRenewalToRequested.mockResolvedValueOnce({
			data: null,
			error: { code: 'P0001', hint: 'conflict', details: 'not_renewed', message: '' }
		});
		await expect(
			handleResetToRequestedAction(makePostEvent({ id: '20', expected_updated_at: TOKEN }), 20)
		).resolves.toMatchObject({ status: 409, data: { code: 'not_renewed' } });
	});
});
