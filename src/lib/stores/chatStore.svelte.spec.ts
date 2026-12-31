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
});
