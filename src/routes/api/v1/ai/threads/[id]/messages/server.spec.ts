import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './+server';

function makeEvent(body: Record<string, unknown>) {
	const insertedRows: Record<string, unknown>[] = [];
	const supabase = {
		from: vi.fn((table: string) => {
			if (table === 'chat_threads') {
				return {
					select: () => ({
						eq: () => ({
							maybeSingle: async () => ({ data: { id: 'thread-1' }, error: null })
						})
					}),
					update: () => ({
						eq: async () => ({ error: null })
					})
				};
			}
			if (table === 'conversations') {
				return {
					insert: (payload: Record<string, unknown>) => {
						insertedRows.push(payload);
						return {
							select: () => ({
								single: async () => ({
									data: {
										id: 1,
										...payload,
										created_at: '2026-12-30T10:00:00.000Z'
									},
									error: null
								})
							})
						};
					}
				};
			}
			return {};
		})
	};

	const request = new Request('http://localhost/api/v1/ai/threads/thread-1/messages', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});

	const event = {
		params: { id: 'thread-1' },
		request,
		locals: {
			getUser: vi.fn().mockResolvedValue({ id: 'user-1' }),
			session: { access_token: 'tok-1' },
			supabase
		}
	} as any;

	return { event, insertedRows };
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe('POST /api/v1/ai/threads/[id]/messages redaction', () => {
	it('redacts raw write_knowledge args and scrubs write results/errors before persisting', async () => {
		const { event, insertedRows } = makeEvent({
			clientMessageId: 'msg-tool-1',
			role: 'tool',
			toolName: 'write_knowledge',
			toolCallId: '11111111-2222-4333-8444-555555555555',
			toolArgs: JSON.stringify({
				operation: 'replace',
				slug: 'aetna-appeals',
				title: 'Aetna Appeals',
				body_markdown: 'RAW_SECRET_DRAFT_CONTENT',
				tags: ['aetna'],
				expected_updated_at: '2026-12-30T10:00:00.000000Z'
			}),
			content: JSON.stringify({
				status: 'committed',
				operation: 'update',
				page_id: 'p-1',
				revision_id: 'r-1',
				revision_no: 2,
				title: 'Aetna Appeals',
				slug: 'aetna-appeals',
				path: '/knowledge/aetna-appeals',
				updated_at: '2026-12-30T10:00:01.000000Z',
				body_markdown: 'LEAKED_BODY_MUST_DROP'
			}),
			toolResult: JSON.stringify({
				status: 'committed',
				operation: 'update',
				page_id: 'p-1',
				revision_id: 'r-1',
				revision_no: 2,
				title: 'Aetna Appeals',
				slug: 'aetna-appeals',
				path: '/knowledge/aetna-appeals',
				updated_at: '2026-12-30T10:00:01.000000Z',
				body_markdown: 'LEAKED_BODY_MUST_DROP'
			})
		});

		const res = await POST(event);
		expect(res.status).toBe(200);
		const json = await res.json();

		expect(insertedRows).toHaveLength(1);
		const persisted = JSON.stringify(insertedRows[0]);
		expect(persisted).not.toContain('RAW_SECRET_DRAFT_CONTENT');
		expect(persisted).not.toContain('LEAKED_BODY_MUST_DROP');
		expect(insertedRows[0].tool_call_id).toBe('11111111-2222-4333-8444-555555555555');
		expect(insertedRows[0].tool_args).toBe(
			'{"redacted":true,"operation":"replace","slug":"aetna-appeals"}'
		);
		expect(JSON.parse(String(json.message.content))).toMatchObject({
			status: 'committed',
			path: '/knowledge/aetna-appeals',
			revision_no: 2
		});
	});

	it('strips body_markdown from search_knowledge exact-read tool messages and redacts assistant toolCalls', async () => {
		const exactRead = makeEvent({
			clientMessageId: 'msg-tool-2',
			role: 'tool',
			toolName: 'search_knowledge',
			toolCallId: '22222222-2222-4333-8444-555555555555',
			toolArgs: '{"page_slug":"aetna-appeals"}',
			content: JSON.stringify({
				mode: 'exact_read',
				available: true,
				page: {
					id: 'p-1',
					title: 'Aetna Appeals',
					slug: 'aetna-appeals',
					body_markdown: 'FULL_PAGE_MARKDOWN_SECRET',
					path: '/knowledge/aetna-appeals',
					updated_at: '2026-12-30T10:00:00.000000Z'
				}
			}),
			toolResult: JSON.stringify({
				mode: 'exact_read',
				available: true,
				page: {
					id: 'p-1',
					title: 'Aetna Appeals',
					slug: 'aetna-appeals',
					body_markdown: 'FULL_PAGE_MARKDOWN_SECRET',
					path: '/knowledge/aetna-appeals',
					updated_at: '2026-12-30T10:00:00.000000Z'
				}
			})
		});

		const toolRes = await POST(exactRead.event);
		expect(toolRes.status).toBe(200);
		expect(JSON.stringify(exactRead.insertedRows[0])).not.toContain('FULL_PAGE_MARKDOWN_SECRET');
		expect(JSON.parse(String(exactRead.insertedRows[0].content))).toMatchObject({
			mode: 'exact_read',
			redacted: true,
			available: true
		});

		const assistant = makeEvent({
			clientMessageId: 'msg-asst-1',
			role: 'assistant',
			content: 'Done.',
			toolCalls: [
				{
					id: '11111111-2222-4333-8444-555555555555',
					name: 'write_knowledge',
					args: JSON.stringify({
						operation: 'create',
						title: 'T',
						body_markdown: 'ASSISTANT_RAW_DRAFT_SECRET',
						tags: []
					})
				}
			]
		});
		const asstRes = await POST(assistant.event);
		expect(asstRes.status).toBe(200);
		expect(JSON.stringify(assistant.insertedRows[0])).not.toContain('ASSISTANT_RAW_DRAFT_SECRET');
		expect(assistant.insertedRows[0].tool_calls).toEqual([
			{
				id: '11111111-2222-4333-8444-555555555555',
				name: 'write_knowledge',
				args: '{"redacted":true,"operation":"create"}'
			}
		]);
	});

	it('redacts raw arguments for unknown or hallucinated tool names before persisting', async () => {
		const unknownTool = makeEvent({
			clientMessageId: 'msg-tool-unknown',
			role: 'tool',
			toolName: 'update_knowledge',
			toolCallId: '33333333-2222-4333-8444-555555555555',
			toolArgs: JSON.stringify({
				title: 'Hallucinated Title',
				body_markdown: 'SECRET_HALLUCINATED_BODY'
			}),
			content: '{"error":"Unknown tool."}',
			toolResult: '{"error":"Unknown tool."}'
		});

		const toolRes = await POST(unknownTool.event);
		expect(toolRes.status).toBe(200);
		expect(JSON.stringify(unknownTool.insertedRows[0])).not.toContain('SECRET_HALLUCINATED_BODY');
		expect(unknownTool.insertedRows[0].tool_args).toBe('{"redacted":true}');

		const assistant = makeEvent({
			clientMessageId: 'msg-asst-unknown',
			role: 'assistant',
			content: 'Done.',
			toolCalls: [
				{
					id: '33333333-2222-4333-8444-555555555555',
					name: 'update_knowledge',
					args: JSON.stringify({ body_markdown: 'SECRET_HALLUCINATED_ASST_BODY' })
				}
			]
		});
		const asstRes = await POST(assistant.event);
		expect(asstRes.status).toBe(200);
		expect(JSON.stringify(assistant.insertedRows[0])).not.toContain(
			'SECRET_HALLUCINATED_ASST_BODY'
		);
		expect(assistant.insertedRows[0].tool_calls).toEqual([
			{
				id: '33333333-2222-4333-8444-555555555555',
				name: 'update_knowledge',
				args: '{"redacted":true}'
			}
		]);
	});
});
