import { beforeEach, describe, expect, it, vi } from 'vitest';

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
vi.mock('$lib/server/ai/chat', () => ({
	callChatStream: (...args: unknown[]) => mockCallChatStream(...args)
}));
vi.mock('$lib/server/ai/tools', () => ({
	getVisibleToolDefinitions: (...args: unknown[]) => mockGetVisibleToolDefinitions(...args),
	toolInteractionType: {}
}));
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

describe('POST /api/v1/ai/chat audit logging', () => {
	async function postChat(contextPayload: unknown) {
		const insert = vi.fn().mockResolvedValue({ error: null });
		const request = new Request('http://localhost/api/v1/ai/chat?stream=true', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'text/event-stream'
			},
			body: JSON.stringify({
				messages: [{ role: 'user', content: 'Summarize' }],
				context: contextPayload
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

		expect(response.status).toBe(200);
		// Drain the SSE stream so logStreamingInteraction runs to completion.
		await response.text();
	}

	it('logs bounded contextKeys, contextBytes, and contextPatientId instead of raw client context values', async () => {
		const contextPayload = {
			patientId: 42,
			pageData: {
				patientName: 'SECRET-PHI-VALUE',
				hugeBlob: 'x'.repeat(70_000)
			}
		};

		await postChat(contextPayload);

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

		await postChat(hostileObject);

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

		await postChat(hostileString);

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
