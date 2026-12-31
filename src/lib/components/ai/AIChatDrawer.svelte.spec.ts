import { page } from 'vitest/browser';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render } from 'vitest-browser-svelte';
import AIChatDrawer from './AIChatDrawer.svelte';
import { generateUUID } from '$lib/utils';

const { state, mockConfirmPendingReplay, mockCancelPendingReplay } = vi.hoisted(() => {
	const state = {
		_open: false,
		_context: { route: '/dashboard' } as Record<string, unknown>,
		_chatMessages: [] as Array<{
			id: string;
			role: string;
			content: string;
			toolName?: string;
			toolCallId?: string;
			toolResult?: string;
			status?: string;
			contextSnapshot?: unknown;
			createdAt: string;
		}>,
		_chatThreads: [] as Array<{
			id: string;
			title: string;
			lastMessageAt: string;
			archivedAt: null;
			createdAt: string;
		}>,
		_chatActiveThreadId: null as string | null,
		_chatStatus: 'idle' as string,
		_chatError: null as { message: string } | null,
		_contextMeta: null as null | {
			estimatedTokens: number;
			systemPromptChars: number;
			pageContextChars: number;
			historyChars: number;
			toolSchemaChars: number;
			longThreadSummaryChars: number;
			modelContextWindow: number | null;
			pageContextTruncated: boolean;
			longThreadSummaryUsed: boolean;
			sourceMessageCount: number;
			estimatedTokensSaved: number;
		},
		_pendingReplay: null as null | {
			action: 'retry' | 'edit';
			newText: string;
			committedWrites: Array<{ title?: string; path?: string }>;
			uncertainWrites: Array<{ reason: string }>;
		}
	};
	return {
		state,
		mockConfirmPendingReplay: vi.fn(),
		mockCancelPendingReplay: vi.fn()
	};
});

vi.mock('$lib/stores/chatContext.svelte', () => ({
	getChatContext: () => state._context,
	isChatDrawerOpen: () => state._open,
	closeChatDrawer: vi.fn(() => {
		state._open = false;
	}),
	openChatDrawer: vi.fn(() => {
		state._open = true;
	}),
	toggleChatDrawer: vi.fn(() => {
		state._open = !state._open;
	}),
	setChatContext: vi.fn((c: Record<string, unknown>) => {
		state._context = c;
	}),
	updateChatContext: vi.fn((p: Record<string, unknown>) => {
		state._context = { ...state._context, ...p };
	})
}));

vi.mock('$lib/stores/chatStore.svelte', () => ({
	initChatStore: vi.fn(),
	getMessages: () => state._chatMessages,
	getThreads: () => state._chatThreads,
	getActiveThreadId: () => state._chatActiveThreadId,
	getStatus: () => state._chatStatus,
	getError: () => state._chatError,
	getContextMeta: () => state._contextMeta,
	getPendingReplayConfirmation: () => state._pendingReplay,
	confirmPendingReplay: () => mockConfirmPendingReplay(),
	cancelPendingReplay: () => mockCancelPendingReplay(),
	setKnowledgeWriteCapable: vi.fn(),
	loadThreads: vi.fn(),
	loadThread: vi.fn(),
	startNewThread: vi.fn(),
	send: vi.fn(),
	cancel: vi.fn(),
	retryLast: vi.fn(),
	editAndResubmit: vi.fn(),
	clearThread: vi.fn(),
	copyMessage: vi.fn(),
	clearError: vi.fn()
}));

function makeMsg(
	role: string,
	content: string,
	status?: string,
	extra?: Record<string, unknown>
) {
	return {
		id: generateUUID(),
		role,
		content,
		status: status ?? 'complete',
		createdAt: new Date().toISOString(),
		...extra
	};
}

describe('AIChatDrawer.svelte', () => {
	beforeEach(() => {
		state._open = false;
		state._context = { route: '/dashboard' };
		state._chatMessages = [];
		state._chatThreads = [];
		state._chatActiveThreadId = null;
		state._chatStatus = 'idle';
		state._chatError = null;
		state._contextMeta = null;
		state._pendingReplay = null;
		mockConfirmPendingReplay.mockClear();
		mockCancelPendingReplay.mockClear();
	});

	it('is not visible when drawer is closed', async () => {
		render(AIChatDrawer);
		await expect.element(page.getByText('AI Assistant')).not.toBeInTheDocument();
	});

	it('shows empty state when open with no messages', async () => {
		state._open = true;
		render(AIChatDrawer);
		await expect
			.element(page.getByText('Ask me about denials, appeals, or billing data.'))
			.toBeInTheDocument();
	});

	it('shows quick prompts when patientId is set', async () => {
		state._open = true;
		state._context = { route: '/record/1', patientId: 1 };
		render(AIChatDrawer);
		await expect
			.element(page.getByText("Summarize this patient's open denials"))
			.toBeInTheDocument();
	});

	it('context bar shows patient name when patient pageData is loaded', async () => {
		state._open = true;
		state._context = {
			route: '/record/1',
			patientId: 1,
			pageData: { patient: { first_name: 'Ada', last_name: 'Lovelace' } }
		};
		render(AIChatDrawer);
		await expect.element(page.getByText('Patient', { exact: true })).toBeInTheDocument();
		await expect.element(page.getByText('Lovelace, Ada')).toBeInTheDocument();
	});

	it('context bar shows report record count on report page', async () => {
		state._open = true;
		state._context = { route: '/report', pageData: { recordCount: 42 } };
		render(AIChatDrawer);
		await expect.element(page.getByText('Report')).toBeInTheDocument();
		await expect.element(page.getByText('42 records')).toBeInTheDocument();
	});

	it('context bar shows general context when no pageData', async () => {
		state._open = true;
		state._context = { route: '/dashboard' };
		render(AIChatDrawer);
		await expect.element(page.getByText('General context - Dashboard')).toBeInTheDocument();
	});

	it('shows context token estimate when metadata is available', async () => {
		state._open = true;
		state._contextMeta = {
			estimatedTokens: 1234,
			systemPromptChars: 100,
			pageContextChars: 50,
			historyChars: 200,
			toolSchemaChars: 300,
			longThreadSummaryChars: 0,
			modelContextWindow: null,
			pageContextTruncated: false,
			longThreadSummaryUsed: false,
			sourceMessageCount: 2,
			estimatedTokensSaved: 0
		};
		render(AIChatDrawer);
		await expect.element(page.getByText('1,234 est. tokens')).toBeInTheDocument();
	});

	it('prompts before mixing patient contexts in a populated thread', async () => {
		state._open = true;
		state._context = { route: '/record/2', patientId: 2 };
		state._chatMessages = [{ ...makeMsg('user', 'Hello'), contextSnapshot: { patientId: 1 } }];
		render(AIChatDrawer);
		await expect
			.element(page.getByText('Continue this chat with the new patient context, or start a new chat?'))
			.toBeInTheDocument();
	});

	it('renders messages when present', async () => {
		state._open = true;
		state._chatMessages = [
			makeMsg('user', 'Hello'),
			makeMsg('assistant', 'Hi there! How can I help?')
		];
		render(AIChatDrawer);
		await expect.element(page.getByText('Hello')).toBeInTheDocument();
		await expect.element(page.getByText('Hi there! How can I help?')).toBeInTheDocument();
	});

	it('renders Knowledge Base search, write with canonical link, unknown status, and legacy wiki search trace labels', async () => {
		state._open = true;
		state._chatMessages = [
			makeMsg('tool', '{"sections":[]}', 'complete', {
				toolName: 'search_knowledge',
				toolCallId: 'c1'
			}),
			makeMsg(
				'tool',
				JSON.stringify({
					status: 'committed',
					operation: 'create',
					title: 'Aetna Appeals',
					slug: 'aetna-appeals',
					path: '/knowledge/aetna-appeals',
					revision_no: 1
				}),
				'complete',
				{ toolName: 'write_knowledge', toolCallId: 'c2' }
			),
			makeMsg(
				'tool',
				JSON.stringify({
					status: 'unknown',
					error: 'write_status_unknown',
					message: 'Write status unknown. Check the Knowledge Base before retrying.'
				}),
				'error',
				{ toolName: 'write_knowledge', toolCallId: 'c3' }
			),
			makeMsg('tool', '{"sections":[]}', 'complete', {
				toolName: 'search_wiki',
				toolCallId: 'c4'
			})
		];

		render(AIChatDrawer);

		await expect.element(page.getByText('Knowledge Base search completed')).toBeInTheDocument();
		await expect.element(page.getByText('Knowledge Base write committed')).toBeInTheDocument();
		const link = page.getByRole('link', { name: 'Aetna Appeals' });
		await expect.element(link).toBeInTheDocument();
		await expect.element(link).toHaveAttribute('href', '/knowledge/aetna-appeals');
		await expect
			.element(page.getByText('Write status unknown. Check the Knowledge Base before retrying.'))
			.toBeInTheDocument();
		await expect.element(page.getByText('Wiki search completed')).toBeInTheDocument();
		await expect.element(page.getByText('search_wiki')).not.toBeInTheDocument();
	});

	it('shows confirmation dialog when resending over a committed or uncertain Knowledge Base write', async () => {
		state._open = true;
		state._pendingReplay = {
			action: 'retry',
			newText: 'Update Aetna Appeals',
			committedWrites: [{ title: 'Aetna Appeals', path: '/knowledge/aetna-appeals' }],
			uncertainWrites: [{ reason: 'Unknown status' }]
		};

		render(AIChatDrawer);

		await expect
			.element(page.getByText('Resend after Knowledge Base write?'))
			.toBeInTheDocument();
		await expect.element(page.getByText(/\/knowledge\/aetna-appeals/)).toBeInTheDocument();
		await expect.element(page.getByText(/unknown status/i)).toBeInTheDocument();

		await page.getByRole('button', { name: 'Resend anyway' }).click();
		expect(mockConfirmPendingReplay).toHaveBeenCalledTimes(1);
	});

	it('shows header action buttons', async () => {
		state._open = true;
		render(AIChatDrawer);
		await expect
			.element(page.getByRole('button', { name: 'Clear chat' }))
			.toBeInTheDocument();
		await expect.element(page.getByRole('button', { name: 'Close' })).toBeInTheDocument();
	});

	it('shows stop button when streaming', async () => {
		state._open = true;
		state._chatStatus = 'streaming';
		state._chatMessages = [makeMsg('user', 'test')];
		render(AIChatDrawer);
		await expect
			.element(page.getByRole('button', { name: 'Stop generating' }))
			.toBeInTheDocument();
	});

	it('shows error banner when error present', async () => {
		state._open = true;
		state._chatError = { message: 'Something went wrong' };
		render(AIChatDrawer);
		await expect.element(page.getByText('Something went wrong')).toBeInTheDocument();
	});
});
