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
vi.mock('$lib/server/db/denials', () => ({
	reopenClosedDenial: vi.fn(),
	updateDenial: vi.fn(),
	getDenialReopenClient: vi.fn()
}));

import { actions } from './(app)/record/[patientId]/+page.server';
import { requirePermission } from '$lib/server/authz';
import { logAudit } from '$lib/server/audit';
import { logAppEvent } from '$lib/server/appEvents';
import { getDenialReopenClient, reopenClosedDenial, updateDenial } from '$lib/server/db/denials';

const REQUEST_ID = '11111111-2222-4333-8444-555555555555';
const USER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function queryChain(result: { data: unknown; error: unknown }) {
	const chain: Record<string, ReturnType<typeof vi.fn>> = {};
	const self = () => chain;
	chain.select = vi.fn(self);
	chain.insert = vi.fn(self);
	chain.eq = vi.fn(self);
	chain.maybeSingle = vi.fn().mockResolvedValue(result);
	chain.single = vi.fn().mockResolvedValue(result);
	return chain;
}

function makeServiceClient(
	lookup: { data: unknown; error: unknown } = { data: null, error: null },
	note: { data: unknown; error: unknown } = { data: { id: 9 }, error: null }
) {
	const denials = queryChain(lookup);
	const notes = queryChain(note);
	const from = vi.fn((table: string) => {
		if (table === 'denials') return denials;
		if (table === 'notes') return notes;
		throw new Error(`unexpected table ${table}`);
	});
	return { client: { from }, denials, notes };
}

function makeEvent(
	form: Record<string, string>,
	{
		patientId = '17',
		user = { id: USER_ID } as { id: string } | null,
		requestId = REQUEST_ID,
		headers,
		clientIp = null as string | null,
		supabase = { from: vi.fn() }
	}: {
		patientId?: string;
		user?: { id: string } | null;
		requestId?: string;
		headers?: Record<string, string>;
		clientIp?: string | null;
		supabase?: { from: ReturnType<typeof vi.fn> };
	} = {}
) {
	return {
		locals: {
			supabase,
			getUser: async () => user,
			requestId,
			clientIp
		},
		params: { patientId },
		request: new Request(`http://localhost/record/${patientId}?/reopenDenial`, {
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
		permissionKey: 'denial.reopen',
		permissionSource: 'new',
		roleIds: [3]
	});
	vi.mocked(getDenialReopenClient).mockImplementation(() => {
		throw new Error('service client not stubbed');
	});
});

describe('record/[patientId] ?/reopenDenial action', () => {
	it('redirects unauthenticated callers to /signin before touching authz or the database', async () => {
		await expect(
			actions.reopenDenial(makeEvent({ id: '42', reason: 'Appeal paid' }, { user: null }))
		).rejects.toMatchObject({ status: 303, location: '/signin' });

		expect(requirePermission).not.toHaveBeenCalled();
		expect(reopenClosedDenial).not.toHaveBeenCalled();
		expect(getDenialReopenClient).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('requires denial.reopen and does not update when permission is denied', async () => {
		vi.mocked(requirePermission).mockRejectedValueOnce({ status: 403 });

		await expect(
			actions.reopenDenial(makeEvent({ id: '42', reason: 'Appeal paid' }))
		).rejects.toMatchObject({ status: 403 });

		expect(requirePermission).toHaveBeenCalledWith(expect.anything(), 'denial.reopen', {
			resourceType: 'denial',
			resourceId: '42',
			subjectPatientId: 17,
			subjectDenialId: 42
		});
		expect(requirePermission).toHaveBeenCalledTimes(1);
		expect(reopenClosedDenial).not.toHaveBeenCalled();
		expect(getDenialReopenClient).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('checks denial.reopen before rejecting an invalid denial id', async () => {
		for (const badId of ['', '0', '-5', '1.5', '42abc']) {
			const result = await actions.reopenDenial(makeEvent({ id: badId, reason: 'Appeal paid' }));
			expect(result).toMatchObject({ status: 400, data: { code: 'invalid_denial_id' } });
		}

		expect(requirePermission).toHaveBeenCalledWith(expect.anything(), 'denial.reopen', {
			resourceType: 'denial',
			resourceId: undefined,
			subjectPatientId: 17,
			subjectDenialId: undefined
		});
		expect(reopenClosedDenial).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('rejects an invalid patient id before permission and the database', async () => {
		const result = await actions.reopenDenial(
			makeEvent({ id: '42', reason: 'Appeal paid' }, { patientId: '17abc' })
		);
		expect(result).toMatchObject({ status: 400, data: { code: 'invalid_patient_id' } });
		expect(requirePermission).not.toHaveBeenCalled();
		expect(reopenClosedDenial).not.toHaveBeenCalled();
	});

	it('rejects an invalid reason and does not write', async () => {
		const service = makeServiceClient();
		vi.mocked(getDenialReopenClient).mockReturnValue(service.client as any);

		for (const reason of ['', '   ', '\n\t']) {
			const result = await actions.reopenDenial(makeEvent({ id: '42', reason }));
			expect(result).toMatchObject({
				status: 400,
				data: { code: 'invalid_reason', error: 'A reason is required.' }
			});
		}

		const tooLong = await actions.reopenDenial(makeEvent({ id: '42', reason: 'a'.repeat(2001) }));
		expect(tooLong).toMatchObject({
			status: 400,
			data: { code: 'invalid_reason', error: 'Reason must be 2000 characters or fewer.' }
		});

		expect(reopenClosedDenial).not.toHaveBeenCalled();
		expect(service.client.from).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('returns 500 and does not use the user client when the service-role client is unavailable', async () => {
		const userFrom = vi.fn();
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.mocked(getDenialReopenClient).mockImplementation(() => {
			throw new Error('Missing required environment variable SUPABASE_SERVICE_ROLE_KEY');
		});

		const result = await actions.reopenDenial(
			makeEvent({ id: '42', reason: 'Appeal paid' }, { supabase: { from: userFrom } })
		);

		expect(result).toMatchObject({
			status: 500,
			data: { error: 'Could not reopen denial. Please try again.' }
		});
		expect(reopenClosedDenial).not.toHaveBeenCalled();
		expect(userFrom).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
		consoleError.mockRestore();
	});

	it('reopens with the route patient id, stores the trimmed reason, and logs audit plus denial.reopened from locals.clientIp', async () => {
		const service = makeServiceClient();
		vi.mocked(getDenialReopenClient).mockReturnValue(service.client as any);
		vi.mocked(reopenClosedDenial).mockResolvedValue({
			data: { id: 42, paid_amount: 80.25 },
			error: null
		});

		const event = makeEvent(
			{
				id: '42',
				patientId: '9999',
				patient_id: '9999',
				reason: '  Appeal paid late  '
			},
			{
				patientId: '17',
				clientIp: '198.51.100.25',
				headers: { 'x-forwarded-for': '203.0.113.99' }
			}
		);

		const result = await actions.reopenDenial(event);
		expect(result).toEqual({ success: true, denialId: 42 });

		expect(reopenClosedDenial).toHaveBeenCalledTimes(1);
		expect(reopenClosedDenial).toHaveBeenCalledWith(service.client, {
			patientId: 17,
			denialId: 42
		});
		expect(event.locals.supabase.from).not.toHaveBeenCalled();
		expect(service.notes.insert).toHaveBeenCalledWith({
			denial_id: 42,
			note: 'Appeal paid late',
			created_by: USER_ID
		});

		expect(logAudit).toHaveBeenCalledTimes(1);
		expect(logAudit).toHaveBeenCalledWith(
			{
				actorRef: USER_ID,
				requestId: REQUEST_ID,
				ipAddress: '198.51.100.25'
			},
			'reopen',
			'denial',
			'42',
			{ endpoint: '/record/[patientId]?/reopenDenial' }
		);
		expect(logAppEvent).toHaveBeenCalledTimes(1);
		expect(logAppEvent).toHaveBeenCalledWith(
			{
				actorRef: USER_ID,
				requestId: REQUEST_ID,
				ipAddress: '198.51.100.25'
			},
			{
				eventName: 'denial.reopened',
				featureArea: 'denial',
				outcome: 'success',
				actorRoleIds: [3],
				permissionKey: 'denial.reopen',
				permissionSource: 'new',
				resourceType: 'denial',
				resourceId: '42',
				subjectPatientId: 17,
				subjectDenialId: 42,
				metadata: { reason: 'Appeal paid late' }
			}
		);
	});

	it('returns denial_not_found when the helper matches nothing for the route patient', async () => {
		const service = makeServiceClient({ data: null, error: null });
		vi.mocked(getDenialReopenClient).mockReturnValue(service.client as any);
		vi.mocked(reopenClosedDenial).mockResolvedValue({ data: null, error: null });

		const result = await actions.reopenDenial(
			makeEvent({ id: '42', patientId: '9999', reason: 'Appeal paid' }, { patientId: '17' })
		);

		expect(result).toMatchObject({
			status: 404,
			data: { code: 'denial_not_found', error: 'Denial not found for this patient.' }
		});
		expect(reopenClosedDenial).toHaveBeenCalledWith(service.client, {
			patientId: 17,
			denialId: 42
		});
		expect(service.notes.insert).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('returns already_open when the denial is open and does not log success', async () => {
		const service = makeServiceClient({
			data: { id: 42, is_closed: false },
			error: null
		});
		vi.mocked(getDenialReopenClient).mockReturnValue(service.client as any);
		vi.mocked(reopenClosedDenial).mockResolvedValue({ data: null, error: null });

		const result = await actions.reopenDenial(makeEvent({ id: '42', reason: 'Appeal paid' }));

		expect(result).toMatchObject({
			status: 409,
			data: { code: 'already_open', error: 'This denial is already open' }
		});
		expect(service.notes.insert).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('returns 500 when the denial is still closed after a zero-row update', async () => {
		const service = makeServiceClient({
			data: { id: 42, is_closed: true },
			error: null
		});
		vi.mocked(getDenialReopenClient).mockReturnValue(service.client as any);
		vi.mocked(reopenClosedDenial).mockResolvedValue({ data: null, error: null });

		const result = await actions.reopenDenial(makeEvent({ id: '42', reason: 'Appeal paid' }));

		expect(result).toMatchObject({
			status: 500,
			data: { error: 'Could not reopen denial. Please try again.' }
		});
		expect(service.notes.insert).not.toHaveBeenCalled();
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});

	it('keeps the reopen audit and denial.reopened event when the note insert fails', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const service = makeServiceClient(
			{ data: null, error: null },
			{ data: null, error: { message: 'note insert failed', code: '23503' } }
		);
		vi.mocked(getDenialReopenClient).mockReturnValue(service.client as any);
		vi.mocked(reopenClosedDenial).mockResolvedValue({
			data: { id: 42, paid_amount: 10 },
			error: null
		});

		const result = await actions.reopenDenial(makeEvent({ id: '42', reason: 'Appeal paid' }));

		expect(result).toMatchObject({
			status: 500,
			data: {
				code: 'note_failed',
				error: 'Denial was reopened but the reason could not be saved.'
			}
		});
		expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'reopen', 'denial', '42', {
			endpoint: '/record/[patientId]?/reopenDenial'
		});
		expect(logAppEvent).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				eventName: 'denial.reopened',
				metadata: { reason: 'Appeal paid' }
			})
		);
		consoleError.mockRestore();
	});
});

describe('record/[patientId] ?/updateDenial action', () => {
	function updateEvent(form: Record<string, string>) {
		return {
			locals: {
				supabase: { from: vi.fn() },
				getUser: async () => ({ id: USER_ID }),
				requestId: REQUEST_ID,
				clientIp: '198.51.100.25'
			},
			params: { patientId: '17' },
			request: new Request('http://localhost/record/17?/updateDenial', {
				method: 'POST',
				body: new URLSearchParams(form)
			})
		} as any;
	}

	it('ignores a submitted is_closed flag and records the row value on denial.updated', async () => {
		vi.mocked(updateDenial).mockResolvedValueOnce({
			data: { id: 42, is_closed: false } as any,
			error: null
		});

		const opened = await actions.updateDenial(
			updateEvent({
				id: '42',
				service_start_date: '2026-01-10',
				paid_amount: '50',
				is_closed: 'true'
			})
		);
		expect(opened).toEqual({ success: true });

		const openPayload = vi.mocked(updateDenial).mock.calls[0][2] as Record<string, unknown>;
		expect(openPayload).not.toHaveProperty('is_closed');
		expect(openPayload.service_start_date).toBe('2026-01-10');
		expect(logAppEvent).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				eventName: 'denial.updated',
				metadata: { is_closed: false }
			})
		);
		expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'update', 'denial', '42');

		vi.mocked(updateDenial).mockResolvedValueOnce({
			data: { id: 43, is_closed: true } as any,
			error: null
		});
		const closed = await actions.updateDenial(
			updateEvent({
				id: '43',
				service_start_date: '2026-02-10',
				is_closed: 'false'
			})
		);
		expect(closed).toEqual({ success: true });

		const closedPayload = vi.mocked(updateDenial).mock.calls[1][2] as Record<string, unknown>;
		expect(closedPayload).not.toHaveProperty('is_closed');
		expect(logAppEvent).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({
				eventName: 'denial.updated',
				metadata: { is_closed: true }
			})
		);
		expect(logAppEvent).not.toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ eventName: 'denial.closed' })
		);
	});

	it('fails without an event when the update returns no row', async () => {
		vi.mocked(updateDenial).mockResolvedValueOnce({
			data: null,
			error: { message: 'No rows', code: 'PGRST116', details: '', hint: '' } as any
		});

		const result = await actions.updateDenial(
			updateEvent({ id: '42', service_start_date: '2026-01-10', is_closed: 'true' })
		);
		expect(result).toMatchObject({ status: 400, data: { error: 'No rows' } });
		expect(logAudit).not.toHaveBeenCalled();
		expect(logAppEvent).not.toHaveBeenCalled();
	});
});
