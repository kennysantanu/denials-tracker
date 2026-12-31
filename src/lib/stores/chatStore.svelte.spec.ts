import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { setChatContext } from '$lib/stores/chatContext.svelte';
import {
	cancel,
	cancelPendingReplay,
	confirmPendingReplay,
	editAndResubmit,
	getError,
	getMessages,
	getPendingReplayConfirmation,
	getStatus,
	inspectRangeForKnowledgeWrites,
	loadThread,
	retryLast,
	send,
	setKnowledgeWriteCapable,
	startNewThread,
	type ChatMessage
} from './chatStore.svelte';

function makeSseResponse(events: Array<{ event: string; data: unknown }>) {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const item of events) {
				controller.enqueue(
					encoder.encode(`event: ${item.event}\ndata: ${JSON.stringify(item.data)}\n\n`)
				);
			}
			controller.close();
		}
	});
	return new Response(stream, {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream' }
	});
}

describe('chatStore.svelte.ts Knowledge Base streaming, persistence, stop, and replay', () => {
	let fetchSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		startNewThread();
		setKnowledgeWriteCapable(null);
		setChatContext({ route: '/dashboard' });
		fetchSpy = vi.spyOn(globalThis, 'fetch');
	});

	afterEach(() => {
		fetchSpy.mockRestore();
	});

	it('sends prior contextSnapshots separately from model messages after navigating away from a record page', async () => {
		setChatContext({
			route: '/record/42',
			patientId: 42,
			pageData: {
				patient: { id: 42, first_name: 'Elena', last_name: 'Vance', date_of_birth: '1984-05-06' }
			}
		});

		const chatRequests: Array<Record<string, unknown>> = [];
		fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/messages')) {
				return new Response(JSON.stringify({ message: { id: 'saved' } }), { status: 200 });
			}
			if (url.includes('/api/v1/ai/chat')) {
				chatRequests.push(JSON.parse(String(init?.body)));
				return makeSseResponse([
					{ event: 'delta', data: { type: 'delta', content: 'Acknowledged.' } },
					{ event: 'done', data: { type: 'done', content: 'Acknowledged.' } }
				]);
			}
			return new Response('{}', { status: 200 });
		});

		// Turn 1 on patient page (no tool calls).
		await send('Summarize this page');

		// Navigate away to /knowledge for turn 2.
		setChatContext({ route: '/knowledge' });
		await send('Create a billing workflow page');

		expect(chatRequests).toHaveLength(2);
		const turn2Body = chatRequests[1];
		expect(turn2Body.context).toEqual({ patientId: undefined, pageData: undefined });
		expect(turn2Body.contextSnapshots).toEqual([
			{
				patientId: 42,
				pageData: {
					patient: {
						id: 42,
						first_name: 'Elena',
						last_name: 'Vance',
						date_of_birth: '1984-05-06'
					}
				}
			}
		]);
		expect(JSON.stringify(turn2Body.messages)).not.toContain('Elena');
	});

	it('pairs a normalized server UUID receipt, persists it, and restores it after reload', async () => {
		const persistedPosts: Array<Record<string, unknown>> = [];
		const normalizedId = '99999999-8888-4777-8666-555555555555';
		const receiptJson = JSON.stringify({
			status: 'committed',
			operation: 'create',
			page_id: 'p-1',
			revision_id: 'r-1',
			revision_no: 1,
			title: 'Aetna Appeals',
			slug: 'aetna-appeals',
			path: '/knowledge/aetna-appeals',
			updated_at: '2026-12-30T10:00:00.000000Z'
		});

		fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/messages') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body));
				persistedPosts.push(body);
				return new Response(JSON.stringify({ message: body }), { status: 200 });
			}
			if (url.includes('/messages') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						messages: persistedPosts.map((p) => ({
							id: p.clientMessageId,
							role: p.role,
							content: p.content,
							toolName: p.toolName,
							toolCallId: p.toolCallId,
							toolCalls: p.toolCalls,
							toolArgs: p.toolArgs,
							toolResult: p.toolResult,
							round: p.round,
							maxRounds: p.maxRounds,
							createdAt: '2026-12-30T10:00:00.000Z'
						}))
					}),
					{ status: 200 }
				);
			}
			if (url.includes('/api/v1/ai/chat')) {
				return makeSseResponse([
					{
						event: 'tool_call_start',
						data: {
							type: 'tool_call_start',
							id: normalizedId,
							name: 'write_knowledge',
							args: '{"redacted":true,"operation":"create"}'
						}
					},
					{
						event: 'tool_call_result',
						data: {
							type: 'tool_call_result',
							id: normalizedId,
							name: 'write_knowledge',
							result: receiptJson
						}
					},
					{
						event: 'done',
						data: { type: 'done', content: 'Created Aetna Appeals.' }
					}
				]);
			}
			return new Response('{}', { status: 200 });
		});

		await send('Create an Aetna Appeals page');

		const liveTool = getMessages().find((m) => m.role === 'tool');
		expect(liveTool).toMatchObject({
			toolCallId: normalizedId,
			toolName: 'write_knowledge',
			status: 'complete',
			content: receiptJson
		});

		// Reload the thread from the persisted messages and verify the receipt reappears.
		await loadThread('thread-reloaded');
		const reloadedTool = getMessages().find((m) => m.role === 'tool');
		expect(reloadedTool).toMatchObject({
			toolCallId: normalizedId,
			toolName: 'write_knowledge',
			status: 'complete',
			content: receiptJson
		});
	});

	it('marks an in-flight write_knowledge as unknown status on Stop/disconnect and persists it', async () => {
		const persistedPosts: Array<Record<string, unknown>> = [];
		const encoder = new TextEncoder();

		fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/messages') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body));
				persistedPosts.push(body);
				return new Response(JSON.stringify({ message: body }), { status: 200 });
			}
			if (url.includes('/api/v1/ai/chat')) {
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(
							encoder.encode(
								`event: tool_call_start\ndata: ${JSON.stringify({
									type: 'tool_call_start',
									id: 'call-in-flight',
									name: 'write_knowledge',
									args: '{"redacted":true,"operation":"create"}'
								})}\n\n`
							)
						);
						// Simulate abort/disconnect before tool_call_result arrives.
						init?.signal?.addEventListener('abort', () => {
							controller.error(new DOMException('Aborted', 'AbortError'));
						});
					}
				});
				return new Response(stream, {
					status: 200,
					headers: { 'Content-Type': 'text/event-stream' }
				});
			}
			return new Response('{}', { status: 200 });
		});

		const sendPromise = send('Write new guide');
		// Wait briefly for tool_call_start to land, then click Stop.
		await vi.waitFor(() => {
			expect(getMessages().some((m) => m.role === 'tool' && m.status === 'pending')).toBe(true);
		});
		cancel();
		await sendPromise;

		expect(getStatus()).toBe('cancelled');
		expect(getError()?.message).toBe(
			'Write status unknown. Check the Knowledge Base before retrying.'
		);
		const toolMsg = getMessages().find((m) => m.role === 'tool');
		expect(toolMsg?.status).toBe('error');
		expect(JSON.parse(toolMsg!.content)).toMatchObject({
			status: 'unknown',
			error: 'write_status_unknown'
		});
		expect(persistedPosts.some((p) => p.role === 'tool' && p.toolCallId === 'call-in-flight')).toBe(
			true
		);
	});

	it('requires confirmation before retryLast or editAndResubmit over committed or uncertain writes and preserves outcomes on confirm', async () => {
		const committedJson = JSON.stringify({
			status: 'committed',
			operation: 'create',
			page_id: 'p-1',
			revision_id: 'r-1',
			revision_no: 1,
			title: 'Aetna Appeals',
			slug: 'aetna-appeals',
			path: '/knowledge/aetna-appeals',
			updated_at: '2026-12-30T10:00:00.000000Z'
		});

		const chatRequests: Array<Record<string, unknown>> = [];
		fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/messages') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						messages: [
							{ id: 'u1', role: 'user', content: 'Turn 1', createdAt: '2026-12-30T10:00:00.000Z' },
							{
								id: 't1',
								role: 'tool',
								toolName: 'write_knowledge',
								toolCallId: 'call-1',
								content: committedJson,
								toolResult: committedJson,
								createdAt: '2026-12-30T10:00:01.000Z'
							},
							{
								id: 'a1',
								role: 'assistant',
								content: 'Saved Aetna Appeals.',
								toolCalls: [{ id: 'call-1', name: 'write_knowledge', args: '{"redacted":true}' }],
								createdAt: '2026-12-30T10:00:02.000Z'
							},
							{ id: 'u2', role: 'user', content: 'Turn 2', createdAt: '2026-12-30T10:00:03.000Z' },
							{
								id: 'a2',
								role: 'assistant',
								content: 'Turn 2 reply',
								toolCalls: [{ id: 'call-missing-receipt', name: 'write_knowledge', args: '{}' }],
								createdAt: '2026-12-30T10:00:04.000Z'
							}
						]
					}),
					{ status: 200 }
				);
			}
			if (url.includes('/messages') && init?.method === 'POST') {
				return new Response(JSON.stringify({ message: { id: 'saved' } }), { status: 200 });
			}
			if (url.includes('/api/v1/ai/chat')) {
				chatRequests.push(JSON.parse(String(init?.body)));
				return makeSseResponse([
					{ event: 'done', data: { type: 'done', content: 'Resent reply.' } }
				]);
			}
			return new Response('{}', { status: 200 });
		});

		await loadThread('thread-replay');
		expect(getMessages()).toHaveLength(5);

		// retryLast inspects Turn 2 which has an incomplete reloaded write_knowledge (missing receipt).
		const retryResult = await retryLast();
		expect(retryResult.requiresConfirmation).toBe(true);
		expect(getPendingReplayConfirmation()?.uncertainWrites).toHaveLength(1);
		// History was NOT truncated before confirmation.
		expect(getMessages()).toHaveLength(5);
		cancelPendingReplay();
		expect(getPendingReplayConfirmation()).toBeNull();

		// editAndResubmit on u1 removes the ENTIRE range [u1, t1, a1, u2, a2] containing BOTH committed & uncertain writes.
		const editResult = await editAndResubmit('u1', 'Updated prompt');
		expect(editResult.requiresConfirmation).toBe(true);
		const pending = getPendingReplayConfirmation();
		expect(pending?.committedWrites).toHaveLength(1);
		expect(pending?.committedWrites[0].path).toBe('/knowledge/aetna-appeals');
		expect(pending?.uncertainWrites).toHaveLength(1);
		expect(getMessages()).toHaveLength(5);

		// Confirming preserves known outcomes and unknown-status warning before resending as a new logical operation.
		await confirmPendingReplay();
		expect(getPendingReplayConfirmation()).toBeNull();
		expect(chatRequests).toHaveLength(1);
		const resentMessages = JSON.stringify(chatRequests[0].messages);
		expect(resentMessages).toContain('/knowledge/aetna-appeals');
		expect(resentMessages).toContain('unknown status');
		expect(resentMessages).toContain('Updated prompt');
	});

	it('inspectRangeForKnowledgeWrites treats confirmed error and cancelled writes as non-blocking', () => {
		const safeRange: ChatMessage[] = [
			{
				id: 'u1',
				role: 'user',
				content: 'Try write',
				createdAt: '2026-12-30T10:00:00.000Z'
			},
			{
				id: 't1',
				role: 'tool',
				toolName: 'write_knowledge',
				toolCallId: 'c1',
				content: JSON.stringify({ status: 'error', error: 'phi_lint_failed', message: 'Blocked' }),
				status: 'error',
				createdAt: '2026-12-30T10:00:01.000Z'
			},
			{
				id: 't2',
				role: 'tool',
				toolName: 'write_knowledge',
				toolCallId: 'c2',
				content: JSON.stringify({ status: 'cancelled', error: 'cancelled', message: 'Cancelled' }),
				status: 'cancelled',
				createdAt: '2026-12-30T10:00:02.000Z'
			}
		];
		expect(inspectRangeForKnowledgeWrites(safeRange)).toEqual({
			committedWrites: [],
			uncertainWrites: []
		});
	});

	it('pairs per-turn tool results by turn map when call_0 was a KB call then reused for write_knowledge and search_patients, including reload', async () => {
		const persistedByClientId = new Map<string, Record<string, unknown>>();
		const persistedOrder: Record<string, unknown>[] = [];
		const chatRequests: Array<Record<string, unknown>> = [];
		let chatTurn = 0;

		const kbReadResult = JSON.stringify({
			mode: 'exact_read',
			redacted: true,
			available: true,
			page: {
				id: 'p-read',
				title: 'Aetna Appeals',
				slug: 'aetna-appeals',
				path: '/knowledge/aetna-appeals',
				updated_at: '2026-12-30T10:00:00.000000Z'
			}
		});
		const writeCommittedReceipt = JSON.stringify({
			status: 'committed',
			operation: 'create',
			page_id: 'p-new',
			revision_id: 'r-1',
			revision_no: 1,
			title: 'Cigna Appeals',
			slug: 'cigna-appeals',
			path: '/knowledge/cigna-appeals',
			updated_at: '2026-12-30T10:05:00.000000Z'
		});
		const patientSearchResult = JSON.stringify({
			patients: [
				{
					patient_id: 901234,
					name: 'Elena Vance',
					date_of_birth: '1984-07-09',
					is_active: true
				}
			],
			count: 1
		});

		fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/messages') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				const clientId = String(body.clientMessageId);
				// Simulate real DB unique constraint on (thread_id, client_message_id):
				// duplicate clientMessageId returns the EXISTING row without overwriting it.
				if (persistedByClientId.has(clientId)) {
					return new Response(JSON.stringify({ message: persistedByClientId.get(clientId) }), {
						status: 200
					});
				}
				const saved = {
					...body,
					createdAt: `2026-12-30T10:00:0${persistedOrder.length}.000Z`
				};
				persistedByClientId.set(clientId, saved);
				persistedOrder.push(saved);
				return new Response(JSON.stringify({ message: saved }), { status: 200 });
			}
			if (url.includes('/messages') && (!init?.method || init.method === 'GET')) {
				return new Response(
					JSON.stringify({
						messages: persistedOrder.map((p) => ({
							id: p.clientMessageId,
							role: p.role,
							content: p.content,
							toolName: p.toolName,
							toolCallId: p.toolCallId,
							toolCalls: p.toolCalls,
							toolArgs: p.toolArgs,
							toolResult: p.toolResult,
							round: p.round,
							maxRounds: p.maxRounds,
							createdAt: p.createdAt
						}))
					}),
					{ status: 200 }
				);
			}
			if (url.includes('/api/v1/ai/chat')) {
				chatTurn++;
				chatRequests.push(JSON.parse(String(init?.body)));
				if (chatTurn === 1) {
					// Turn 1: redacted KB exact read using call_0
					return makeSseResponse([
						{
							event: 'tool_call_start',
							data: {
								type: 'tool_call_start',
								id: 'call_0',
								name: 'search_knowledge',
								args: '{"page_slug":"aetna-appeals"}'
							}
						},
						{
							event: 'tool_call_result',
							data: {
								type: 'tool_call_result',
								id: 'call_0',
								name: 'search_knowledge',
								result: kbReadResult
							}
						},
						{ event: 'done', data: { type: 'done', content: 'Read Aetna Appeals.' } }
					]);
				}
				if (chatTurn === 2) {
					// Turn 2: write_knowledge reusing call_0
					return makeSseResponse([
						{
							event: 'tool_call_start',
							data: {
								type: 'tool_call_start',
								id: 'call_0',
								name: 'write_knowledge',
								args: '{"redacted":true,"operation":"create"}'
							}
						},
						{
							event: 'tool_call_result',
							data: {
								type: 'tool_call_result',
								id: 'call_0',
								name: 'write_knowledge',
								result: writeCommittedReceipt
							}
						},
						{ event: 'done', data: { type: 'done', content: 'Created Cigna Appeals.' } }
					]);
				}
				if (chatTurn === 3) {
					// Turn 3: search_patients reusing call_0
					return makeSseResponse([
						{
							event: 'tool_call_start',
							data: {
								type: 'tool_call_start',
								id: 'call_0',
								name: 'search_patients',
								args: '{"name":"Elena"}'
							}
						},
						{
							event: 'tool_call_result',
							data: {
								type: 'tool_call_result',
								id: 'call_0',
								name: 'search_patients',
								result: patientSearchResult
							}
						},
						{ event: 'done', data: { type: 'done', content: 'Found Elena Vance.' } }
					]);
				}
				// Turn 4 (after reload): verify search_patients result is paired for server PHI guard
				return makeSseResponse([
					{ event: 'done', data: { type: 'done', content: 'Turn 4 reply.' } }
				]);
			}
			return new Response('{}', { status: 200 });
		});

		// Turn 1: KB call with call_0
		await send('Read Aetna Appeals');
		// Turn 2: write_knowledge reusing call_0
		await send('Create Cigna Appeals');

		const toolRowsAfterTurn2 = getMessages().filter((m) => m.role === 'tool');
		expect(toolRowsAfterTurn2).toHaveLength(2);
		// Turn 1's KB read row was NOT overwritten by Turn 2's write receipt.
		expect(toolRowsAfterTurn2[0].toolName).toBe('search_knowledge');
		expect(toolRowsAfterTurn2[0].content).toBe(kbReadResult);
		// Turn 2's write row received the committed receipt (NOT left pending / marked unknown).
		expect(toolRowsAfterTurn2[1].toolName).toBe('write_knowledge');
		expect(toolRowsAfterTurn2[1].status).toBe('complete');
		expect(toolRowsAfterTurn2[1].content).toBe(writeCommittedReceipt);

		// Turn 3: search_patients reusing call_0
		await send('Look up Elena Vance');
		const toolRowsAfterTurn3 = getMessages().filter((m) => m.role === 'tool');
		expect(toolRowsAfterTurn3).toHaveLength(3);
		expect(toolRowsAfterTurn3[0].content).toBe(kbReadResult);
		expect(toolRowsAfterTurn3[1].content).toBe(writeCommittedReceipt);
		expect(toolRowsAfterTurn3[2].toolName).toBe('search_patients');
		expect(toolRowsAfterTurn3[2].content).toBe(patientSearchResult);

		// Reload the thread from persisted rows and verify all 3 tool rows survive intact.
		await loadThread('thread-reloaded-collision');
		const reloadedTools = getMessages().filter((m) => m.role === 'tool');
		expect(reloadedTools).toHaveLength(3);
		expect(reloadedTools[0].content).toBe(kbReadResult);
		expect(reloadedTools[1].status).toBe('complete');
		expect(reloadedTools[1].content).toBe(writeCommittedReceipt);
		expect(reloadedTools[2].content).toBe(patientSearchResult);

		// Turn 4 after reload: verify submitted messages pair search_patients with Elena Vance's
		// actual patient payload (not Turn 1's KB read result!).
		await send('Draft an SOP page');
		expect(chatRequests).toHaveLength(4);
		const turn4Messages = chatRequests[3].messages as Array<{
			role: string;
			tool_call_id?: string;
			content?: string | null;
		}>;
		const pairedPatientTool = turn4Messages.find((m) => m.role === 'tool');
		expect(pairedPatientTool?.content).toBe(patientSearchResult);
		expect(pairedPatientTool?.content).toContain('Elena Vance');
	});

	it('preserves completed search_patients toolCalls on a stopped turn so the next write turn still receives them', async () => {
		const encoder = new TextEncoder();
		const chatRequests: Array<Record<string, unknown>> = [];
		const patientPayload = JSON.stringify({
			patients: [{ patient_id: 5511, name: 'Sonia Patel', date_of_birth: '1988-05-19' }],
			count: 1
		});
		let chatTurn = 0;

		fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/messages')) {
				return new Response(JSON.stringify({ message: { id: 'saved' } }), { status: 200 });
			}
			if (url.includes('/api/v1/ai/chat')) {
				chatTurn++;
				chatRequests.push(JSON.parse(String(init?.body)));
				if (chatTurn === 1) {
					const stream = new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(
								encoder.encode(
									`event: tool_call_start\ndata: ${JSON.stringify({
										type: 'tool_call_start',
										id: 'pat-uuid-1',
										name: 'search_patients',
										args: '{"name":"Sonia"}'
									})}\n\n`
								)
							);
							controller.enqueue(
								encoder.encode(
									`event: tool_call_result\ndata: ${JSON.stringify({
										type: 'tool_call_result',
										id: 'pat-uuid-1',
										name: 'search_patients',
										result: patientPayload
									})}\n\n`
								)
							);
							controller.enqueue(
								encoder.encode(
									`event: delta\ndata: ${JSON.stringify({
										type: 'delta',
										content: 'Found Sonia Patel...'
									})}\n\n`
								)
							);
							init?.signal?.addEventListener('abort', () => {
								controller.error(new DOMException('Aborted', 'AbortError'));
							});
						}
					});
					return new Response(stream, {
						status: 200,
						headers: { 'Content-Type': 'text/event-stream' }
					});
				}
				return makeSseResponse([
					{ event: 'done', data: { type: 'done', content: 'Blocked due to PHI.' } }
				]);
			}
			return new Response('{}', { status: 200 });
		});

		const turn1Promise = send('Look up Sonia Patel');
		await vi.waitFor(() => {
			expect(
				getMessages().some(
					(m) => m.role === 'tool' && m.toolName === 'search_patients' && m.status === 'complete'
				)
			).toBe(true);
		});
		cancel();
		await turn1Promise;

		expect(getStatus()).toBe('cancelled');
		const cancelledAssistant = getMessages().find((m) => m.role === 'assistant');
		expect(cancelledAssistant?.status).toBe('cancelled');
		expect(cancelledAssistant?.toolCalls).toEqual([
			{ id: 'pat-uuid-1', name: 'search_patients', args: '{"name":"Sonia"}' }
		]);

		// Turn 2: attempt a write — submitted messages MUST still contain the paired search_patients result.
		await send('Create a Knowledge Base page summarizing this case');
		expect(chatRequests).toHaveLength(2);
		const turn2Messages = chatRequests[1].messages as Array<{
			role: string;
			tool_call_id?: string;
			content?: string | null;
		}>;
		expect(
			turn2Messages.some(
				(m) => m.role === 'tool' && m.tool_call_id === 'pat-uuid-1' && m.content === patientPayload
			)
		).toBe(true);
	});

	it('sends contextSnapshotsTruncated=true when >50 snapshots or >50 denials are truncated client-side', async () => {
		const chatRequests: Array<Record<string, unknown>> = [];

		fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/messages') && (!init?.method || init.method === 'GET')) {
				if (url.includes('many-denials')) {
					return new Response(
						JSON.stringify({
							messages: [
								{
									id: 'u-denials',
									role: 'user',
									content: 'Check denials list',
									contextSnapshot: {
										pageData: {
											denials: Array.from({ length: 55 }, (_, i) => ({
												id: i + 1,
												patient_id: 100 + i
											}))
										}
									},
									createdAt: '2026-12-30T10:00:00.000Z'
								},
								{
									id: 'a-denials',
									role: 'assistant',
									content: 'Checked.',
									createdAt: '2026-12-30T10:00:01.000Z'
								}
							]
						}),
						{ status: 200 }
					);
				}
				return new Response(
					JSON.stringify({
						messages: Array.from({ length: 55 }, (_, i) => ({
							id: `u-snap-${i}`,
							role: 'user',
							content: `Turn ${i}`,
							contextSnapshot: { patientId: 1000 + i },
							createdAt: '2026-12-30T10:00:00.000Z'
						}))
					}),
					{ status: 200 }
				);
			}
			if (url.includes('/messages') && init?.method === 'POST') {
				return new Response(JSON.stringify({ message: { id: 'saved' } }), { status: 200 });
			}
			if (url.includes('/api/v1/ai/chat')) {
				chatRequests.push(JSON.parse(String(init?.body)));
				return makeSseResponse([{ event: 'done', data: { type: 'done', content: 'ok' } }]);
			}
			return new Response('{}', { status: 200 });
		});

		await loadThread('thread-many-denials');
		await send('Create page after >50 denials snapshot');
		expect(chatRequests[0].contextSnapshotsTruncated).toBe(true);
		expect(
			((chatRequests[0].contextSnapshots as Array<{ pageData: { denials: unknown[] } }>)[0].pageData
				.denials).length
		).toBe(50);

		await loadThread('thread-many-snapshots');
		await send('Create page after >50 snapshots');
		expect(chatRequests[1].contextSnapshotsTruncated).toBe(true);
		expect((chatRequests[1].contextSnapshots as unknown[]).length).toBe(50);
	});

	it('treats unfinished write-capable turns without visible write rows as uncertain, skips confirmation when write is unavailable, and aborts stream on failed tool-row save', async () => {
		const encoder = new TextEncoder();
		const capturedSignals: Array<AbortSignal | null | undefined> = [];

		// 1. Unfinished/stopped/reloaded turn with NO visible write row requires confirmation when write-capable.
		const unfinishedLive: ChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'Save SOP', createdAt: '2026-12-30T10:00:00.000Z' },
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				status: 'error',
				createdAt: '2026-12-30T10:00:01.000Z'
			}
		];
		expect(inspectRangeForKnowledgeWrites(unfinishedLive, { writeCapable: true }).uncertainWrites).toHaveLength(1);
		expect(inspectRangeForKnowledgeWrites(unfinishedLive, { writeCapable: false }).uncertainWrites).toHaveLength(0);

		// Reloaded incomplete turn (only user row saved, no assistant row):
		const reloadedIncomplete: ChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'Save SOP', createdAt: '2026-12-30T10:00:00.000Z' }
		];
		expect(
			inspectRangeForKnowledgeWrites(reloadedIncomplete, { writeCapable: true }).uncertainWrites
		).toHaveLength(1);
		expect(
			inspectRangeForKnowledgeWrites(reloadedIncomplete, { writeCapable: false }).uncertainWrites
		).toHaveLength(0);

		// 2. Failed tool-row save aborts the active SSE stream, sets error status, keeps toolCalls, and triggers confirmation on Retry.
		setKnowledgeWriteCapable(true);
		fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/messages') && init?.method === 'POST') {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				if (body.role === 'tool') {
					return new Response(JSON.stringify({ error: 'Database unavailable' }), { status: 500 });
				}
				return new Response(JSON.stringify({ message: body }), { status: 200 });
			}
			if (url.includes('/api/v1/ai/chat')) {
				capturedSignals.push(init?.signal);
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(
							encoder.encode(
								`event: context_meta\ndata: ${JSON.stringify({
									type: 'context_meta',
									contextMeta: {
										systemPromptChars: 100,
										pageContextChars: 0,
										historyChars: 20,
										toolSchemaChars: 50,
										longThreadSummaryChars: 0,
										estimatedTokens: 50,
										modelContextWindow: null,
										pageContextTruncated: false,
										longThreadSummaryUsed: false,
										sourceMessageCount: 1,
										estimatedTokensSaved: 0,
										knowledgeWriteEnabled: true
									}
								})}\n\n`
							)
						);
						controller.enqueue(
							encoder.encode(
								`event: tool_call_start\ndata: ${JSON.stringify({
									type: 'tool_call_start',
									id: 'pat-save-fail',
									name: 'search_patients',
									args: '{"name":"Elena"}'
								})}\n\n`
							)
						);
						controller.enqueue(
							encoder.encode(
								`event: tool_call_result\ndata: ${JSON.stringify({
									type: 'tool_call_result',
									id: 'pat-save-fail',
									name: 'search_patients',
									result: '{"patients":[]}'
								})}\n\n`
							)
						);
					}
				});
				return new Response(stream, {
					status: 200,
					headers: { 'Content-Type': 'text/event-stream' }
				});
			}
			return new Response('{}', { status: 200 });
		});

		await send('Look up Elena and update SOP');

		expect(getStatus()).toBe('error');
		expect(capturedSignals).toHaveLength(1);
		expect(capturedSignals[0]?.aborted).toBe(true);
		const erroredAssistant = getMessages().find((m) => m.role === 'assistant');
		expect(erroredAssistant?.status).toBe('error');
		expect(erroredAssistant?.toolCalls).toEqual([
			{ id: 'pat-save-fail', name: 'search_patients', args: '{"name":"Elena"}' }
		]);

		// Retrying this errored write-capable turn requires confirmation even though no write_knowledge row appeared.
		const retryRes = await retryLast();
		expect(retryRes.requiresConfirmation).toBe(true);
		expect(getPendingReplayConfirmation()?.uncertainWrites).toHaveLength(1);
	});
});
