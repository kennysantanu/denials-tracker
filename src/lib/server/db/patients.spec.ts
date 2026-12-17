import { describe, it, expect, vi } from 'vitest';
import {
	getPatients,
	getPatientsPaginated,
	getPatientById,
	createPatient,
	updatePatient,
	deletePatient,
	normalizeOfficeAllyPid,
	searchPatientOptions,
	hasMeaningfulPatientLookup
} from './patients';

const mockPatient = {
	id: 1,
	first_name: 'John',
	last_name: 'Doe',
	is_active: true,
	created_at: '2024-01-01T00:00:00Z'
};

function createMockSupabase(overrides: Record<string, unknown> = {}) {
	const mockChain: Record<string, ReturnType<typeof vi.fn>> = {
		select: vi.fn().mockReturnThis(),
		insert: vi.fn().mockReturnThis(),
		update: vi.fn().mockReturnThis(),
		delete: vi.fn().mockReturnThis(),
		eq: vi.fn().mockReturnThis(),
		order: vi.fn().mockReturnThis(),
		single: vi.fn().mockResolvedValue({ data: mockPatient, error: null }),
		...overrides
	};

	// order chains to itself until a second .order() returns the final result
	let orderCallCount = 0;
	mockChain.order = vi.fn().mockImplementation(() => {
		orderCallCount++;
		// getPatients calls .order() twice — second one resolves
		if (orderCallCount >= 2) {
			return Promise.resolve({ data: [mockPatient], error: null });
		}
		return mockChain;
	});

	return {
		from: vi.fn().mockReturnValue(mockChain),
		_chain: mockChain,
		_resetOrderCount: () => {
			orderCallCount = 0;
		}
	};
}

describe('getPatients', () => {
	it('filters by is_active=true by default', async () => {
		const sb = createMockSupabase();
		await getPatients(sb as any);

		expect(sb.from).toHaveBeenCalledWith('patients');
		expect(sb._chain.select).toHaveBeenCalledWith('*');
		expect(sb._chain.eq).toHaveBeenCalledWith('is_active', true);
	});

	it('includes inactive when flag is true', async () => {
		const sb = createMockSupabase();
		await getPatients(sb as any, true);

		expect(sb.from).toHaveBeenCalledWith('patients');
		expect(sb._chain.select).toHaveBeenCalledWith('*');
		expect(sb._chain.eq).not.toHaveBeenCalledWith('is_active', true);
	});
});

describe('getPatientById', () => {
	it('selects patient by id', async () => {
		const sb = createMockSupabase();
		const result = await getPatientById(sb as any, 1);

		expect(sb.from).toHaveBeenCalledWith('patients');
		expect(sb._chain.select).toHaveBeenCalledWith('*');
		expect(sb._chain.eq).toHaveBeenCalledWith('id', 1);
		expect(sb._chain.single).toHaveBeenCalled();
	});
});

describe('createPatient', () => {
	it('inserts patient data', async () => {
		const sb = createMockSupabase();
		const data = { first_name: 'Jane', last_name: 'Smith' } as any;
		const result = await createPatient(sb as any, data);

		expect(sb.from).toHaveBeenCalledWith('patients');
		expect(sb._chain.insert).toHaveBeenCalledWith(data);
		expect(sb._chain.select).toHaveBeenCalled();
		expect(sb._chain.single).toHaveBeenCalled();
	});
});

describe('updatePatient', () => {
	it('updates patient by id', async () => {
		const sb = createMockSupabase();
		const data = { first_name: 'Updated' } as any;
		const result = await updatePatient(sb as any, 1, data);

		expect(sb.from).toHaveBeenCalledWith('patients');
		expect(sb._chain.update).toHaveBeenCalledWith(data);
		expect(sb._chain.eq).toHaveBeenCalledWith('id', 1);
		expect(sb._chain.single).toHaveBeenCalled();
	});
});

describe('normalizeOfficeAllyPid', () => {
	it('trims populated values', () => {
		expect(normalizeOfficeAllyPid('OA-12345')).toBe('OA-12345');
		expect(normalizeOfficeAllyPid('  OA-12345  ')).toBe('OA-12345');
	});

	it('returns null for blank values', () => {
		expect(normalizeOfficeAllyPid('')).toBeNull();
		expect(normalizeOfficeAllyPid('   \t\n  ')).toBeNull();
	});

	it('returns null when omitted', () => {
		expect(normalizeOfficeAllyPid(null)).toBeNull();
		expect(normalizeOfficeAllyPid(undefined)).toBeNull();
	});
});

describe('getPatientsPaginated', () => {
	it('selects an explicit column list that excludes oa_pid', async () => {
		const mockChain: Record<string, ReturnType<typeof vi.fn>> = {
			select: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			or: vi.fn().mockReturnThis(),
			order: vi.fn().mockReturnThis(),
			range: vi.fn().mockResolvedValue({ data: [mockPatient], error: null, count: 1 })
		};
		const sb = { from: vi.fn().mockReturnValue(mockChain) };

		const result = await getPatientsPaginated(sb as any, { page: 1, pageSize: 25 });

		expect(sb.from).toHaveBeenCalledWith('patients');
		expect(mockChain.select).toHaveBeenCalledTimes(1);
		const [selectedColumns, options] = mockChain.select.mock.calls[0];
		expect(options).toEqual({ count: 'exact' });
		expect(selectedColumns).not.toBe('*');
		expect(selectedColumns).not.toContain('oa_pid');
		expect(selectedColumns.split(',').map((column: string) => column.trim())).toEqual([
			'id',
			'first_name',
			'last_name',
			'date_of_birth',
			'note',
			'is_active',
			'created_at',
			'updated_at'
		]);
		expect(result).toEqual({
			data: { patients: [mockPatient], total: 1 },
			error: null
		});
	});
});

describe('deletePatient', () => {
	it('deletes patient by id', async () => {
		const sb = createMockSupabase();
		await deletePatient(sb as any, 1);

		expect(sb.from).toHaveBeenCalledWith('patients');
		expect(sb._chain.delete).toHaveBeenCalled();
		expect(sb._chain.eq).toHaveBeenCalledWith('id', 1);
	});
});

describe('searchPatientOptions', () => {
	it('requires meaningful input before querying the database', async () => {
		const sb = { from: vi.fn() };
		expect(hasMeaningfulPatientLookup({ firstName: 'A' })).toBe(false);
		expect(hasMeaningfulPatientLookup({ lastName: 'Li' })).toBe(true);
		expect(hasMeaningfulPatientLookup({ dateOfBirth: '1980-05-01' })).toBe(true);

		const res = await searchPatientOptions(sb as any, { firstName: 'J' });
		expect(res).toEqual({ data: { patients: [], truncated: false }, error: null });
		expect(sb.from).not.toHaveBeenCalled();
	});

	it('queries active patients only, excludes oa_pid, escapes ILIKE wildcards, and caps results', async () => {
		const rows = [
			{ id: 1, first_name: 'Jane', last_name: 'Doe_1', date_of_birth: '1980-01-01' },
			{ id: 2, first_name: 'John', last_name: 'Doe_2', date_of_birth: '1982-02-02' },
			{ id: 3, first_name: 'Alex', last_name: 'Doe_3', date_of_birth: '1984-03-03' }
		];
		const mockChain: Record<string, ReturnType<typeof vi.fn>> = {
			select: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			ilike: vi.fn().mockReturnThis(),
			order: vi.fn().mockReturnThis(),
			limit: vi.fn().mockResolvedValue({ data: rows, error: null })
		};
		const sb = { from: vi.fn().mockReturnValue(mockChain) };

		const res = await searchPatientOptions(
			sb as any,
			{ lastName: 'Doe_%', dateOfBirth: '1980-01-01' },
			{ limit: 2 }
		);

		expect(sb.from).toHaveBeenCalledWith('patients');
		expect(mockChain.select).toHaveBeenCalledWith('id, first_name, last_name, date_of_birth');
		expect(mockChain.eq).toHaveBeenCalledWith('is_active', true);
		expect(mockChain.ilike).toHaveBeenCalledWith('last_name', '%Doe\\_\\%%');
		expect(mockChain.eq).toHaveBeenCalledWith('date_of_birth', '1980-01-01');
		expect(mockChain.limit).toHaveBeenCalledWith(3);
		expect(res).toEqual({
			data: {
				patients: rows.slice(0, 2),
				truncated: true
			},
			error: null
		});
	});
});
