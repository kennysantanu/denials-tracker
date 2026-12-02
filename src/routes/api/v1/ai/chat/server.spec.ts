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
	it('logs bounded contextKeys and contextBytes instead of raw client context values', async () => {
		const insert = vi.fn().mockResolvedValue({ error: null });
		const contextPayload = {
			patientId: 42,
			pageData: {
				patientName: 'SECRET-PHI-VALUE',
				hugeBlob: 'x'.repeat(70_000)
			}
		};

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
			contextBytes: JSON.stringify(contextPayload).length,
			contextMeta: expect.objectContaining({
				sourceMessageCount: 1
			})
		});
		expect(details).not.toHaveProperty('context');
		expect(JSON.stringify(details)).not.toContain('SECRET-PHI-VALUE');
		expect(JSON.stringify(details).length).toBeLessThan(65_536);
	});
});
