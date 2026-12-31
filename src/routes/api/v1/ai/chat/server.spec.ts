import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { ToolContext } from '$lib/server/ai/tools';

const {
	mockLogAudit,
	mockRequirePermission,
	mockLoadEffectivePermissions,
	mockIsAIConfigured,
	mockCallChatStream,
	mockGetVisibleToolDefinitions,
	mockGetSystemPreference
} = vi.hoisted(() => ({
	mockLogAudit: vi.fn(),
	mockRequirePermission: vi.fn(),
	mockLoadEffectivePermissions: vi.fn(),
	mockIsAIConfigured: vi.fn(),
	mockCallChatStream: vi.fn(),
	mockGetVisibleToolDefinitions: vi.fn(),
	mockGetSystemPreference: vi.fn()
}));

vi.mock('$lib/server/audit', () => ({
	logAudit: (...args: unknown[]) => mockLogAudit(...args)
}));
vi.mock('$lib/server/authz', () => ({
	requirePermission: (...args: unknown[]) => mockRequirePermission(...args),
	loadEffectivePermissions: (...args: unknown[]) => mockLoadEffectivePermissions(...args)
}));
vi.mock('$lib/server/ai/client', () => ({
	isAIConfigured: (...args: unknown[]) => mockIsAIConfigured(...args)
}));
vi.mock('$lib/server/ai/chat', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/ai/chat')>('$lib/server/ai/chat');
	return {
		...actual,
		callChatStream: (...args: unknown[]) => mockCallChatStream(...args)
	};
});
vi.mock('$lib/server/ai/tools', async () => {
	const actual = await vi.importActual<typeof import('$lib/server/ai/tools')>(
		'$lib/server/ai/tools'
	);
	return {
		...actual,
		getVisibleToolDefinitions: (...args: unknown[]) => mockGetVisibleToolDefinitions(...args)
	};
});
vi.mock('$lib/server/db/preferences', () => ({
	getSystemPreference: (...args: unknown[]) => mockGetSystemPreference(...args)
}));

import { POST } from './+server';

beforeEach(() => {
	vi.clearAllMocks();
	mockRequirePermission.mockResolvedValue(undefined);
	mockLoadEffectivePermissions.mockResolvedValue({});
	mockIsAIConfigured.mockResolvedValue(true);
	mockGetVisibleToolDefinitions.mockResolvedValue([]);
	mockGetSystemPreference.mockResolvedValue({ data: { value: '' }, error: null });
	mockCallChatStream.mockImplementation(async function* () {
		yield {
			type: 'done',
			content: 'All set.',
			toolCalls: [],
			durationMs: 25,
			model: 'gpt-test'
		};
	});
});

async function postChatRequest(options: {
	messages?: ChatCompletionMessageParam[];
	context?: unknown;
	contextSnapshots?: unknown;
	contextSnapshotsTruncated?: boolean;
	insertResult?: { error: { code?: string; message?: string } | null } | (() => Promise<never>);
	signal?: AbortSignal;
}) {
	const insert = vi.fn(async () => {
		if (typeof options.insertResult === 'function') {
			return options.insertResult();
		}
		return options.insertResult ?? { error: null };
	});
	const request = new Request('http://localhost/api/v1/ai/chat?stream=true', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'text/event-stream'
		},
		signal: options.signal,
		body: JSON.stringify({
			messages: options.messages ?? [{ role: 'user', content: 'Summarize' }],
			context: options.context ?? {},
			...(options.contextSnapshots !== undefined
				? { contextSnapshots: options.contextSnapshots }
				: {}),
			...(options.contextSnapshotsTruncated ? { contextSnapshotsTruncated: true } : {})
		})
	});

	const response = await POST({
		request,
		url: new URL(request.url),
		locals: {
			getUser: vi.fn().mockResolvedValue({ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }),
			supabase: { from: vi.fn(() => ({ insert })) } as any,
			requestId: '11111111-2222-4333-8444-555555555555',
			clientIp: '203.0.113.10'
		}
	} as any);

	return { response, insert };
}

describe('POST /api/v1/ai/chat audit logging', () => {
	it('logs bounded contextKeys, contextBytes, and contextPatientId instead of raw client context values', async () => {
		const contextPayload = {
			patientId: 42,
			pageData: {
				patientName: 'SECRET-PHI-VALUE',
				hugeBlob: 'x'.repeat(70_000)
			}
		};

		const { response } = await postChatRequest({ context: contextPayload });
		expect(response.status).toBe(200);
		await response.text();

		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		const [eventContext, action, resourceType, resourceId, details] = mockLogAudit.mock.calls[0];
		expect(eventContext).toEqual({
			actorRef: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
			requestId: '11111111-2222-4333-8444-555555555555',
			ipAddress: '203.0.113.10'
		});
		expect(action).toBe('ai_chat');
		expect(resourceType).toBe('ai_interaction');
		expect(resourceId).toBeNull();
		expect(details).toMatchObject({
			messageCount: 1,
			toolCalls: [],
			contextKeys: ['patientId', 'pageData'],
			contextBytes: new TextEncoder().encode(JSON.stringify(contextPayload)).length,
			contextPatientId: 42,
			contextMeta: expect.objectContaining({
				sourceMessageCount: 1
			})
		});
		expect(details).not.toHaveProperty('context');
		expect(JSON.stringify(details)).not.toContain('SECRET-PHI-VALUE');
		expect(new TextEncoder().encode(JSON.stringify(details)).length).toBeLessThan(65_536);
	});

	it('bounds audit details to allowlisted keys for a hostile huge object context', async () => {
		const hostileObject: Record<string, unknown> = {
			patientId: 'not-a-number',
			['hostile_phi_key_' + 'k'.repeat(2_000)]: 'SECRET-PHI-VALUE'
		};
		for (let i = 0; i < 4_000; i++) {
			hostileObject[`arbitrary_key_${i}_${'z'.repeat(16)}`] = i;
		}

		const { response } = await postChatRequest({ context: hostileObject });
		expect(response.status).toBe(200);
		await response.text();

		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		const details = mockLogAudit.mock.calls[0][4];
		const serialized = JSON.stringify(details);
		expect(details).toMatchObject({
			messageCount: 1,
			toolCalls: [],
			contextKeys: ['patientId'],
			contextBytes: new TextEncoder().encode(JSON.stringify(hostileObject)).length,
			contextMeta: expect.objectContaining({
				sourceMessageCount: 1
			})
		});
		expect(details).not.toHaveProperty('contextPatientId');
		expect(serialized).not.toContain('arbitrary_key_');
		expect(serialized).not.toContain('hostile_phi_key_');
		expect(serialized).not.toContain('SECRET-PHI-VALUE');
		expect(new TextEncoder().encode(serialized).length).toBeLessThan(65_536);
	});

	it('bounds audit details and counts UTF-8 bytes for a hostile long string context', async () => {
		const hostileString = 'é'.repeat(40_000);

		const { response } = await postChatRequest({ context: hostileString });
		expect(response.status).toBe(200);
		await response.text();

		expect(mockLogAudit).toHaveBeenCalledTimes(1);
		const details = mockLogAudit.mock.calls[0][4];
		const serialized = JSON.stringify(details);
		const expectedBytes = new TextEncoder().encode(JSON.stringify(hostileString)).length;

		expect(expectedBytes).toBeGreaterThan(JSON.stringify(hostileString).length);
		expect(details).toMatchObject({
			messageCount: 1,
			toolCalls: [],
			contextKeys: [],
			contextBytes: expectedBytes,
			contextMeta: expect.objectContaining({
				sourceMessageCount: 1
			})
		});
		expect(details).not.toHaveProperty('contextPatientId');
		expect(serialized).not.toContain('é');
		expect(new TextEncoder().encode(serialized).length).toBeLessThan(65_536);
	});
});

describe('POST /api/v1/ai/chat Knowledge Base write finalization, replay, and turn identifiers', () => {
	it('finalizes write turns with knowledge_write_tool and null summaries even when search ran first', async () => {
		mockCallChatStream.mockImplementation(async function* (
			_sb: unknown,
			_msgs: unknown,
			_tools: unknown,
			_ctx: ToolContext,
			opts?: { onWriteAttempt?: () => void }
		) {
			yield { type: 'tool_call_start', id: 'id-1', name: 'search_knowledge', args: '{"query":"a"}' };
			yield { type: 'tool_call_result', id: 'id-1', name: 'search_knowledge', result: '{}' };
			opts?.onWriteAttempt?.();
			yield {
				type: 'tool_call_start',
				id: 'id-2',
				name: 'write_knowledge',
				args: '{"redacted":true,"operation":"create"}'
			};
			yield {
				type: 'done',
				content: 'Saved page.',
				toolCalls: [
					{ id: 'id-1', name: 'search_knowledge', args: {}, argsText: '{}', result: '{}' },
					{ id: 'id-2', name: 'write_knowledge', args: {}, argsText: '{}', result: '{}' }
				],
				durationMs: 80,
				model: 'local-kb'
			};
		});

		const { response, insert } = await postChatRequest({
			messages: [{ role: 'user', content: 'Please record this operational guide.' }]
		});
		await response.text();

		expect(insert).toHaveBeenCalledTimes(1);
		expect(insert).toHaveBeenCalledWith(
			expect.objectContaining({
				interaction_type: 'knowledge_write_tool',
				tool_name: 'write_knowledge',
				prompt_summary: null,
				response_summary: null,
				model_used: 'local-kb'
			})
		);
	});

	it('disables summarized-context replay after a write attempt starts and finalizes once on stream error', async () => {
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		let calls = 0;

		mockCallChatStream.mockImplementation(async function* (
			_sb: unknown,
			_msgs: unknown,
			_tools: unknown,
			_ctx: ToolContext,
			opts?: { onWriteAttempt?: () => void }
		) {
			calls++;
			opts?.onWriteAttempt?.();
			yield {
				type: 'tool_call_start',
				id: 'id-w',
				name: 'write_knowledge',
				args: '{"redacted":true,"operation":"create"}'
			};
			throw new Error('maximum context length exceeded');
		});

		const { response, insert } = await postChatRequest({
			messages: [{ role: 'user', content: 'Create guide' }],
			insertResult: { error: { code: '23514', message: 'check failed' } }
		});
		const sse = await response.text();

		// Must NOT retry with summarized context once write started.
		expect(calls).toBe(1);
		// Must still attempt exactly ONE metadata-only interaction insert with null summaries.
		expect(insert).toHaveBeenCalledTimes(1);
		expect(insert).toHaveBeenCalledWith(
			expect.objectContaining({
				interaction_type: 'knowledge_write_tool',
				tool_name: 'write_knowledge',
				prompt_summary: null,
				response_summary: null
			})
		);
		expect(sse).toContain('event: error');
		// Returned insert error was checked and reported with safe structured diagnostics.
		expect(errSpy).toHaveBeenCalledWith(
			'[ai/chat] Failed to log ai_interactions:',
			expect.objectContaining({
				code: '23514',
				interactionType: 'knowledge_write_tool',
				outcome: 'error'
			})
		);
		errSpy.mockRestore();
	});

	it('collects identifiers from contextSnapshots (never sent to model) and from submitted messages before summarization', async () => {
		let capturedModelMessages: ChatCompletionMessageParam[] = [];
		let capturedToolContext: ToolContext | undefined;

		// Create 35 messages so prepareLongThreadMessages summarizes and drops early turn 1 lookup.
		const longHistory: ChatCompletionMessageParam[] = [
			{ role: 'user', content: 'Check patient Clara Vance' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_pat_1',
						type: 'function',
						function: { name: 'search_patients', arguments: '{"name":"Clara"}' }
					}
				]
			},
			{
				role: 'tool',
				tool_call_id: 'call_pat_1',
				content: JSON.stringify({
					patients: [
						{
							patient_id: 551122,
							name: 'Clara Vance',
							date_of_birth: '1983-02-14',
							is_active: true
						}
					],
					count: 1
				})
			},
			...Array.from({ length: 32 }, (_, i) => ({
				role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
				content: `Turn filler message ${i}`
			})),
			{ role: 'user', content: 'Create a Knowledge Base page for appeals' }
		];

		mockCallChatStream.mockImplementation(async function* (
			_sb: unknown,
			msgs: ChatCompletionMessageParam[],
			_tools: unknown,
			ctx: ToolContext
		) {
			capturedModelMessages = msgs;
			capturedToolContext = ctx;
			yield { type: 'done', content: 'ok', toolCalls: [], durationMs: 10, model: 'test' };
		});

		const { response } = await postChatRequest({
			messages: longHistory,
			context: { route: '/knowledge' },
			contextSnapshots: [
				{
					patientId: 662233,
					pageData: {
						patient: {
							id: 662233,
							first_name: 'Hector',
							last_name: 'Ruiz',
							date_of_birth: '1977-08-21'
						}
					}
				}
			]
		});
		await response.text();

		// contextSnapshots must NEVER reach the model prompt or messages.
		expect(JSON.stringify(capturedModelMessages)).not.toContain('Hector');
		expect(JSON.stringify(capturedModelMessages)).not.toContain('662233');
		// Summarization dropped the original turn-1 tool message from model messages.
		expect(
			capturedModelMessages.some((m) => m.role === 'tool' && m.tool_call_id === 'call_pat_1')
		).toBe(false);

		// Yet BOTH turn-1 tool lookup (Clara Vance) AND prior contextSnapshot (Hector Ruiz, no tool call)
		// are present in the turn identifier tracker!
		const tracker = capturedToolContext?.turnState?.identifierTracker;
		expect(tracker).toBeDefined();
		expect(
			tracker!.checkDraft({
				title: 'Appeals',
				body_markdown: 'Note for Clara Vance.',
				tags: []
			})
		).toMatchObject({ ok: false, code: 'turn_identifier_match' });
		expect(
			tracker!.checkDraft({
				title: 'Appeals',
				body_markdown: 'Note for Hector Ruiz.',
				tags: []
			})
		).toMatchObject({ ok: false, code: 'turn_identifier_match' });
	});

	it('marks identifier inspection incomplete when contextSnapshotsTruncated is true and emits knowledgeWriteEnabled in context_meta', async () => {
		let capturedToolContext: ToolContext | undefined;
		mockGetVisibleToolDefinitions.mockResolvedValue([
			{ type: 'function', function: { name: 'search_knowledge', parameters: {} } },
			{ type: 'function', function: { name: 'write_knowledge', parameters: {} } }
		]);
		mockCallChatStream.mockImplementation(async function* (
			_sb: unknown,
			_msgs: ChatCompletionMessageParam[],
			_tools: unknown,
			ctx: ToolContext
		) {
			capturedToolContext = ctx;
			yield { type: 'done', content: 'ok', toolCalls: [], durationMs: 10, model: 'test' };
		});

		const { response } = await postChatRequest({
			messages: [{ role: 'user', content: 'Create a page' }],
			context: { route: '/knowledge' },
			contextSnapshots: [{ patientId: 42 }],
			contextSnapshotsTruncated: true
		});
		const sse = await response.text();

		expect(sse).toContain('"knowledgeWriteEnabled":true');
		const tracker = capturedToolContext?.turnState?.identifierTracker;
		expect(tracker?.incompleteInspection).toBe(true);
		expect(
			tracker?.checkDraft({
				title: 'Clean Guide',
				body_markdown: 'Operational text only.',
				tags: []
			})
		).toMatchObject({ ok: false, code: 'phi_inspection_incomplete' });
	});

	it('shares a single usedToolCallIds Set across summary-retry attempts', async () => {
		const capturedSets: Array<Set<string> | undefined> = [];
		let attempt = 0;

		mockCallChatStream.mockImplementation(async function* (
			_sb: unknown,
			_msgs: unknown,
			_tools: unknown,
			_ctx: ToolContext,
			opts?: { usedToolCallIds?: Set<string> }
		) {
			attempt++;
			capturedSets.push(opts?.usedToolCallIds);
			if (attempt === 1) {
				opts?.usedToolCallIds?.add('emitted-in-attempt-1');
				throw new Error('maximum context length exceeded');
			}
			yield { type: 'done', content: 'Recovered.', toolCalls: [], durationMs: 15, model: 'test' };
		});

		const { response } = await postChatRequest({
			messages: [{ role: 'user', content: 'Summarize thread' }]
		});
		await response.text();

		expect(attempt).toBe(2);
		expect(capturedSets[0]).toBeInstanceOf(Set);
		expect(capturedSets[1]).toBe(capturedSets[0]);
		expect(capturedSets[1]?.has('emitted-in-attempt-1')).toBe(true);
	});
});
