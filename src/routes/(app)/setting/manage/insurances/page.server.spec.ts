import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRequirePermission, mockLogAudit, mockDeleteInsurance } = vi.hoisted(() => ({
	mockRequirePermission: vi.fn(),
	mockLogAudit: vi.fn(),
	mockDeleteInsurance: vi.fn()
}));

vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args)
}));
vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));
vi.mock('$lib/server/db/insurances', () => ({
	getInsurances: vi.fn(),
	createInsurance: vi.fn(),
	updateInsurance: vi.fn(),
	deleteInsurance: (...args: unknown[]) => mockDeleteInsurance(...args)
}));

import { actions } from './+page.server';

function makeEvent(fields: Record<string, string>) {
	const body = new URLSearchParams(fields);
	return {
		request: new Request('http://localhost/setting/manage/insurances', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body
		}),
		locals: {
			supabase: {},
			getUser: vi.fn().mockResolvedValue({ id: 'user-1', email: 'admin@example.com' }),
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '127.0.0.1'
		},
		url: new URL('http://localhost/setting/manage/insurances')
	} as any;
}

beforeEach(() => {
	mockRequirePermission.mockReset();
	mockLogAudit.mockReset();
	mockDeleteInsurance.mockReset();
	mockRequirePermission.mockResolvedValue(undefined);
});

describe('/setting/manage/insurances deleteInsurance action', () => {
	it('translates PostgreSQL 23503 FK violation into a readable 409 conflict without logging delete', async () => {
		mockDeleteInsurance.mockResolvedValue({
			error: {
				code: '23503',
				message:
					'update or delete on table "insurances" violates foreign key constraint "authorizations_insurance_id_fkey"',
				details: '',
				hint: ''
			}
		});

		const result = (await actions.deleteInsurance(makeEvent({ id: '12' }))) as any;

		expect(result.status).toBe(409);
		expect(result.data.code).toBe('in_use');
		expect(result.data.error).toMatch(/referenced by existing records/i);
		expect(result.data.error).not.toContain('authorizations_insurance_id_fkey');
		expect(mockLogAudit).not.toHaveBeenCalled();
	});

	it('sanitizes unexpected delete errors into 500 without exposing raw database text', async () => {
		mockDeleteInsurance.mockResolvedValue({
			error: {
				code: 'XX000',
				message: 'internal postgres failure on table insurances',
				details: '',
				hint: ''
			}
		});

		const result = (await actions.deleteInsurance(makeEvent({ id: '12' }))) as any;

		expect(result.status).toBe(500);
		expect(result.data.error).toBe('Failed to delete insurance. Please try again.');
		expect(mockLogAudit).not.toHaveBeenCalled();
	});

	it('rejects non-positive or non-integer IDs with 400 before calling deleteInsurance', async () => {
		const resZero = (await actions.deleteInsurance(makeEvent({ id: '0' }))) as any;
		expect(resZero.status).toBe(400);

		const resNeg = (await actions.deleteInsurance(makeEvent({ id: '-3' }))) as any;
		expect(resNeg.status).toBe(400);

		const resFloat = (await actions.deleteInsurance(makeEvent({ id: '1.5' }))) as any;
		expect(resFloat.status).toBe(400);

		expect(mockDeleteInsurance).not.toHaveBeenCalled();
	});

	it('deletes unreferenced insurance and writes audit log on success', async () => {
		mockDeleteInsurance.mockResolvedValue({ error: null });

		const result = await actions.deleteInsurance(makeEvent({ id: '12' }));

		expect(result).toEqual({ success: true });
		expect(mockDeleteInsurance).toHaveBeenCalledWith(expect.anything(), 12);
		expect(mockLogAudit).toHaveBeenCalledWith(
			expect.objectContaining({ actorRef: 'user-1' }),
			'delete',
			'insurance',
			'12'
		);
	});
});
