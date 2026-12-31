import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	createKnowledgeTurnState,
	executeToolCall,
	getVisibleToolDefinitions,
	KB_EXACT_READ_SERIALIZED_CAP,
	KB_SEARCH_COMBINED_CONTENT_CAP,
	KB_SEARCH_SECTION_CONTENT_CAP,
	KB_SEARCH_SERIALIZED_CAP,
	KB_WRITE_RECEIPT_SERIALIZED_CAP,
	toolInteractionType,
	toolRegistry,
	type ToolContext,
	type ToolExecutionData
} from './tools';
import { TurnKnowledgeIdentifierTracker } from './knowledgeIdentifiers';
import { logAppEvent } from '../appEvents';
import type { KnowledgeDbClient } from '$lib/server/db/knowledge';

vi.mock('../appEvents', () => ({ logAppEvent: vi.fn() }));
vi.mock('../audit', () => ({ logAudit: vi.fn() }));

const mockLogAppEvent = vi.mocked(logAppEvent);

// ---------------------------------------------------------------------------
// Mock Supabase: a minimal thenable query chain per table + rpc handler.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

interface RecordedCall {
	table: string;
	method: string;
	args: unknown[];
}

const TEST_USER_ID = '11111111-2222-4333-8444-555555555555';
const PATIENT_PERMISSIONS = ['ai.chat', 'patient.read'];
const DENIAL_PERMISSIONS = ['ai.chat', 'ai.query_denials', 'denial.read'];
const KB_READ_PERMISSIONS = ['ai.chat', 'knowledge.read'];
const KB_WRITE_PERMISSIONS = ['ai.chat', 'knowledge.read', 'knowledge.write'];

function createMockSupabase(options: {
	roleIds?: number[];
	grantedPermissions?: string[];
	tables?: Record<string, Row[]>;
	rpcHandlers?: Record<string, (args: Record<string, unknown>) => Promise<unknown> | unknown>;
}) {
	const calls: RecordedCall[] = [];
	const roleIds = options.roleIds ?? [1];
	const granted = options.grantedPermissions ?? [];
	const tables = options.tables ?? {};
	const rpcHandlers = options.rpcHandlers ?? {};

	function rowsFor(table: string): Row[] {
		if (table === 'user_role_assignments') {
			return roleIds.map((role_id) => ({ role_id, user_id: TEST_USER_ID, revoked_at: null }));
		}
		if (table === 'role_permissions') {
			return granted.map((permission_key) => ({
				permission_key,
				role_id: roleIds[0] ?? 1
			}));
		}
		if (table === 'permission_catalog') {
			if (tables[table]) return tables[table];
			return granted.map((key) => ({ key, is_active: true, deprecated_at: null }));
		}
		return tables[table] ?? [];
	}

	function makeChain(table: string) {
		let filtered = rowsFor(table);
		let limitValue: number | null = null;

		const record = (method: string, args: unknown[]) => calls.push({ table, method, args });
		const applyLimit = () => (limitValue === null ? filtered : filtered.slice(0, limitValue));

		const chain: Record<string, unknown> = {};
		chain.select = (...args: unknown[]) => {
			record('select', args);
			return chain;
		};
		chain.order = (...args: unknown[]) => {
			record('order', args);
			return chain;
		};
		chain.eq = (col: string, val: unknown) => {
			record('eq', [col, val]);
			filtered = filtered.filter((r) => r[col] === val);
			return chain;
		};
		chain.gte = (col: string, val: unknown) => {
			record('gte', [col, val]);
			filtered = filtered.filter((r) => (r[col] as string) >= (val as string));
			return chain;
		};
		chain.lte = (col: string, val: unknown) => {
			record('lte', [col, val]);
			filtered = filtered.filter((r) => (r[col] as string) <= (val as string));
			return chain;
		};
		chain.in = (col: string, vals: unknown[]) => {
			record('in', [col, vals]);
			filtered = filtered.filter((r) => vals.includes(r[col]));
			return chain;
		};
		chain.is = (col: string, val: unknown) => {
			record('is', [col, val]);
			filtered = filtered.filter((r) => r[col] === val);
			return chain;
		};
		chain.or = (clause: string) => {
			record('or', [clause]);
			return chain;
		};
		chain.limit = (n: number) => {
			record('limit', [n]);
			limitValue = n;
			return chain;
		};
		chain.single = () => {
			record('single', []);
			return Promise.resolve({ data: applyLimit()[0] ?? null, error: null });
		};
		chain.maybeSingle = () => {
			record('maybeSingle', []);
			return Promise.resolve({ data: applyLimit()[0] ?? null, error: null });
		};
		chain.then = (onFulfilled: unknown, onRejected: unknown) =>
			Promise.resolve({ data: applyLimit(), error: null }).then(
				onFulfilled as never,
				onRejected as never
			);
		return chain;
	}

	const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
		calls.push({ table: `rpc:${fn}`, method: 'rpc', args: [args] });
		const handler = rpcHandlers[fn];
		if (!handler) return { data: null, error: null, status: 200 };
		return handler(args);
	});

	return {
		from: (table: string) => makeChain(table),
		rpc,
		calls
	};
}

type MockSupabase = ReturnType<typeof createMockSupabase>;

function makeCtx(sb: MockSupabase, overrides: Partial<ToolContext> = {}): ToolContext {
	return {
		supabase: sb as unknown as ToolContext['supabase'],
		userId: TEST_USER_ID,
		eventContext: {
			actorRef: TEST_USER_ID,
			requestId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
			ipAddress: null
		},
		...overrides
	};
}

function callsToTable(sb: MockSupabase, table: string): RecordedCall[] {
	return sb.calls.filter((c) => c.table === table);
}

function lastAudit() {
	return mockLogAppEvent.mock.calls.at(-1)?.[1];
}

async function visibleToolNames(
	sb: MockSupabase,
	permissions: Record<string, boolean>
): Promise<string[]> {
	const defs = await getVisibleToolDefinitions(makeCtx(sb), permissions);
	return defs.map((tool) => (tool.type === 'function' ? tool.function.name : tool.type));
}

beforeEach(() => {
	mockLogAppEvent.mockClear();
});

afterEach(() => {
	delete toolRegistry['__test_big'];
	delete toolRegistry['__test_slow'];
	delete toolRegistry['__test_broken'];
	vi.useRealTimers();
	vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe('getVisibleToolDefinitions', () => {
	it('exposes nothing without permissions and removes legacy search_wiki', async () => {
		const sb = createMockSupabase({});
		expect(toolRegistry).not.toHaveProperty('search_wiki');
		expect(toolInteractionType.search_knowledge).toBe('knowledge_search_tool');
		expect(toolInteractionType.write_knowledge).toBe('knowledge_write_tool');
		expect(await visibleToolNames(sb, {})).toEqual([]);
		expect(await visibleToolNames(sb, { 'ai.chat': true })).toEqual([]);
		expect(await visibleToolNames(sb, { 'ai.chat': true, 'wiki.read': true })).toEqual([]);
		expect(await visibleToolNames(sb, { 'ai.chat': true, 'break_glass.admin': true })).toEqual([]);
	});

	it('exposes search_patients only with the full composite', async () => {
		const sb = createMockSupabase({});
		expect(await visibleToolNames(sb, { 'ai.chat': true, 'patient.read': true })).toEqual([
			'search_patients'
		]);
	});

	it('exposes search_denials only with ai.chat + ai.query_denials + denial.read', async () => {
		const sb = createMockSupabase({});
		expect(await visibleToolNames(sb, { 'ai.chat': true, 'denial.read': true })).toEqual([]);

		expect(
			await visibleToolNames(sb, {
				'ai.chat': true,
				'ai.query_denials': true,
				'denial.read': true,
				'patient.read': true
			})
		).toEqual(['search_patients', 'search_denials']);
	});

	it('exposes search_knowledge and write_knowledge only with explicit composite grants', async () => {
		const sb = createMockSupabase({});
		expect(await visibleToolNames(sb, { 'ai.chat': true, 'knowledge.read': true })).toEqual([
			'search_knowledge'
		]);
		expect(await visibleToolNames(sb, { 'ai.chat': true, 'knowledge.write': true })).toEqual([]);
		expect(
			await visibleToolNames(sb, {
				'ai.chat': true,
				'knowledge.read': true,
				'knowledge.write': true
			})
		).toEqual(['search_knowledge', 'write_knowledge']);
	});
});

describe('executeToolCall: unknown and unauthorized calls perform no data query', () => {
	it('rejects unknown tool names (including retired search_wiki) without touching the database', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		const result = await executeToolCall(makeCtx(sb), 'drop_table', '{}');

		expect(result).toContain('Unknown tool');
		expect(sb.calls).toHaveLength(0);
		expect(lastAudit()).toEqual(
			expect.objectContaining({
				eventName: 'ai.tool_call',
				outcome: 'denied',
				metadata: expect.objectContaining({ tool: 'drop_table', reason: 'unknown_tool' })
			})
		);

		const retired = await executeToolCall(makeCtx(sb), 'search_wiki', '{"query":"appeals"}');
		expect(retired).toContain('Unknown tool');
	});

	it('denies a tool when a required permission is missing', async () => {
		const sb = createMockSupabase({ grantedPermissions: ['ai.chat'] });
		const result = await executeToolCall(makeCtx(sb), 'search_patients', '{"patient_id": 1}');

		expect(result).toContain('Not authorized');
		expect(callsToTable(sb, 'patients')).toHaveLength(0);
		expect(lastAudit()).toEqual(
			expect.objectContaining({
				outcome: 'denied',
				permissionKey: 'patient.read',
				metadata: expect.objectContaining({ reason: 'missing_permission' })
			})
		);
	});

	it('denies when the user has no role assignments', async () => {
		const sb = createMockSupabase({ roleIds: [], grantedPermissions: PATIENT_PERMISSIONS });
		const result = await executeToolCall(makeCtx(sb), 'search_denials', '{"denial_id": 5}');

		expect(result).toContain('Not authorized');
		expect(callsToTable(sb, 'denials')).toHaveLength(0);
	});

	it('denies search_denials without ai.query_denials even when denial.read is held', async () => {
		const sb = createMockSupabase({ grantedPermissions: ['ai.chat', 'denial.read'] });
		const result = await executeToolCall(makeCtx(sb), 'search_denials', '{"denial_id": 5}');

		expect(result).toContain('Not authorized');
		expect(callsToTable(sb, 'denials')).toHaveLength(0);
		expect(lastAudit()).toEqual(
			expect.objectContaining({ outcome: 'denied', permissionKey: 'ai.query_denials' })
		);
	});

	it('denies search_knowledge and write_knowledge when only break_glass.admin is granted', async () => {
		const sb = createMockSupabase({ grantedPermissions: ['ai.chat', 'break_glass.admin'] });
		const searchRes = await executeToolCall(
			makeCtx(sb),
			'search_knowledge',
			'{"query": "appeals"}'
		);
		expect(searchRes).toContain('Not authorized');

		const writeRes = JSON.parse(
			await executeToolCall(
				makeCtx(sb),
				'write_knowledge',
				JSON.stringify({
					operation: 'create',
					title: 'Guide',
					body_markdown: 'Body text',
					tags: []
				})
			)
		);
		expect(writeRes).toMatchObject({ status: 'error', error: 'forbidden' });
		expect(sb.rpc).not.toHaveBeenCalled();
	});
});

describe('executeToolCall: argument validation performs no data query', () => {
	it('rejects malformed JSON', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		const result = await executeToolCall(makeCtx(sb), 'search_patients', '{not json');

		expect(result).toContain('not valid JSON');
		expect(callsToTable(sb, 'patients')).toHaveLength(0);
		expect(lastAudit()).toEqual(
			expect.objectContaining({
				outcome: 'failed',
				metadata: expect.objectContaining({ reason: 'validation_error' })
			})
		);
	});

	it('rejects unknown properties (strict schema)', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		const result = await executeToolCall(
			makeCtx(sb),
			'search_patients',
			'{"patient_id": 1, "sql": "drop table patients"}'
		);

		expect(result).toContain('Invalid tool arguments');
		expect(callsToTable(sb, 'patients')).toHaveLength(0);
	});

	it('rejects search_patients without any lookup key', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		const result = await executeToolCall(makeCtx(sb), 'search_patients', '{}');

		expect(result).toContain('Provide at least one of patient_id, name, or date_of_birth');
		expect(callsToTable(sb, 'patients')).toHaveLength(0);
	});

	it('rejects non-positive and unsafe IDs', async () => {
		const sb = createMockSupabase({ grantedPermissions: DENIAL_PERMISSIONS });

		expect(await executeToolCall(makeCtx(sb), 'search_denials', '{"denial_id": -3}')).toContain(
			'Invalid tool arguments'
		);
		expect(await executeToolCall(makeCtx(sb), 'search_denials', '{"denial_id": 1.5}')).toContain(
			'Invalid tool arguments'
		);
		expect(callsToTable(sb, 'denials')).toHaveLength(0);
	});

	it('rejects oversized limits', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		const result = await executeToolCall(
			makeCtx(sb),
			'search_patients',
			'{"patient_id": 1, "limit": 99}'
		);

		expect(result).toContain('Invalid tool arguments');
	});

	it('rejects invalid calendar dates', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		const result = await executeToolCall(
			makeCtx(sb),
			'search_patients',
			'{"date_of_birth": "2026-13-40"}'
		);

		expect(result).toContain('Invalid tool arguments');
	});

	it('rejects an unfiltered denial dump', async () => {
		const sb = createMockSupabase({ grantedPermissions: DENIAL_PERMISSIONS });
		const result = await executeToolCall(makeCtx(sb), 'search_denials', '{}');

		expect(result).toContain('Provide denial_id or at least one filter');
		expect(callsToTable(sb, 'denials')).toHaveLength(0);
	});

	it('rejects reversed date ranges', async () => {
		const sb = createMockSupabase({ grantedPermissions: DENIAL_PERMISSIONS });
		const result = await executeToolCall(
			makeCtx(sb),
			'search_denials',
			'{"follow_up_from": "2026-02-01", "follow_up_to": "2026-01-01"}'
		);

		expect(result).toContain('follow_up_from must be on or before follow_up_to');
		expect(callsToTable(sb, 'denials')).toHaveLength(0);
	});
});

describe('search_patients', () => {
	const patientRow = {
		id: 7,
		first_name: 'Jane',
		last_name: 'Smith',
		date_of_birth: '1980-04-12',
		is_active: true,
		note: 'must never be returned'
	};

	it('returns only disambiguation fields with explicit select and deterministic sort', async () => {
		const sb = createMockSupabase({
			grantedPermissions: PATIENT_PERMISSIONS,
			tables: { patients: [patientRow] }
		});
		const result = JSON.parse(
			await executeToolCall(makeCtx(sb), 'search_patients', '{"name": "Smith"}')
		);

		expect(result.count).toBe(1);
		expect(result.patients[0]).toEqual({
			patient_id: 7,
			name: 'Jane Smith',
			date_of_birth: '1980-04-12',
			is_active: true
		});
		expect(result.retrieved_at).toEqual(expect.any(String));

		const patientCalls = callsToTable(sb, 'patients');
		expect(patientCalls.find((c) => c.method === 'select')?.args[0]).toBe(
			'id, first_name, last_name, date_of_birth, is_active'
		);
		expect(
			patientCalls.some((c) => c.method === 'eq' && c.args[0] === 'is_active' && c.args[1] === true)
		).toBe(true);
		expect(
			patientCalls.some(
				(c) => c.method === 'or' && c.args[0] === 'first_name.ilike.%Smith%,last_name.ilike.%Smith%'
			)
		).toBe(true);
		expect(lastAudit()).toEqual(
			expect.objectContaining({ outcome: 'success', count: 1, subjectPatientId: 7 })
		);
	});

	it('sanitizes PostgREST/LIKE-special characters out of name tokens', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		await executeToolCall(makeCtx(sb), 'search_patients', '{"name": "Smi,th (John) %_"}');

		const orClauses = callsToTable(sb, 'patients')
			.filter((c) => c.method === 'or')
			.map((c) => c.args[0]);
		expect(orClauses).toEqual([
			'first_name.ilike.%Smi%,last_name.ilike.%Smi%',
			'first_name.ilike.%th%,last_name.ilike.%th%',
			'first_name.ilike.%John%,last_name.ilike.%John%'
		]);
	});

	it('includes inactive patients only when requested', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		await executeToolCall(
			makeCtx(sb),
			'search_patients',
			'{"patient_id": 7, "include_inactive": true}'
		);

		const patientCalls = callsToTable(sb, 'patients');
		expect(patientCalls.some((c) => c.method === 'eq' && c.args[0] === 'is_active')).toBe(false);
		expect(
			patientCalls.some((c) => c.method === 'eq' && c.args[0] === 'id' && c.args[1] === 7)
		).toBe(true);
	});

	it('returns a neutral empty result when nothing matches', async () => {
		const sb = createMockSupabase({ grantedPermissions: PATIENT_PERMISSIONS });
		const result = JSON.parse(
			await executeToolCall(makeCtx(sb), 'search_patients', '{"patient_id": 999}')
		);

		expect(result.patients).toEqual([]);
		expect(result.count).toBe(0);
	});
});

describe('search_denials: exact detail lookup', () => {
	const denialRow = {
		id: 42,
		patient_id: 7,
		service_start_date: '2026-01-10',
		service_end_date: '2026-01-10',
		billed_amount: 1200,
		paid_amount: 0,
		is_closed: false,
		follow_up_date: '2026-09-01',
		created_at: '2026-01-15T00:00:00Z'
	};

	function detailMock(noteCount: number) {
		return createMockSupabase({
			grantedPermissions: DENIAL_PERMISSIONS,
			tables: {
				denials: [denialRow],
				notes: Array.from({ length: noteCount }, (_, i) => ({
					id: i + 1,
					denial_id: 42,
					note: i === 0 ? 'x'.repeat(600) : `note ${i + 1}`,
					created_at: `2026-02-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`,
					created_by: 'someone-secret'
				})),
				denials_insurances: [{ denial_id: 42, insurances: { name: 'Aetna' } }],
				denials_labels: [{ denial_id: 42, labels: { label_name: 'Timely Filing' } }],
				patients: [{ id: 7, first_name: 'Jane', last_name: 'Smith', date_of_birth: '1980-04-12' }]
			}
		});
	}

	it('returns bounded detail: payer, amounts, status, labels, truncated notes', async () => {
		const sb = detailMock(25);
		const result = JSON.parse(
			await executeToolCall(makeCtx(sb), 'search_denials', '{"denial_id": 42}')
		);

		expect(result.available).toBe(true);
		expect(result.denial.id).toBe(42);
		expect(result.denial.is_closed).toBe(false);
		expect(result.patient).toEqual({
			patient_id: 7,
			name: 'Jane Smith',
			date_of_birth: '1980-04-12'
		});
		expect(result.insurances).toEqual(['Aetna']);
		expect(result.labels).toEqual(['Timely Filing']);

		expect(result.notes).toHaveLength(20);
		expect(result.notes_omitted).toBe(true);
		expect(result.notes[0].note).toHaveLength(501);
		expect(result.notes[0]).not.toHaveProperty('created_by');
		expect(result.retrieved_at).toEqual(expect.any(String));

		const denialCalls = callsToTable(sb, 'denials');
		expect(denialCalls.find((c) => c.method === 'select')?.args[0]).not.toContain('*');
		expect(lastAudit()).toEqual(
			expect.objectContaining({
				outcome: 'success',
				count: 1,
				subjectDenialId: 42,
				subjectPatientId: 7
			})
		);
	});

	it('returns the same neutral response for missing or inaccessible denials', async () => {
		const sb = createMockSupabase({ grantedPermissions: DENIAL_PERMISSIONS });
		const result = JSON.parse(
			await executeToolCall(makeCtx(sb), 'search_denials', '{"denial_id": 404}')
		);

		expect(result.available).toBe(false);
		expect(result.message).toContain('No accessible denial');
		expect(callsToTable(sb, 'notes')).toHaveLength(0);
	});
});

describe('search_denials: filtered list', () => {
	function listRows(count: number) {
		return Array.from({ length: count }, (_, i) => ({
			id: i + 1,
			patient_id: 7,
			service_start_date: '2026-01-10',
			service_end_date: null,
			billed_amount: 100 + i,
			paid_amount: 0,
			is_closed: false,
			follow_up_date: '2026-09-01',
			created_at: '2026-01-15T00:00:00Z',
			patients: { first_name: 'Jane', last_name: 'Smith' }
		}));
	}

	it('caps rows at the limit and reports has_more', async () => {
		const sb = createMockSupabase({
			grantedPermissions: DENIAL_PERMISSIONS,
			tables: { denials: listRows(11) }
		});
		const result = JSON.parse(
			await executeToolCall(makeCtx(sb), 'search_denials', '{"patient_id": 7}')
		);

		expect(result.count).toBe(10);
		expect(result.has_more).toBe(true);
		expect(result.denials[0]).not.toHaveProperty('note');
		expect(result.denials[0].patient).toBe('Jane Smith');
		expect(callsToTable(sb, 'denials').find((c) => c.method === 'limit')?.args[0]).toBe(11);
	});

	it('reports has_more=false when results fit the limit', async () => {
		const sb = createMockSupabase({
			grantedPermissions: DENIAL_PERMISSIONS,
			tables: { denials: listRows(3) }
		});
		const result = JSON.parse(
			await executeToolCall(makeCtx(sb), 'search_denials', '{"patient_id": 7}')
		);

		expect(result.count).toBe(3);
		expect(result.has_more).toBe(false);
	});

	it('applies every filter through the query builder', async () => {
		const sb = createMockSupabase({ grantedPermissions: DENIAL_PERMISSIONS });
		await executeToolCall(
			makeCtx(sb),
			'search_denials',
			JSON.stringify({
				patient_id: 7,
				is_closed: false,
				follow_up_from: '2026-01-01',
				follow_up_to: '2026-01-31',
				service_from: '2025-12-01',
				service_to: '2025-12-31'
			})
		);

		const calls = callsToTable(sb, 'denials');
		const has = (method: string, col: string, val: unknown) =>
			calls.some((c) => c.method === method && c.args[0] === col && c.args[1] === val);

		expect(has('eq', 'patient_id', 7)).toBe(true);
		expect(has('eq', 'is_closed', false)).toBe(true);
		expect(has('gte', 'follow_up_date', '2026-01-01')).toBe(true);
		expect(has('lte', 'follow_up_date', '2026-01-31')).toBe(true);
		expect(has('gte', 'service_start_date', '2025-12-01')).toBe(true);
		expect(has('lte', 'service_start_date', '2025-12-31')).toBe(true);
	});
});

describe('search_knowledge', () => {
	const PAGE_UUID = '11111111-1111-4111-8111-111111111111';
	const SEC_UUID = '22222222-2222-4222-8222-222222222222';

	it('enforces mutually exclusive {query, limit?} and {page_slug} validation', async () => {
		const sb = createMockSupabase({ grantedPermissions: KB_READ_PERMISSIONS });

		expect(await executeToolCall(makeCtx(sb), 'search_knowledge', '{}')).toContain(
			'Provide either query or page_slug'
		);
		expect(
			await executeToolCall(
				makeCtx(sb),
				'search_knowledge',
				'{"query": "appeals", "page_slug": "aetna-appeals"}'
			)
		).toContain('not both');
		expect(
			await executeToolCall(
				makeCtx(sb),
				'search_knowledge',
				'{"page_slug": "aetna-appeals", "limit": 2}'
			)
		).toContain('limit can only be used with query');
		expect(await executeToolCall(makeCtx(sb), 'search_knowledge', '{"query": "a"}')).toContain(
			'Invalid tool arguments'
		);
		expect(
			await executeToolCall(makeCtx(sb), 'search_knowledge', '{"query": "ok", "limit": 6}')
		).toContain('Invalid tool arguments');
		expect(sb.rpc).not.toHaveBeenCalled();
	});

	it('returns DB paths and stable citations, audits citationIds, and caps search budgets as valid JSON', async () => {
		const longSections = Array.from({ length: 5 }, (_, i) => ({
			page_id: PAGE_UUID,
			section_id: `22222222-2222-4222-8222-22222222222${i}`,
			ordinal: i,
			title: `Aetna Appeals ${i}`,
			slug: `aetna-appeals-${i}`,
			heading: `Filing Deadlines ${i}`,
			content_markdown: 'a'.repeat(5_500),
			tags: ['aetna', 'appeals'],
			updated_at: '2026-12-30T10:00:00.000000Z',
			exact_title_match: false,
			exact_heading_match: false,
			code_phrase_match: false,
			matched_term_count: 1,
			exact_term_count: 1,
			rank_score: 0.9 - i * 0.1
		}));

		const sb = createMockSupabase({
			grantedPermissions: KB_READ_PERMISSIONS,
			rpcHandlers: {
				search_knowledge_sections: () => ({ data: longSections, error: null, status: 200 })
			}
		});

		const raw = await executeToolCall(
			makeCtx(sb),
			'search_knowledge',
			'{"query": "aetna filing", "limit": 5}'
		);

		expect(raw.length).toBeLessThanOrEqual(KB_SEARCH_SERIALIZED_CAP);
		const parsed = JSON.parse(raw);
		expect(parsed.mode).toBe('search');
		expect(parsed.truncated).toBe(true);
		expect(parsed.sections.length).toBeGreaterThan(0);
		expect(parsed.sections[0].citation_id).toBe(`kb:${PAGE_UUID}:22222222-2222-4222-8222-222222222220`);
		expect(parsed.sections[0].path).toBe(
			'/knowledge/aetna-appeals-0#kb-22222222-2222-4222-8222-222222222220'
		);

		let combined = 0;
		for (const section of parsed.sections) {
			expect(section.content.length).toBeLessThanOrEqual(KB_SEARCH_SECTION_CONTENT_CAP);
			combined += section.content.length;
		}
		expect(combined).toBeLessThanOrEqual(KB_SEARCH_COMBINED_CONTENT_CAP);

		const audit = lastAudit();
		expect(audit).toEqual(
			expect.objectContaining({
				outcome: 'success',
				metadata: expect.objectContaining({
					tool: 'search_knowledge',
					reason: 'result_truncated',
					citationIds: expect.arrayContaining([
						`kb:${PAGE_UUID}:22222222-2222-4222-8222-222222222220`
					])
				})
			})
		);
	});

	it('returns exact page body and records turn exact read, or page_too_large JSON when over 32,000 chars', async () => {
		const turnState = createKnowledgeTurnState();
		const sb = createMockSupabase({
			grantedPermissions: KB_READ_PERMISSIONS,
			rpcHandlers: {
				get_knowledge_page_by_slug: ({ p_slug }) => {
					if (p_slug === 'huge-page') {
						return {
							data: {
								id: PAGE_UUID,
								title: 'Huge Policy',
								title_key: 'huge policy',
								slug: 'huge-page',
								body_markdown: 'b'.repeat(KB_EXACT_READ_SERIALIZED_CAP + 500),
								tags: ['policy'],
								created_at: '2026-12-30T10:00:00.000000Z',
								updated_at: '2026-12-30T10:00:00.000000Z',
								created_by: 'u1',
								updated_by: 'u1',
								deleted_at: null,
								deleted_by: null,
								is_historical_slug: false,
								sections: []
							},
							error: null,
							status: 200
						};
					}
					if (p_slug === 'aetna-appeals') {
						return {
							data: {
								id: PAGE_UUID,
								title: 'Aetna Appeals',
								title_key: 'aetna appeals',
								slug: 'aetna-appeals',
								body_markdown: '# Aetna Appeals\n\nSubmit within 180 days.',
								tags: ['aetna'],
								created_at: '2026-12-30T10:00:00.000000Z',
								updated_at: '2026-12-30T10:00:00.123456Z',
								created_by: 'u1',
								updated_by: 'u1',
								deleted_at: null,
								deleted_by: null,
								is_historical_slug: false,
								sections: [
									{
										id: SEC_UUID,
										ordinal: 0,
										heading: 'Aetna Appeals',
										heading_search_text: 'aetna appeals',
										content_markdown: '# Aetna Appeals\n\nSubmit within 180 days.'
									}
								]
							},
							error: null,
							status: 200
						};
					}
					return { data: null, error: null, status: 200 };
				}
			}
		});

		const okRaw = await executeToolCall(
			makeCtx(sb, { turnState }),
			'search_knowledge',
			'{"page_slug": "aetna-appeals"}'
		);
		const ok = JSON.parse(okRaw);
		expect(ok.available).toBe(true);
		expect(ok.page.updated_at).toBe('2026-12-30T10:00:00.123456Z');
		expect(ok.page.path).toBe('/knowledge/aetna-appeals');
		expect(turnState.exactReads.get('aetna-appeals')?.updatedAt).toBe(
			'2026-12-30T10:00:00.123456Z'
		);

		const hugeRaw = await executeToolCall(
			makeCtx(sb, { turnState }),
			'search_knowledge',
			'{"page_slug": "huge-page"}'
		);
		const huge = JSON.parse(hugeRaw);
		expect(huge).toMatchObject({
			mode: 'exact_read',
			available: false,
			error: 'page_too_large',
			path: '/knowledge/huge-page',
			editor_path: '/knowledge/huge-page/edit'
		});
		expect(turnState.exactReads.has('huge-page')).toBe(false);

		const missing = JSON.parse(
			await executeToolCall(
				makeCtx(sb, { turnState }),
				'search_knowledge',
				'{"page_slug": "missing-page"}'
			)
		);
		expect(missing).toMatchObject({ mode: 'exact_read', available: false });
	});
});

describe('write_knowledge', () => {
	const PAGE_UUID = '11111111-1111-4111-8111-111111111111';
	const REV_UUID = '33333333-3333-4333-8333-333333333333';

	function makeServiceMock(rpcImpl: (fn: string, args: Record<string, unknown>) => unknown) {
		return {
			rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => rpcImpl(fn, args))
		} as unknown as KnowledgeDbClient & { rpc: ReturnType<typeof vi.fn> };
	}

	it('marks turnState.writeAttempted before validation/reauth and rejects strict schema violations', async () => {
		const turnState = createKnowledgeTurnState();
		const sb = createMockSupabase({ grantedPermissions: KB_WRITE_PERMISSIONS });
		const serviceClient = makeServiceMock(() => ({ data: null, error: null, status: 200 }));

		// Reject unknown fields like actorId / source / operationId.
		const res = JSON.parse(
			await executeToolCall(
				makeCtx(sb, { turnState, serviceClient }),
				'write_knowledge',
				JSON.stringify({
					operation: 'create',
					title: 'Guide',
					body_markdown: 'Body',
					tags: [],
					source: 'ui'
				})
			)
		);
		expect(turnState.writeAttempted).toBe(true);
		expect(res).toMatchObject({ status: 'error', error: 'validation_error' });
		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('blocks replace pre-dispatch unless exact read of slug and updated_at token occurred in this turn', async () => {
		const turnState = createKnowledgeTurnState();
		const sb = createMockSupabase({ grantedPermissions: KB_WRITE_PERMISSIONS });
		const serviceClient = makeServiceMock(() => ({ data: null, error: null, status: 200 }));

		const blocked = JSON.parse(
			await executeToolCall(
				makeCtx(sb, { turnState, serviceClient }),
				'write_knowledge',
				JSON.stringify({
					operation: 'replace',
					slug: 'aetna-appeals',
					title: 'Aetna Appeals',
					body_markdown: '# Updated\n\nBody.',
					tags: ['aetna'],
					expected_updated_at: '2026-12-30T10:00:00.123456Z'
				})
			)
		);
		expect(blocked).toMatchObject({ status: 'error', error: 'exact_read_required' });
		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('blocks write_knowledge pre-dispatch when draft matches live search_patients identifiers before truncation', async () => {
		const turnState = createKnowledgeTurnState(new TurnKnowledgeIdentifierTracker());
		const sb = createMockSupabase({
			grantedPermissions: [...PATIENT_PERMISSIONS, ...KB_WRITE_PERMISSIONS],
			tables: {
				patients: [
					{
						id: 778899,
						first_name: 'Marcus',
						last_name: 'Sterling',
						date_of_birth: '1982-09-14',
						is_active: true
					}
				]
			}
		});
		const serviceClient = makeServiceMock(() => ({ data: null, error: null, status: 200 }));
		const ctx = makeCtx(sb, { turnState, serviceClient });

		await executeToolCall(ctx, 'search_patients', '{"name": "Sterling"}');

		const writeRes = JSON.parse(
			await executeToolCall(
				ctx,
				'write_knowledge',
				JSON.stringify({
					operation: 'create',
					title: 'Appeal Checklist',
					body_markdown: 'Follow steps used for Marcus Sterling.',
					tags: ['appeals']
				})
			)
		);

		expect(writeRes).toMatchObject({
			status: 'error',
			error: 'turn_identifier_match',
			fields: [{ field: 'body_markdown', code: 'turn_patient_name' }]
		});
		expect(JSON.stringify(writeRes)).not.toContain('Marcus');
		expect(JSON.stringify(writeRes)).not.toContain('Sterling');
		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('creates a page, returns a bounded safe receipt, and keeps only the six ai.tool_call metadata keys', async () => {
		const turnState = createKnowledgeTurnState();
		const sb = createMockSupabase({ grantedPermissions: KB_WRITE_PERMISSIONS });
		const serviceClient = makeServiceMock((fn, args) => {
			expect(fn).toBe('create_knowledge_page');
			expect(args.p_source).toBe('ai');
			expect(args.p_operation_id).toBe('44444444-4444-4444-8444-444444444444');
			return {
				data: {
					replayed: false,
					operation: 'create',
					page_id: PAGE_UUID,
					revision_id: REV_UUID,
					revision_no: 1,
					title: 'Aetna Appeals',
					slug: 'aetna-appeals',
					path: '/knowledge/aetna-appeals',
					tags: ['aetna'],
					created_at: '2026-12-30T10:00:00.000000Z',
					updated_at: '2026-12-30T10:00:00.000000Z'
				},
				error: null,
				status: 200
			};
		});

		const raw = await executeToolCall(
			makeCtx(sb, {
				turnState,
				serviceClient,
				operationId: '44444444-4444-4444-8444-444444444444'
			}),
			'write_knowledge',
			JSON.stringify({
				operation: 'create',
				title: 'Aetna Appeals',
				body_markdown: '# Aetna Appeals\n\nSubmit within 180 days.',
				tags: ['aetna']
			})
		);

		expect(raw.length).toBeLessThanOrEqual(KB_WRITE_RECEIPT_SERIALIZED_CAP);
		const receipt = JSON.parse(raw);
		expect(receipt).toEqual({
			status: 'committed',
			operation: 'create',
			replayed: false,
			page_id: PAGE_UUID,
			revision_id: REV_UUID,
			revision_no: 1,
			title: 'Aetna Appeals',
			slug: 'aetna-appeals',
			path: '/knowledge/aetna-appeals',
			updated_at: '2026-12-30T10:00:00.000000Z'
		});

		const audit = lastAudit();
		expect(audit?.outcome).toBe('success');
		expect(Object.keys((audit?.metadata as Record<string, unknown>) ?? {}).sort()).toEqual([
			'citationIds',
			'denialIds',
			'patientIds',
			'reason',
			'resultChars',
			'tool'
		]);
	});

	it('prevents dispatch when abortSignal is already aborted', async () => {
		const abortController = new AbortController();
		abortController.abort();
		const turnState = createKnowledgeTurnState();
		const sb = createMockSupabase({ grantedPermissions: KB_WRITE_PERMISSIONS });
		const serviceClient = makeServiceMock(() => ({ data: null, error: null, status: 200 }));

		const res = JSON.parse(
			await executeToolCall(
				makeCtx(sb, { turnState, serviceClient, abortSignal: abortController.signal }),
				'write_knowledge',
				JSON.stringify({
					operation: 'create',
					title: 'Aetna Appeals',
					body_markdown: '# Aetna Appeals\n\nSubmit within 180 days.',
					tags: []
				})
			)
		);
		expect(res).toMatchObject({ status: 'cancelled', error: 'cancelled' });
		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('distinguishes confirmed DB timeout from ambiguous transport timeout and blocks further writes after ambiguous failure', async () => {
		const turnState = createKnowledgeTurnState();
		const sb = createMockSupabase({ grantedPermissions: KB_WRITE_PERMISSIONS });

		// 1. Confirmed DB cancellation (57014): no transaction committed, does NOT block subsequent writes.
		const dbCancelService = makeServiceMock(() => ({
			data: null,
			error: { code: '57014', message: 'statement timeout' },
			status: 500
		}));
		const cancelRes = JSON.parse(
			await executeToolCall(
				makeCtx(sb, { turnState, serviceClient: dbCancelService }),
				'write_knowledge',
				JSON.stringify({
					operation: 'create',
					title: 'Step 1',
					body_markdown: 'Body 1',
					tags: []
				})
			)
		);
		expect(cancelRes).toMatchObject({ status: 'error', error: 'database_timeout' });
		expect(turnState.ambiguousWriteOccurred).toBe(false);

		// 2. Ambiguous transport error: sets ambiguousWriteOccurred and stops further writes in the turn.
		const transportErrService = makeServiceMock(() => {
			const err = new Error('fetch failed');
			err.name = 'FetchError';
			throw err;
		});
		const unknownRes = JSON.parse(
			await executeToolCall(
				makeCtx(sb, { turnState, serviceClient: transportErrService }),
				'write_knowledge',
				JSON.stringify({
					operation: 'create',
					title: 'Step 2',
					body_markdown: 'Body 2',
					tags: []
				})
			)
		);
		expect(unknownRes).toMatchObject({ status: 'unknown', error: 'write_status_unknown' });
		expect(turnState.ambiguousWriteOccurred).toBe(true);

		// 3. Subsequent write in the same turn is blocked pre-dispatch.
		const okService = makeServiceMock(() => ({ data: null, error: null, status: 200 }));
		const blockedRes = JSON.parse(
			await executeToolCall(
				makeCtx(sb, { turnState, serviceClient: okService }),
				'write_knowledge',
				JSON.stringify({
					operation: 'create',
					title: 'Step 3',
					body_markdown: 'Body 3',
					tags: []
				})
			)
		);
		expect(blockedRes).toMatchObject({ status: 'blocked', error: 'write_status_unknown' });
		expect(okService.rpc).not.toHaveBeenCalled();
	});

	it('checks abortSignal in runKnowledgeMutation immediately before RPC when aborted during pre-RPC service lookup', async () => {
		const abortController = new AbortController();
		const turnState = createKnowledgeTurnState();
		turnState.exactReads.set('aetna-appeals', {
			pageId: PAGE_UUID,
			canonicalSlug: 'aetna-appeals',
			requestedSlugs: new Set(['aetna-appeals']),
			updatedAt: '2026-12-30T10:00:00.000000Z'
		});

		const sb = createMockSupabase({
			grantedPermissions: KB_WRITE_PERMISSIONS,
			rpcHandlers: {
				get_knowledge_page_by_slug: () => {
					// Simulate Stop arriving AFTER executeWriteKnowledge's pre-dispatch check
					// while replaceKnowledgePage is loading the existing page before RPC.
					abortController.abort();
					return {
						data: {
							id: PAGE_UUID,
							title: 'Aetna Appeals',
							title_key: 'aetna appeals',
							slug: 'aetna-appeals',
							body_markdown: '# Aetna Appeals\n\nOld text.',
							tags: ['aetna'],
							created_at: '2026-12-30T10:00:00.000000Z',
							updated_at: '2026-12-30T10:00:00.000000Z',
							created_by: 'u1',
							updated_by: 'u1',
							deleted_at: null,
							deleted_by: null,
							is_historical_slug: false,
							sections: []
						},
						error: null,
						status: 200
					};
				}
			}
		});
		const serviceClient = makeServiceMock(() => ({ data: null, error: null, status: 200 }));

		const res = JSON.parse(
			await executeToolCall(
				makeCtx(sb, {
					turnState,
					serviceClient,
					abortSignal: abortController.signal
				}),
				'write_knowledge',
				JSON.stringify({
					operation: 'replace',
					slug: 'aetna-appeals',
					title: 'Aetna Appeals',
					body_markdown: '# Aetna Appeals\n\nNew text.',
					tags: ['aetna'],
					expected_updated_at: '2026-12-30T10:00:00.000000Z'
				})
			)
		);

		expect(res).toMatchObject({ status: 'cancelled', error: 'cancelled' });
		expect(serviceClient.rpc).not.toHaveBeenCalled();
	});

	it('aborts the mutation signal on tool timeout so a slow pre-RPC lookup cannot dispatch after timeout', async () => {
		vi.useFakeTimers();
		try {
			const turnState = createKnowledgeTurnState();
			turnState.exactReads.set('aetna-appeals', {
				pageId: PAGE_UUID,
				canonicalSlug: 'aetna-appeals',
				requestedSlugs: new Set(['aetna-appeals']),
				updatedAt: '2026-12-30T10:00:00.000000Z'
			});

			let resolveLookup!: () => void;
			const lookupPromise = new Promise<void>((resolve) => {
				resolveLookup = resolve;
			});

			const sb = createMockSupabase({
				grantedPermissions: KB_WRITE_PERMISSIONS,
				rpcHandlers: {
					get_knowledge_page_by_slug: async () => {
						await lookupPromise;
						return {
							data: {
								id: PAGE_UUID,
								title: 'Aetna Appeals',
								title_key: 'aetna appeals',
								slug: 'aetna-appeals',
								body_markdown: '# Aetna Appeals\n\nOld text.',
								tags: ['aetna'],
								created_at: '2026-12-30T10:00:00.000000Z',
								updated_at: '2026-12-30T10:00:00.000000Z',
								created_by: 'u1',
								updated_by: 'u1',
								deleted_at: null,
								deleted_by: null,
								is_historical_slug: false,
								sections: []
							},
							error: null,
							status: 200
						};
					}
				}
			});
			const serviceClient = makeServiceMock(() => ({ data: null, error: null, status: 200 }));

			const callPromise = executeToolCall(
				makeCtx(sb, { turnState, serviceClient }),
				'write_knowledge',
				JSON.stringify({
					operation: 'replace',
					slug: 'aetna-appeals',
					title: 'Aetna Appeals',
					body_markdown: '# Aetna Appeals\n\nNew text.',
					tags: ['aetna'],
					expected_updated_at: '2026-12-30T10:00:00.000000Z'
				})
			);

			await vi.advanceTimersByTimeAsync(10_500);
			const res = JSON.parse(await callPromise);
			expect(res).toMatchObject({ status: 'unknown', error: 'write_status_unknown' });

			// Now let the hanging pre-RPC lookup finish: runKnowledgeMutation sees the
			// aborted timeout signal and refuses to invoke the RPC.
			resolveLookup();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
			expect(serviceClient.rpc).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('executeToolCall: limits and failures', () => {
	const passthroughSchema = {
		safeParse: (data: unknown) => ({ success: true as const, data })
	};

	it('truncates oversized results at maxResultChars', async () => {
		toolRegistry['__test_big'] = {
			name: '__test_big',
			description: 'test',
			parameters: {},
			schema: passthroughSchema,
			requiredPermissions: [],
			timeoutMs: 1_000,
			maxResultChars: 50,
			execute: async () => ({ data: { text: 'x'.repeat(500) }, meta: { rowCount: 1 } })
		};

		const sb = createMockSupabase({});
		const result = await executeToolCall(makeCtx(sb), '__test_big', '{}');

		expect(result.endsWith('…[truncated]')).toBe(true);
		expect(lastAudit()).toEqual(
			expect.objectContaining({
				outcome: 'success',
				metadata: expect.objectContaining({ reason: 'result_truncated', resultChars: 62 })
			})
		);
	});

	it('times out long-running tools with a safe error', async () => {
		vi.useFakeTimers();
		toolRegistry['__test_slow'] = {
			name: '__test_slow',
			description: 'test',
			parameters: {},
			schema: passthroughSchema,
			requiredPermissions: [],
			timeoutMs: 50,
			maxResultChars: 1_000,
			execute: () => new Promise<ToolExecutionData>(() => {})
		};

		const sb = createMockSupabase({});
		const promise = executeToolCall(makeCtx(sb), '__test_slow', '{}');
		await vi.advanceTimersByTimeAsync(100);
		const result = await promise;

		expect(result).toContain('took too long');
		expect(lastAudit()).toEqual(
			expect.objectContaining({
				outcome: 'failed',
				metadata: expect.objectContaining({ reason: 'timeout' })
			})
		);
	});

	it('returns a safe generic error when a handler throws', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		toolRegistry['__test_broken'] = {
			name: '__test_broken',
			description: 'test',
			parameters: {},
			schema: passthroughSchema,
			requiredPermissions: [],
			timeoutMs: 1_000,
			maxResultChars: 1_000,
			execute: async () => {
				throw new Error('boom with internal detail');
			}
		};

		const sb = createMockSupabase({});
		const result = await executeToolCall(makeCtx(sb), '__test_broken', '{}');

		expect(result).toBe('{"error":"The tool failed to complete."}');
		expect(result).not.toContain('boom');
		expect(lastAudit()).toEqual(
			expect.objectContaining({
				outcome: 'failed',
				metadata: expect.objectContaining({ reason: 'internal_error' })
			})
		);
	});
});
