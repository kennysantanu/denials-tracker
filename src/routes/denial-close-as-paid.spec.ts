import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/authz', () => ({ requirePermission: vi.fn() }));
vi.mock('$lib/server/audit', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/audit')>('$lib/server/audit');
	return {
		...actual,
		logAudit: vi.fn()
	};
});
vi.mock('$lib/server/appEvents', () => ({ logAppEvent: vi.fn() }));
vi.mock('$lib/server/db/denials', () => ({ closeDenialAsPaid: vi.fn() }));

import { actions } from './(app)/record/[patientId]/+page.server';
import { requirePermission } from '$lib/server/authz';
import { logAudit } from '$lib/server/audit';
import { logAppEvent } from '$lib/server/appEvents';
import { closeDenialAsPaid } from '$lib/server/db/denials';

const REQUEST_ID = '11111111-2222-4333-8444-555555555555';
const RPC_REQUEST_ID = '99999999-8888-4777-8666-555555555555';
const USER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function makeEvent(
	form: Record<string, string>,
	{
		patientId = '17',
		user = { id: USER_ID } as { id: string } | null,
		requestId = REQUEST_ID,
		headers,
		clientAddress
	}: {
		patientId?: string;
		user?: { id: string } | null;
		requestId?: string;
		headers?: Record<string, string>;
		clientAddress?: string;
	} = {}
) {
	const supabase = {};
	return {
		locals: {
			supabase,
			getUser: async () => user,
			requestId,
			clientIp: clientAddress ?? null
		},
		params: { patientId },
		getClientAddress: clientAddress ? () => clientAddress : undefined,
		request: new Request(`http://localhost/record/${patientId}?/closeDenialAsPaid`, {
			method: 'POST',
			headers,
			body: new URLSearchParams(form)
		})
	} as any;
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(requirePermission).mockResolvedValue({
		allowed: true,
		permissionKey: 'denial.close',
		permissionSource: 'new',
		roleIds: [3]
	});
});

describe('record/[patientId] ?/closeDenialAsPaid action', () => {
	it('redirects unauthenticated callers to /signin before touching authz or RPC', async () => {
		await expect(
			actions.closeDenialAsPaid(makeEvent({ id: '42', paid_amount: '100.00' }, { user: null }))
		).rejects.toMatchObject({ status: 303, location: '/signin' });

		expect(requirePermission).not.toHaveBeenCalled();
		expect(closeDenialAsPaid).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('gates on denial.close and stops when permission is denied', async () => {
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });

		await expect(
			actions.closeDenialAsPaid(makeEvent({ id: '42', paid_amount: '100.00' }))
		).rejects.toMatchObject({ status: 403 });

		expect(requirePermission).toHaveBeenCalledWith(expect.anything(), 'denial.close', {
			resourceType: 'denial',
			resourceId: '42',
			subjectPatientId: 17,
			subjectDenialId: 42
		});
		expect(closeDenialAsPaid).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('gates on denial.read in addition to denial.close and stops when denial.read is denied', async () => {
		vi.mocked(requirePermission)
			.mockResolvedValueOnce({
				allowed: true,
				permissionKey: 'denial.close',
				permissionSource: 'new',
				roleIds: [3]
			})
			.mockRejectedValueOnce({ status: 403 });

		await expect(
			actions.closeDenialAsPaid(makeEvent({ id: '42', paid_amount: '100.00' }))
		).rejects.toMatchObject({ status: 403 });

		const expectedContext = {
			resourceType: 'denial',
			resourceId: '42',
			subjectPatientId: 17,
			subjectDenialId: 42
		};
		expect(requirePermission).toHaveBeenNthCalledWith(
			1,
			expect.anything(),
			'denial.close',
			expectedContext
		);
		expect(requirePermission).toHaveBeenNthCalledWith(
			2,
			expect.anything(),
			'denial.read',
			expectedContext
		);
		expect(closeDenialAsPaid).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('rejects invalid patient IDs and malformed denial IDs without calling RPC', async () => {
		const badPatient = await actions.closeDenialAsPaid(
			makeEvent({ id: '42', paid_amount: '100' }, { patientId: '17abc' })
		);
		expect(badPatient).toMatchObject({ status: 400, data: { code: 'invalid_patient_id' } });

		for (const badId of ['', '0', '-5', '1.5', '42abc']) {
			const result = await actions.closeDenialAsPaid(
				makeEvent({ id: badId, paid_amount: '100.00' })
			);
			expect(result).toMatchObject({ status: 400, data: { code: 'invalid_denial_id' } });
		}

		expect(closeDenialAsPaid).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('rejects zero, negative, blank, non-numeric, non-finite, and sub-cent amounts without calling RPC', async () => {
		for (const zeroOrNeg of ['0', '0.0', '0.00', '.00', '-1', '-0.01']) {
			const result = await actions.closeDenialAsPaid(
				makeEvent({ id: '42', paid_amount: zeroOrNeg })
			);
			expect(result).toMatchObject({
				status: 400,
				data: {
					code: 'invalid_paid_amount',
					error: 'Enter a paid amount greater than zero.'
				}
			});
		}

		for (const badAmount of [
			'',
			'   ',
			'abc',
			'NaN',
			'Infinity',
			'-Infinity',
			'1e2',
			'$50',
			'1,000',
			'12.345',
			'0.001',
			'10.500'
		]) {
			const result = await actions.closeDenialAsPaid(
				makeEvent({ id: '42', paid_amount: badAmount })
			);
			expect(result).toMatchObject({
				status: 400,
				data: { code: 'invalid_paid_amount' }
			});
		}

		expect(closeDenialAsPaid).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('takes patientId from the route, forwards resolved client IP and user agent to the RPC, records both request ids in denial.closed metadata, and does not write a second audit row', async () => {
		vi.mocked(closeDenialAsPaid).mockResolvedValue({
			data: {
				ok: true,
				denial_id: 42,
				note_id: 99,
				paid_label_id: 5,
				paid_amount: 125.5,
				request_id: RPC_REQUEST_ID
			},
			error: null
		});

		const event = makeEvent(
			{
				id: '42',
				patientId: '9999',
				patient_id: '9999',
				paid_amount: '125.50',
				note: '  EOB #8841  '
			},
			{
				patientId: '17',
				clientAddress: '198.51.100.25',
				headers: {
					'x-forwarded-for': '203.0.113.99',
					'user-agent': 'Mozilla/5.0 UnitTestBrowser/1.0'
				}
			}
		);

		const result = await actions.closeDenialAsPaid(event);
		expect(result).toEqual({ success: true, denialId: 42 });

		expect(closeDenialAsPaid).toHaveBeenCalledTimes(1);
		expect(closeDenialAsPaid).toHaveBeenCalledWith(event.locals.supabase, {
			patientId: 17,
			denialId: 42,
			paidAmount: 125.5,
			note: 'EOB #8841',
			ipAddress: '198.51.100.25',
			userAgent: 'Mozilla/5.0 UnitTestBrowser/1.0'
		});

		expect(logAppEvent).toHaveBeenCalledTimes(1);
		expect(logAppEvent).toHaveBeenCalledWith(
			{
				actorRef: USER_ID,
				requestId: RPC_REQUEST_ID,
				ipAddress: '198.51.100.25'
			},
			expect.objectContaining({
				eventName: 'denial.closed',
				featureArea: 'denial',
				outcome: 'success',
				actorRoleIds: [3],
				permissionKey: 'denial.close',
				resourceType: 'denial',
				resourceId: '42',
				subjectPatientId: 17,
				subjectDenialId: 42,
				metadata: {
					is_closed: true,
					via: 'close_as_paid',
					request_id: RPC_REQUEST_ID,
					page_request_id: REQUEST_ID
				}
			})
		);
		expect(logAudit).not.toHaveBeenCalled();
	});

	it('sends null note, ipAddress, and userAgent when absent or whitespace-only', async () => {
		vi.mocked(closeDenialAsPaid).mockResolvedValue({
			data: {
				ok: true,
				denial_id: 42,
				note_id: 100,
				paid_label_id: 5,
				paid_amount: 50,
				request_id: RPC_REQUEST_ID
			},
			error: null
		});

		const event = makeEvent({ id: '42', paid_amount: '50', note: '   \n  ' });
		expect(await actions.closeDenialAsPaid(event)).toEqual({ success: true, denialId: 42 });
		expect(closeDenialAsPaid).toHaveBeenCalledWith(event.locals.supabase, {
			patientId: 17,
			denialId: 42,
			paidAmount: 50,
			note: null,
			ipAddress: null,
			userAgent: null
		});
	});

	it('maps known RPC failure codes cleanly and never emits denial.closed on failure', async () => {
		vi.mocked(closeDenialAsPaid).mockResolvedValueOnce({
			data: { ok: false, code: 'already_closed' },
			error: null
		});
		expect(
			await actions.closeDenialAsPaid(makeEvent({ id: '42', paid_amount: '75.00' }))
		).toMatchObject({
			status: 409,
			data: { code: 'already_closed', error: 'This denial is already closed' }
		});

		vi.mocked(closeDenialAsPaid).mockResolvedValueOnce({
			data: { ok: false, code: 'paid_label_missing' },
			error: null
		});
		expect(
			await actions.closeDenialAsPaid(makeEvent({ id: '42', paid_amount: '75.00' }))
		).toMatchObject({
			status: 422,
			data: {
				code: 'paid_label_missing',
				error: 'The Paid label is missing. Ask an administrator to restore it.'
			}
		});

		vi.mocked(closeDenialAsPaid).mockResolvedValueOnce({
			data: { ok: false, code: 'paid_label_ambiguous' },
			error: null
		});
		expect(
			await actions.closeDenialAsPaid(makeEvent({ id: '42', paid_amount: '75.00' }))
		).toMatchObject({
			status: 422,
			data: { code: 'paid_label_ambiguous' }
		});

		vi.mocked(closeDenialAsPaid).mockResolvedValueOnce({
			data: { ok: false, code: 'denial_not_found' },
			error: null
		});
		expect(
			await actions.closeDenialAsPaid(makeEvent({ id: '42', paid_amount: '75.00' }))
		).toMatchObject({
			status: 404,
			data: { code: 'denial_not_found' }
		});

		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('hides raw database error details behind a generic message on unexpected failures', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.mocked(closeDenialAsPaid).mockResolvedValueOnce({
			data: null,
			error: {
				code: 'P0001',
				message: 'sensitive internal constraint detail',
				details: '',
				hint: ''
			} as any
		});

		const result = await actions.closeDenialAsPaid(makeEvent({ id: '42', paid_amount: '75.00' }));
		expect(result).toMatchObject({
			status: 500,
			data: {
				code: 'close_failed',
				error: 'Could not close denial. Please try again.'
			}
		});
		expect(JSON.stringify(result)).not.toContain('sensitive internal');
		expect(logAppEvent).not.toHaveBeenCalled();
		consoleError.mockRestore();
	});

	it('maps tagged 42501 audit write failures to HTTP 500 audit_write_failed instead of 403 forbidden', async () => {
		vi.mocked(closeDenialAsPaid).mockResolvedValueOnce({
			data: null,
			error: {
				code: '42501',
				message: 'permission denied for table audit_log',
				details: '',
				hint: 'audit_write_failed'
			} as any
		});

		const taggedResult = await actions.closeDenialAsPaid(
			makeEvent({ id: '42', paid_amount: '75.00' })
		);
		expect(taggedResult).toMatchObject({
			status: 500,
			data: {
				code: 'audit_write_failed',
				error: 'Unable to record the audit entry for this action. No changes were saved.'
			}
		});
		expect(JSON.stringify(taggedResult)).not.toContain('audit_log');

		vi.mocked(closeDenialAsPaid).mockResolvedValueOnce({
			data: null,
			error: {
				code: '42501',
				message: 'Missing permission: denial.close',
				details: '',
				hint: ''
			} as any
		});
		const ordinaryForbidden = await actions.closeDenialAsPaid(
			makeEvent({ id: '42', paid_amount: '75.00' })
		);
		expect(ordinaryForbidden).toMatchObject({
			status: 403,
			data: {
				code: 'forbidden',
				error: 'You do not have permission to close this denial.'
			}
		});
		expect(logAppEvent).not.toHaveBeenCalled();
	});
});
