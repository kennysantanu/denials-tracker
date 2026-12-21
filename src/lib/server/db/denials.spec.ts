import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getHealthCounters } from '$lib/server/auditHealth';
import {
	getDenialsByPatient,
	findExactDenialByServiceDates,
	createDenial,
	updateDenial,
	deleteDenial,
	closeDenialAsPaid,
	reopenClosedDenial
} from './denials';

const mockDenial = {
	id: 1,
	patient_id: 10,
	denial_reason: 'Test reason',
	created_at: '2024-01-01T00:00:00Z'
};

function createMockSupabase(overrides: Record<string, Record<string, unknown>> = {}) {
	const defaultChain: Record<string, ReturnType<typeof vi.fn>> = {
		select: vi.fn().mockReturnThis(),
		insert: vi.fn().mockReturnThis(),
		update: vi.fn().mockReturnThis(),
		delete: vi.fn().mockReturnThis(),
		eq: vi.fn().mockReturnThis(),
		is: vi.fn().mockReturnThis(),
		limit: vi.fn().mockReturnThis(),
		order: vi.fn().mockReturnThis(),
		maybeSingle: vi.fn().mockResolvedValue({ data: { id: 1 }, error: null }),
		single: vi.fn().mockResolvedValue({ data: mockDenial, error: null })
	};

	// Build per-table chains so different .from() calls can have different overrides
	const tableChains: Record<string, Record<string, ReturnType<typeof vi.fn>>> = {};

	function getChain(table: string) {
		if (!tableChains[table]) {
			// Clone default chain for each table, apply overrides
			const chain: Record<string, ReturnType<typeof vi.fn>> = {};
			for (const key of Object.keys(defaultChain)) {
				chain[key] = vi.fn().mockReturnThis();
			}
			chain.single = vi.fn().mockResolvedValue({ data: mockDenial, error: null });
			chain.maybeSingle = vi.fn().mockResolvedValue({ data: { id: 1 }, error: null });
			chain.order = vi.fn().mockResolvedValue({ data: [mockDenial], error: null });
			if (overrides[table]) {
				Object.assign(chain, overrides[table]);
			}
			tableChains[table] = chain;
		}
		return tableChains[table];
	}

	const supabase = {
		from: vi.fn((table: string) => getChain(table)),
		_chain: (table: string) => getChain(table)
	};

	return supabase;
}

describe('getDenialsByPatient', () => {
	it('queries denials table filtered by patient_id', async () => {
		const sb = createMockSupabase();
		await getDenialsByPatient(sb as any, 10);

		expect(sb.from).toHaveBeenCalledWith('denials');
		const chain = sb._chain('denials');
		expect(chain.select).toHaveBeenCalledWith('*');
		expect(chain.eq).toHaveBeenCalledWith('patient_id', 10);
		expect(chain.order).toHaveBeenCalledWith('service_start_date', { ascending: false });
	});

	it('propagates Supabase error', async () => {
		const mockError = { message: 'db error', code: '42P01', details: '', hint: '' };
		const sb = createMockSupabase({
			denials: {
				order: vi.fn().mockResolvedValue({ data: null, error: mockError })
			}
		});

		const result = await getDenialsByPatient(sb as any, 10);
		expect(result.error).toEqual(mockError);
	});
});

describe('findExactDenialByServiceDates', () => {
	it('matches a denial with no service end date', async () => {
		const sb = createMockSupabase();
		await findExactDenialByServiceDates(sb as any, 10, '2026-06-01', null);

		const chain = sb._chain('denials');
		expect(chain.eq).toHaveBeenCalledWith('patient_id', 10);
		expect(chain.eq).toHaveBeenCalledWith('service_start_date', '2026-06-01');
		expect(chain.is).toHaveBeenCalledWith('service_end_date', null);
		expect(chain.limit).toHaveBeenCalledWith(1);
	});

	it('matches a denial with the same service end date', async () => {
		const sb = createMockSupabase();
		await findExactDenialByServiceDates(sb as any, 10, '2026-06-01', '2026-06-05');

		const chain = sb._chain('denials');
		expect(chain.eq).toHaveBeenCalledWith('service_end_date', '2026-06-05');
		expect(chain.is).not.toHaveBeenCalled();
	});
});

describe('createDenial', () => {
	it('inserts denial and handles insurance and label junction tables', async () => {
		const sb = createMockSupabase({
			denials_insurances: {
				insert: vi.fn().mockResolvedValue({ data: null, error: null })
			},
			denials_labels: {
				insert: vi.fn().mockResolvedValue({ data: null, error: null })
			}
		});

		const data = { patient_id: 10, denial_reason: 'Test' } as any;
		const result = await createDenial(sb as any, data, [1, 2], [3]);

		expect(sb.from).toHaveBeenCalledWith('denials');
		expect(sb.from).toHaveBeenCalledWith('denials_insurances');
		expect(sb.from).toHaveBeenCalledWith('denials_labels');
		expect(result.data).toEqual(mockDenial);
		expect(result.error).toBeNull();
	});

	it('inserts denial without junction tables', async () => {
		const sb = createMockSupabase();

		const data = { patient_id: 10, denial_reason: 'Test' } as any;
		const result = await createDenial(sb as any, data);

		expect(sb.from).toHaveBeenCalledWith('denials');
		expect(sb.from).not.toHaveBeenCalledWith('denials_insurances');
		expect(sb.from).not.toHaveBeenCalledWith('denials_labels');
		expect(result.data).toEqual(mockDenial);
	});

	it('propagates error from denial insert', async () => {
		const mockError = { message: 'insert error', code: '23505', details: '', hint: '' };
		const sb = createMockSupabase({
			denials: {
				single: vi.fn().mockResolvedValue({ data: null, error: mockError })
			}
		});

		const result = await createDenial(sb as any, {} as any, [1]);
		expect(result.error).toEqual(mockError);
		expect(result.data).toBeNull();
	});

	it('propagates error from insurance junction insert', async () => {
		const mockError = { message: 'junction error', code: '23503', details: '', hint: '' };
		const sb = createMockSupabase({
			denials_insurances: {
				insert: vi.fn().mockResolvedValue({ data: null, error: mockError })
			}
		});

		const result = await createDenial(sb as any, {} as any, [1]);
		expect(result.error).toEqual(mockError);
	});
});

describe('updateDenial', () => {
	it('updates denial, manages insurance junction, and replaces labels via RPC', async () => {
		const sb = createMockSupabase({
			denials_insurances: {
				delete: vi.fn().mockReturnValue({
					eq: vi.fn().mockResolvedValue({ data: null, error: null })
				}),
				insert: vi.fn().mockResolvedValue({ data: null, error: null })
			}
		});
		const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
		(sb as any).rpc = rpc;

		const data = { denial_reason: 'Updated' } as any;
		const result = await updateDenial(sb as any, 1, data, [5], [6]);

		expect(sb.from).toHaveBeenCalledWith('denials');
		expect(sb.from).toHaveBeenCalledWith('denials_insurances');
		expect(sb.from).not.toHaveBeenCalledWith('denials_labels');
		expect(rpc).toHaveBeenCalledWith('replace_denial_labels', {
			p_denial_id: 1,
			p_label_ids: [6]
		});
		expect(result.data).toEqual(mockDenial);
		expect(result.error).toBeNull();
	});

	it('propagates error from denial update', async () => {
		const mockError = { message: 'update error', code: '42P01', details: '', hint: '' };
		const sb = createMockSupabase({
			denials: {
				single: vi.fn().mockResolvedValue({ data: null, error: mockError })
			}
		});

		const result = await updateDenial(sb as any, 1, {} as any);
		expect(result.error).toEqual(mockError);
		expect(result.data).toBeNull();
	});

	it('propagates error from replace_denial_labels RPC', async () => {
		const mockError = { message: 'label replace failed', code: 'P0001', details: '', hint: '' };
		const sb = createMockSupabase();
		const rpc = vi.fn().mockResolvedValue({ data: null, error: mockError });
		(sb as any).rpc = rpc;

		const result = await updateDenial(sb as any, 1, {} as any, undefined, [9]);
		expect(rpc).toHaveBeenCalledWith('replace_denial_labels', {
			p_denial_id: 1,
			p_label_ids: [9]
		});
		expect(result.data).toEqual(mockDenial);
		expect(result.error).toEqual(mockError);
	});
});

describe('deleteDenial', () => {
	it('deletes junction rows then denial by id', async () => {
		const sb = createMockSupabase({
			denials_insurances: {
				delete: vi.fn().mockReturnValue({
					eq: vi.fn().mockResolvedValue({ data: null, error: null })
				})
			},
			denials_labels: {
				delete: vi.fn().mockReturnValue({
					eq: vi.fn().mockResolvedValue({ data: null, error: null })
				})
			},
			denials: {
				delete: vi.fn().mockReturnValue({
					eq: vi.fn().mockResolvedValue({ data: null, error: null })
				})
			}
		});

		const result = await deleteDenial(sb as any, 1);

		expect(sb.from).toHaveBeenCalledWith('denials_insurances');
		expect(sb.from).toHaveBeenCalledWith('denials_labels');
		expect(sb.from).toHaveBeenCalledWith('denials');
		expect(result.error).toBeNull();
	});

	it('propagates error from insurance junction delete', async () => {
		const mockError = { message: 'delete error', code: '42P01', details: '', hint: '' };
		const sb = createMockSupabase({
			denials_insurances: {
				delete: vi.fn().mockReturnValue({
					eq: vi.fn().mockResolvedValue({ data: null, error: mockError })
				})
			}
		});

		const result = await deleteDenial(sb as any, 1);
		expect(result.error).toEqual(mockError);
	});
});

describe('closeDenialAsPaid', () => {
	it('sends explicit empty strings for null ipAddress/userAgent so Postgres does not fall back to Node headers', async () => {
		const rpc = vi.fn().mockResolvedValue({
			data: {
				ok: true,
				denial_id: 42,
				note_id: 99,
				paid_label_id: 5,
				paid_amount: 125.5,
				request_id: '99999999-8888-4777-8666-555555555555'
			},
			error: null
		});

		const result = await closeDenialAsPaid({ rpc } as any, {
			patientId: 17,
			denialId: 42,
			paidAmount: 125.5,
			note: null,
			ipAddress: '198.51.100.25',
			userAgent: null
		});

		expect(result.error).toBeNull();
		expect(rpc).toHaveBeenCalledWith('close_denial_as_paid', {
			p_patient_id: 17,
			p_denial_id: 42,
			p_paid_amount: 125.5,
			p_note: undefined,
			p_ip_address: '198.51.100.25',
			p_user_agent: ''
		});

		rpc.mockClear();
		await closeDenialAsPaid({ rpc } as any, {
			patientId: 17,
			denialId: 42,
			paidAmount: 125.5,
			ipAddress: null,
			userAgent: null
		});
		expect(rpc).toHaveBeenCalledWith('close_denial_as_paid', {
			p_patient_id: 17,
			p_denial_id: 42,
			p_paid_amount: 125.5,
			p_note: undefined,
			p_ip_address: '',
			p_user_agent: ''
		});

		rpc.mockClear();
		await closeDenialAsPaid({ rpc } as any, {
			patientId: 17,
			denialId: 42,
			paidAmount: 125.5
		});
		expect(rpc).toHaveBeenCalledWith('close_denial_as_paid', {
			p_patient_id: 17,
			p_denial_id: 42,
			p_paid_amount: 125.5,
			p_note: undefined,
			p_ip_address: undefined,
			p_user_agent: undefined
		});
	});

	it('increments auditWriteFailures for tagged audit errors and leaves ordinary errors uncounted', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const taggedError = {
			code: '42501',
			message: 'audit insert denied',
			details: '',
			hint: 'audit_write_failed'
		};
		const ordinaryError = {
			code: '42501',
			message: 'Missing permission: denial.close',
			details: '',
			hint: ''
		};

		let before = getHealthCounters();
		const taggedRes = await closeDenialAsPaid(
			{ rpc: vi.fn().mockResolvedValue({ data: null, error: taggedError }) } as any,
			{ patientId: 17, denialId: 42, paidAmount: 50 }
		);
		expect(taggedRes).toEqual({ data: null, error: taggedError });
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(1);

		before = getHealthCounters();
		const ordinaryRes = await closeDenialAsPaid(
			{ rpc: vi.fn().mockResolvedValue({ data: null, error: ordinaryError }) } as any,
			{ patientId: 17, denialId: 42, paidAmount: 50 }
		);
		expect(ordinaryRes).toEqual({ data: null, error: ordinaryError });
		expect(getHealthCounters().auditWriteFailures - before.auditWriteFailures).toBe(0);
		vi.restoreAllMocks();
	});
});

describe('reopenClosedDenial', () => {
	function updateChain(result: { data: unknown; error: unknown }) {
		const chain = {
			update: vi.fn(),
			eq: vi.fn(),
			select: vi.fn().mockResolvedValue(result)
		};
		chain.update.mockReturnValue(chain);
		chain.eq.mockReturnValue(chain);
		return chain;
	}

	it('updates only a closed denial for that patient and sends is_closed false', async () => {
		const row = { id: 7, paid_amount: 12.5 };
		const chain = updateChain({ data: [row], error: null });
		const rpc = vi.fn();
		const from = vi.fn().mockReturnValue(chain);

		const result = await reopenClosedDenial({ from, rpc } as any, { patientId: 10, denialId: 7 });

		expect(result).toEqual({ data: row, error: null });
		expect(from).toHaveBeenCalledTimes(1);
		expect(from).toHaveBeenCalledWith('denials');
		expect(chain.update).toHaveBeenCalledTimes(1);
		expect(chain.update).toHaveBeenCalledWith({ is_closed: false });
		expect(chain.eq).toHaveBeenCalledWith('id', 7);
		expect(chain.eq).toHaveBeenCalledWith('patient_id', 10);
		expect(chain.eq).toHaveBeenCalledWith('is_closed', true);
		expect(chain.select).toHaveBeenCalledWith('id, paid_amount');
		expect(rpc).not.toHaveBeenCalled();
	});

	it('returns null data when no closed denial matches', async () => {
		const chain = updateChain({ data: [], error: null });
		const result = await reopenClosedDenial({ from: vi.fn().mockReturnValue(chain) } as any, {
			patientId: 10,
			denialId: 7
		});

		expect(result).toEqual({ data: null, error: null });
		expect(chain.update).toHaveBeenCalledWith({ is_closed: false });
	});

	it('returns the database error and no row when the update fails', async () => {
		const mockError = { message: 'update error', code: '42501', details: '', hint: '' };
		const chain = updateChain({ data: null, error: mockError });
		const result = await reopenClosedDenial({ from: vi.fn().mockReturnValue(chain) } as any, {
			patientId: 10,
			denialId: 7
		});

		expect(result).toEqual({ data: null, error: mockError });
	});
});
