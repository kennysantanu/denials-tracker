import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

const { mockGetOpenAIClient, mockExecuteToolCall } = vi.hoisted(() => ({
	mockGetOpenAIClient: vi.fn(),
	mockExecuteToolCall: vi.fn()
}));

vi.mock('./client', () => ({
	getOpenAIClient: (...args: unknown[]) => mockGetOpenAIClient(...args)
}));
vi.mock('./tools', async () => {
	const actual = await vi.importActual<typeof import('./tools')>('./tools');
	return {
		...actual,
		executeToolCall: (...args: unknown[]) => mockExecuteToolCall(...args)
	};
});

import { callChatStream, normalizeToolCallId, type StreamEvent } from './chat';
import { createKnowledgeTurnState, type ToolContext } from './tools';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeToolContext(overrides: Partial<ToolContext> = {}): ToolContext {
	return {
		supabase: {} as ToolContext['supabase'],
		userId: '11111111-2222-4333-8444-555555555555',
		eventContext: {
			actorRef: '11111111-2222-4333-8444-555555555555',
			requestId: 'req-1',
			ipAddress: null
		},
		turnState: createKnowledgeTurnState(),
		...overrides
	};
}

function streamChunks(chunks: unknown[]) {
	return {
		async *[Symbol.asyncIterator]() {
			for (const chunk of chunks) {
				yield chunk;
			}
		}
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe('callChatStream tool-call ID normalization, redaction, and cancellation', () => {
	it('assigns server UUIDs to empty, whitespace-only, and reused provider IDs across turns', async () => {
		const capturedRequests: Array<{ messages: ChatCompletionMessageParam[] }> = [];
		let round = 0;

		mockGetOpenAIClient.mockResolvedValue({
			model: 'local-test',
			client: {
				chat: {
					completions: {
						create: vi.fn(async (body: { messages: ChatCompletionMessageParam[] }) => {
							capturedRequests.push({ messages: JSON.parse(JSON.stringify(body.messages)) });
							round++;
							if (round === 1) {
								return streamChunks([
									{
										choices: [
											{
												delta: {
													tool_calls: [
														{
															index: 0,
															id: '   ',
															function: { name: 'search_knowledge', arguments: '{"page_slug":"' }
														},
														{
															index: 0,
															function: { arguments: 'aetna-appeals"}' }
														},
														{
															index: 1,
															id: 'call_0',
															function: {
																name: 'write_knowledge',
																arguments: JSON.stringify({
																	operation: 'create',
																	title: 'Aetna Appeals',
																	body_markdown: 'SECRET_DRAFT_BODY',
																	tags: ['aetna']
																})
															}
														}
													]
												}
											}
										]
									}
								]);
							}
							return streamChunks([{ choices: [{ delta: { content: 'Done.' } }] }]);
						})
					}
				}
			}
		});

		mockExecuteToolCall.mockImplementation(async (_ctx: unknown, name: string) => {
			if (name === 'search_knowledge') {
				return JSON.stringify({
					mode: 'exact_read',
					available: true,
					page: {
						id: 'p1',
						title: 'Aetna Appeals',
						slug: 'aetna-appeals',
						body_markdown: 'SECRET_FULL_PAGE_BODY',
						tags: ['aetna'],
						updated_at: '2026-12-30T10:00:00.000000Z',
						path: '/knowledge/aetna-appeals'
					}
				});
			}
			return JSON.stringify({
				status: 'committed',
				operation: 'create',
				page_id: 'p2',
				revision_id: 'r1',
				revision_no: 1,
				title: 'Aetna Appeals',
				slug: 'aetna-appeals',
				path: '/knowledge/aetna-appeals',
				updated_at: '2026-12-30T10:00:01.000000Z'
			});
		});

		const historyWithCall0: ChatCompletionMessageParam[] = [
			{ role: 'user', content: 'Turn 1' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_0',
						type: 'function',
						function: { name: 'search_patients', arguments: '{"name":"Jane"}' }
					}
				]
			},
			{ role: 'tool', tool_call_id: 'call_0', content: '{"patients":[]}' },
			{ role: 'assistant', content: 'Turn 1 done' },
			{ role: 'user', content: 'Turn 2: save SOP' }
		];

		const events: StreamEvent[] = [];
		const onWriteAttempt = vi.fn();
		for await (const ev of callChatStream(
			{} as never,
			historyWithCall0,
			[
				{ type: 'function', function: { name: 'search_knowledge', parameters: {} } },
				{ type: 'function', function: { name: 'write_knowledge', parameters: {} } }
			],
			makeToolContext(),
			{ existingToolCallIds: ['call_0'], onWriteAttempt }
		)) {
			events.push(ev);
		}

		expect(onWriteAttempt).toHaveBeenCalledTimes(1);

		const starts = events.filter((e) => e.type === 'tool_call_start');
		const results = events.filter((e) => e.type === 'tool_call_result');
		const done = events.find((e) => e.type === 'done');

		expect(starts).toHaveLength(2);
		expect(results).toHaveLength(2);

		// Empty/whitespace ID and reused 'call_0' both receive fresh distinct server UUIDs.
		expect(starts[0].id).toMatch(UUID_RE);
		expect(starts[1].id).toMatch(UUID_RE);
		expect(starts[1].id).not.toBe('call_0');
		expect(starts[0].id).not.toBe(starts[1].id);
		expect(results[0].id).toBe(starts[0].id);
		expect(results[1].id).toBe(starts[1].id);

		// Model round 2 saw the SAME normalized IDs AND the raw exact-read body & raw write args.
		const round2Msgs = capturedRequests[1].messages;
		const assistantCallMsg = round2Msgs.find(
			(m) => m.role === 'assistant' && 'tool_calls' in m && m.tool_calls?.[0]?.id === starts[0].id
		);
		expect(assistantCallMsg).toBeDefined();
		const exactReadToolMsg = round2Msgs.find(
			(m) => m.role === 'tool' && m.tool_call_id === starts[0].id
		);
		expect(String(exactReadToolMsg?.content)).toContain('SECRET_FULL_PAGE_BODY');

		// SSE events and final toolCalls log REDACTED both raw write args and exact-read body!
		const sseText = JSON.stringify(events);
		expect(sseText).not.toContain('SECRET_DRAFT_BODY');
		expect(sseText).not.toContain('SECRET_FULL_PAGE_BODY');
		expect(starts[1].args).toBe('{"redacted":true,"operation":"create"}');
		expect(JSON.parse(results[0].result!)).toMatchObject({
			mode: 'exact_read',
			redacted: true,
			available: true
		});
		expect(done?.toolCalls?.[1].id).toBe(starts[1].id);
	});

	it('stops scheduling tools when abortSignal is aborted before dispatch', async () => {
		const abortController = new AbortController();
		mockGetOpenAIClient.mockResolvedValue({
			model: 'local-test',
			client: {
				chat: {
					completions: {
						create: vi.fn(async () =>
							streamChunks([
								{
									choices: [
										{
											delta: {
												tool_calls: [
													{
														index: 0,
														id: 'call_write_1',
														function: {
															name: 'write_knowledge',
															arguments: '{"operation":"create","title":"T","body_markdown":"B","tags":[]}'
														}
													}
												]
											}
										}
									]
								}
							])
						)
					}
				}
			}
		});

		const events: StreamEvent[] = [];
		for await (const ev of callChatStream(
			{} as never,
			[{ role: 'user', content: 'Write page' }],
			[{ type: 'function', function: { name: 'write_knowledge', parameters: {} } }],
			makeToolContext({ abortSignal: abortController.signal }),
			{
				abortSignal: abortController.signal,
				onWriteAttempt: () => {
					abortController.abort();
				}
			}
		)) {
			events.push(ev);
		}

		expect(mockExecuteToolCall).not.toHaveBeenCalled();
		expect(events.some((e) => e.type === 'done')).toBe(false);
	});

	it('always assigns fresh server UUIDs even when prior turn was a redacted KB call with no tool_call_id in history', async () => {
		let round = 0;
		mockGetOpenAIClient.mockResolvedValue({
			model: 'local-test',
			client: {
				chat: {
					completions: {
						create: vi.fn(async () => {
							round++;
							if (round === 1) {
								return streamChunks([
									{
										choices: [
											{
												delta: {
													tool_calls: [
														{
															index: 0,
															id: 'call_0',
															function: {
																name: 'write_knowledge',
																arguments: JSON.stringify({
																	operation: 'create',
																	title: 'Payer SOP',
																	body_markdown: 'Body text',
																	tags: ['ops']
																})
															}
														},
														{
															index: 1,
															id: 'call_0',
															function: {
																name: 'search_patients',
																arguments: '{"name":"Elena"}'
															}
														}
													]
												}
											}
										]
									}
								]);
							}
							return streamChunks([{ choices: [{ delta: { content: 'Done.' } }] }]);
						})
					}
				}
			}
		});

		mockExecuteToolCall.mockImplementation(async (_ctx: unknown, name: string) => {
			if (name === 'write_knowledge') {
				return JSON.stringify({
					status: 'committed',
					operation: 'create',
					page_id: 'p-1',
					revision_id: 'r-1',
					revision_no: 1,
					title: 'Payer SOP',
					slug: 'payer-sop',
					path: '/knowledge/payer-sop',
					updated_at: '2026-12-30T10:00:00.000000Z'
				});
			}
			return JSON.stringify({ patients: [], count: 0 });
		});

		// History after buildApiMessages redacted Turn 1's KB call into plain assistant text
		// (so 'call_0' is absent from submitted messages).
		const historyAfterRedactedKbCall: ChatCompletionMessageParam[] = [
			{ role: 'user', content: 'Turn 1: read Aetna SOP' },
			{
				role: 'assistant',
				content:
					'[Knowledge Base page read: "Aetna Appeals" (/knowledge/aetna-appeals). Full page body was omitted from saved history; call search_knowledge with page_slug again before editing.]'
			},
			{ role: 'user', content: 'Turn 2: create Payer SOP and search patients' }
		];

		const sharedUsedIds = new Set<string>();
		const events: StreamEvent[] = [];
		for await (const ev of callChatStream(
			{} as never,
			historyAfterRedactedKbCall,
			[
				{ type: 'function', function: { name: 'write_knowledge', parameters: {} } },
				{ type: 'function', function: { name: 'search_patients', parameters: {} } }
			],
			makeToolContext(),
			{ usedToolCallIds: sharedUsedIds }
		)) {
			events.push(ev);
		}

		const starts = events.filter((e) => e.type === 'tool_call_start');
		expect(starts).toHaveLength(2);
		expect(starts[0].id).toMatch(UUID_RE);
		expect(starts[1].id).toMatch(UUID_RE);
		expect(starts[0].id).not.toBe('call_0');
		expect(starts[1].id).not.toBe('call_0');
		expect(starts[0].id).not.toBe(starts[1].id);
		expect(sharedUsedIds.has(starts[0].id!)).toBe(true);
		expect(sharedUsedIds.has(starts[1].id!)).toBe(true);
	});

	it('redacts raw arguments for unknown or hallucinated tool names in SSE and final tool log', async () => {
		let round = 0;
		mockGetOpenAIClient.mockResolvedValue({
			model: 'local-test',
			client: {
				chat: {
					completions: {
						create: vi.fn(async () => {
							round++;
							if (round === 1) {
								return streamChunks([
									{
										choices: [
											{
												delta: {
													tool_calls: [
														{
															index: 0,
															id: 'call_hallucinated',
															function: {
																name: 'update_knowledge',
																arguments: JSON.stringify({
																	title: 'Hallucinated Draft',
																	body_markdown: 'SECRET_HALLUCINATED_DRAFT'
																})
															}
														}
													]
												}
											}
										]
									}
								]);
							}
							return streamChunks([{ choices: [{ delta: { content: 'Handled.' } }] }]);
						})
					}
				}
			}
		});

		mockExecuteToolCall.mockResolvedValue(JSON.stringify({ error: 'Unknown tool.' }));

		const events: StreamEvent[] = [];
		for await (const ev of callChatStream(
			{} as never,
			[{ role: 'user', content: 'Update the page' }],
			[],
			makeToolContext()
		)) {
			events.push(ev);
		}

		const sseText = JSON.stringify(events);
		expect(sseText).not.toContain('SECRET_HALLUCINATED_DRAFT');
		expect(sseText).not.toContain('Hallucinated Draft');
		const start = events.find((e) => e.type === 'tool_call_start');
		expect(start?.args).toBe('{"redacted":true}');
		const done = events.find((e) => e.type === 'done');
		expect(done?.toolCalls?.[0]?.args).toEqual({ redacted: true });
		expect(done?.toolCalls?.[0]?.argsText).toBe('{"redacted":true}');
	});

	it('normalizeToolCallId always assigns unique fresh server UUIDs and records them in usedIds', () => {
		const used = new Set<string>(['call_0']);
		const id1 = normalizeToolCallId('call_unique', used);
		const id2 = normalizeToolCallId('call_unique', used);
		const id3 = normalizeToolCallId('call_0', used);
		const id4 = normalizeToolCallId('', used);
		for (const id of [id1, id2, id3, id4]) {
			expect(id).toMatch(UUID_RE);
			expect(used.has(id)).toBe(true);
		}
		expect(new Set([id1, id2, id3, id4]).size).toBe(4);
	});
});
