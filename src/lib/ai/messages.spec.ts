import { describe, expect, it } from 'vitest';
import { buildApiMessages, type AiChatMessage } from './messages';

const now = '2026-06-25T00:00:00.000Z';

function msg(message: Partial<AiChatMessage> & Pick<AiChatMessage, 'role'>): AiChatMessage {
	return {
		...message,
		id: crypto.randomUUID(),
		content: message.content ?? '',
		createdAt: now
	};
}

describe('buildApiMessages', () => {
	it('preserves paired assistant and tool messages', () => {
		const built = buildApiMessages([
			msg({ role: 'user', content: 'Check denial 1' }),
			msg({ role: 'tool', toolCallId: 'call_1', content: 'denial result' }),
			msg({
				role: 'assistant',
				content: 'Denial 1 is open',
				toolCalls: [{ id: 'call_1', name: 'query_denials', args: '{"id":1}' }]
			})
		]);

		expect(built).toEqual([
			{ role: 'user', content: 'Check denial 1' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_1',
						type: 'function',
						function: { name: 'query_denials', arguments: '{"id":1}' }
					}
				]
			},
			{ role: 'tool', tool_call_id: 'call_1', content: 'denial result' },
			{ role: 'assistant', content: 'Denial 1 is open' }
		]);
	});

	it('drops orphan tool calls', () => {
		const built = buildApiMessages([
			msg({
				role: 'assistant',
				content: '',
				toolCalls: [{ id: 'missing', name: 'query_denials', args: '{}' }]
			})
		]);

		expect(built).toEqual([]);
	});

	it('drops orphan tool results', () => {
		const built = buildApiMessages([
			msg({ role: 'tool', toolCallId: 'orphan', content: 'result' })
		]);

		expect(built).toEqual([]);
	});

	it('maps duplicate tool names by id', () => {
		const built = buildApiMessages([
			msg({ role: 'tool', toolCallId: 'call_a', content: 'result A' }),
			msg({ role: 'tool', toolCallId: 'call_b', content: 'result B' }),
			msg({
				role: 'assistant',
				content: '',
				toolCalls: [
					{ id: 'call_a', name: 'query_denials', args: '{"q":"a"}' },
					{ id: 'call_b', name: 'query_denials', args: '{"q":"b"}' }
				]
			})
		]);

		expect(built.map((m) => (m.role === 'tool' ? m.tool_call_id : m.role))).toEqual([
			'assistant',
			'call_a',
			'call_b'
		]);
	});

	it('preserves separate tool-call rounds in one assistant turn', () => {
		const built = buildApiMessages([
			msg({ role: 'user', content: 'Do a multi-step lookup' }),
			msg({ role: 'tool', toolCallId: 'call_a', content: 'result A', round: 0 }),
			msg({ role: 'tool', toolCallId: 'call_b', content: 'result B', round: 1 }),
			msg({
				role: 'assistant',
				content: 'Final answer',
				toolCalls: [
					{ id: 'call_a', name: 'query_denials', args: '{"q":"a"}' },
					{ id: 'call_b', name: 'query_denials', args: '{"q":"b"}' }
				]
			})
		]);

		expect(built).toEqual([
			{ role: 'user', content: 'Do a multi-step lookup' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_a',
						type: 'function',
						function: { name: 'query_denials', arguments: '{"q":"a"}' }
					}
				]
			},
			{ role: 'tool', tool_call_id: 'call_a', content: 'result A' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_b',
						type: 'function',
						function: { name: 'query_denials', arguments: '{"q":"b"}' }
					}
				]
			},
			{ role: 'tool', tool_call_id: 'call_b', content: 'result B' },
			{ role: 'assistant', content: 'Final answer' }
		]);
	});

	it('reconstructs redacted write_knowledge and exact-read exchanges as short textual outcomes while keeping patient/denial tool exchanges paired', () => {
		const built = buildApiMessages([
			msg({ role: 'user', content: 'Update the Aetna SOP' }),
			msg({
				role: 'tool',
				toolCallId: 'call_pat',
				toolName: 'search_patients',
				content: JSON.stringify({ patients: [{ patient_id: 10, name: 'Jane Doe' }], count: 1 }),
				round: 0
			}),
			msg({
				role: 'tool',
				toolCallId: 'call_read',
				toolName: 'search_knowledge',
				content: JSON.stringify({
					mode: 'exact_read',
					redacted: true,
					available: true,
					page: { title: 'Aetna Appeals', slug: 'aetna-appeals', path: '/knowledge/aetna-appeals' }
				}),
				round: 0
			}),
			msg({
				role: 'tool',
				toolCallId: 'call_write',
				toolName: 'write_knowledge',
				content: JSON.stringify({
					status: 'committed',
					operation: 'update',
					title: 'Aetna Appeals',
					slug: 'aetna-appeals',
					path: '/knowledge/aetna-appeals',
					revision_no: 2,
					updated_at: '2026-12-30T10:00:00.000000Z'
				}),
				round: 1
			}),
			msg({
				role: 'assistant',
				content: 'Updated Aetna Appeals.',
				toolCalls: [
					{ id: 'call_pat', name: 'search_patients', args: '{"name":"Jane"}' },
					{ id: 'call_read', name: 'search_knowledge', args: '{"page_slug":"aetna-appeals"}' },
					{
						id: 'call_write',
						name: 'write_knowledge',
						args: '{"redacted":true,"operation":"replace","slug":"aetna-appeals"}'
					}
				]
			})
		]);

		// search_patients stays paired for server identifier inspection; redacted KB exchanges become assistant text.
		expect(built).toHaveLength(4);
		expect(built[0]).toEqual({ role: 'user', content: 'Update the Aetna SOP' });
		expect(built[1]).toEqual({
			role: 'assistant',
			content: null,
			tool_calls: [
				{
					id: 'call_pat',
					type: 'function',
					function: { name: 'search_patients', arguments: '{"name":"Jane"}' }
				}
			]
		});
		expect(built[2]).toEqual({
			role: 'tool',
			tool_call_id: 'call_pat',
			content: JSON.stringify({ patients: [{ patient_id: 10, name: 'Jane Doe' }], count: 1 })
		});
		expect(built[3].role).toBe('assistant');
		expect(String(built[3].content)).toContain('Knowledge Base page read: "Aetna Appeals"');
		expect(String(built[3].content)).toContain(
			'Knowledge Base write committed: updated "Aetna Appeals" (/knowledge/aetna-appeals)'
		);
		expect(String(built[3].content)).toContain('Updated Aetna Appeals.');
	});

	it('preserves standalone interrupted write_knowledge tool rows as safe unknown-status text', () => {
		const built = buildApiMessages([
			msg({ role: 'user', content: 'Create a guide' }),
			msg({
				role: 'tool',
				toolCallId: 'call_lost',
				toolName: 'write_knowledge',
				content: JSON.stringify({
					status: 'unknown',
					error: 'write_status_unknown',
					message: 'Write status unknown. Check the Knowledge Base before retrying.'
				})
			})
		]);

		expect(built).toEqual([
			{ role: 'user', content: 'Create a guide' },
			{
				role: 'assistant',
				content: '[Knowledge Base write status unknown. Check the Knowledge Base before retrying.]'
			}
		]);
	});

	it('pairs tool rows per turn even when an earlier turn used the same toolCallId for a redacted KB call', () => {
		const patientPayload = JSON.stringify({
			patients: [{ patient_id: 99, name: 'Elena Vance', date_of_birth: '1984-07-09' }],
			count: 1
		});
		const built = buildApiMessages([
			msg({ role: 'user', content: 'Read Aetna SOP' }),
			msg({
				role: 'tool',
				toolCallId: 'call_0',
				toolName: 'search_knowledge',
				content: JSON.stringify({
					mode: 'exact_read',
					redacted: true,
					available: true,
					page: { title: 'Aetna Appeals', slug: 'aetna-appeals', path: '/knowledge/aetna-appeals' }
				}),
				round: 0
			}),
			msg({
				role: 'assistant',
				content: 'Loaded Aetna Appeals.',
				toolCalls: [{ id: 'call_0', name: 'search_knowledge', args: '{"page_slug":"aetna-appeals"}' }]
			}),
			msg({ role: 'user', content: 'Look up Elena Vance' }),
			msg({
				role: 'tool',
				toolCallId: 'call_0',
				toolName: 'search_patients',
				content: patientPayload,
				round: 0
			}),
			msg({
				role: 'assistant',
				content: 'Found Elena Vance.',
				toolCalls: [{ id: 'call_0', name: 'search_patients', args: '{"name":"Elena"}' }]
			})
		]);

		const toolMsg = built.find((m) => m.role === 'tool');
		expect(toolMsg).toEqual({
			role: 'tool',
			tool_call_id: 'call_0',
			content: patientPayload
		});
	});

	it('preserves standalone persisted search_patients rows from a stopped/reloaded incomplete turn', () => {
		const patientPayload = JSON.stringify({
			patients: [{ patient_id: 77, name: 'Marcus Sterling', date_of_birth: '1980-03-04' }],
			count: 1
		});
		const built = buildApiMessages([
			msg({ role: 'user', content: 'Find Marcus Sterling' }),
			msg({
				role: 'tool',
				toolCallId: 'pat-stop-1',
				toolName: 'search_patients',
				content: patientPayload
			}),
			msg({ role: 'user', content: 'Now write a Knowledge Base page' })
		]);

		expect(built).toEqual([
			{ role: 'user', content: 'Find Marcus Sterling' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'pat-stop-1',
						type: 'function',
						function: { name: 'search_patients', arguments: '{}' }
					}
				]
			},
			{ role: 'tool', tool_call_id: 'pat-stop-1', content: patientPayload },
			{ role: 'user', content: 'Now write a Knowledge Base page' }
		]);
	});
});
