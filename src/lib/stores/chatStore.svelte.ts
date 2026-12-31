import { browser } from '$app/environment';
import { SvelteDate } from 'svelte/reactivity';
import { toastSuccess, toastError } from '$lib/toast';
import { getChatContext } from '$lib/stores/chatContext.svelte';
import { generateUUID } from '$lib/utils';
import { buildApiMessages } from '$lib/ai/messages';
import { parseKnowledgeWriteReceiptForDisplay } from '$lib/ai/toolRedaction';

export interface ChatThread {
	id: string;
	title: string;
	lastMessageAt: string;
	archivedAt: string | null;
	createdAt: string;
}

export interface ChatMessage {
	id: string;
	role: 'user' | 'assistant' | 'tool';
	content: string;
	reasoningContent?: string;
	toolCallId?: string;
	toolCalls?: Array<{ id: string; name: string; args: string }>;
	toolName?: string;
	toolArgs?: unknown;
	toolResult?: string;
	contextSnapshot?: unknown;
	status?: 'pending' | 'streaming' | 'complete' | 'error' | 'cancelled';
	round?: number;
	maxRounds?: number;
	createdAt: string;
}

export type StoreStatus = 'idle' | 'sending' | 'streaming' | 'error' | 'cancelled';

export interface ContextMeta {
	systemPromptChars: number;
	pageContextChars: number;
	historyChars: number;
	toolSchemaChars: number;
	longThreadSummaryChars: number;
	estimatedTokens: number;
	modelContextWindow: number | null;
	pageContextTruncated: boolean;
	longThreadSummaryUsed: boolean;
	sourceMessageCount: number;
	estimatedTokensSaved: number;
}

interface StoreError {
	message: string;
	retryAfter?: number;
}

export interface CommittedWriteSummary {
	toolCallId?: string;
	operation?: string;
	title?: string;
	path?: string;
	revisionNo?: number;
	updatedAt?: string;
}

export interface UncertainWriteSummary {
	toolCallId?: string;
	reason: string;
}

export interface WriteReplayInspection {
	committedWrites: CommittedWriteSummary[];
	uncertainWrites: UncertainWriteSummary[];
}

export interface PendingReplayConfirmation extends WriteReplayInspection {
	action: 'retry' | 'edit';
	targetMessageId?: string;
	newText: string;
}

export type ReplayResult =
	| { requiresConfirmation: true; summary: PendingReplayConfirmation }
	| { requiresConfirmation: false };

const UNKNOWN_WRITE_MESSAGE = 'Write status unknown. Check the Knowledge Base before retrying.';
const MAX_PRIOR_CONTEXT_SNAPSHOTS = 50;

// ── State ────────────────────────────────────────────────────────

let threads = $state<ChatThread[]>([]);
let activeThreadId = $state<string | null>(null);
let messages = $state<ChatMessage[]>([]);
let status = $state<StoreStatus>('idle');
let error = $state<StoreError | null>(null);
let contextMeta = $state<ContextMeta | null>(null);
let pendingReplayConfirmation = $state<PendingReplayConfirmation | null>(null);

let abortController = $state<AbortController | null>(null);
let _bc: BroadcastChannel | null = null;

// ── BroadcastChannel (lazy init) ─────────────────────────────────

function getBc(): BroadcastChannel | null {
	if (!browser) return null;
	if (!_bc) {
		try {
			_bc = new BroadcastChannel('ai-chat');
			_bc.onmessage = (ev: MessageEvent) => handleBcEvent(ev.data);
		} catch {
			// BroadcastChannel not supported
		}
	}
	return _bc;
}

function handleBcEvent(data: Record<string, unknown>) {
	switch (data.type) {
		case 'thread-created': {
			const t = data.thread as ChatThread;
			if (!threads.find((x) => x.id === t.id)) {
				threads = [t, ...threads];
			}
			break;
		}
		case 'thread-archived': {
			const tid = data.threadId as string;
			threads = threads.filter((t) => t.id !== tid);
			if (activeThreadId === tid) {
				activeThreadId = null;
				messages = [];
			}
			break;
		}
		case 'message-added': {
			const msg = data.message as ChatMessage;
			const tid = data.threadId as string;
			if (tid === activeThreadId && !messages.find((m) => m.id === msg.id)) {
				messages = [...messages, msg];
			}
			// Update thread list timestamp
			threads = threads.map((t) => (t.id === tid ? { ...t, lastMessageAt: msg.createdAt } : t));
			break;
		}
		case 'stream-started':
		case 'stream-ended':
		case 'thread-title-updated':
			break;
	}
}

function bcPost(data: Record<string, unknown>) {
	const bc = getBc();
	if (!bc) return;

	try {
		bc.postMessage(structuredClone(data));
	} catch {
		bc.postMessage(JSON.parse(JSON.stringify(data)));
	}
}

function nowIso() {
	return new SvelteDate().toISOString();
}

function plainContextSnapshot() {
	return JSON.parse(JSON.stringify($state.snapshot(getChatContext())));
}

/**
 * Extracts bounded identifier-bearing fields from earlier turns' contextSnapshot
 * values so the server can guard write_knowledge even after navigating away from
 * a patient or denial page. Never sent to the model.
 */
function buildPriorContextSnapshots(threadMessages: ChatMessage[]): Array<Record<string, unknown>> {
	const snapshots: Array<Record<string, unknown>> = [];
	const seen = new Set<string>();

	for (const msg of threadMessages) {
		const raw = msg.contextSnapshot;
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
		const rec = raw as { patientId?: unknown; pageData?: unknown };
		const compact: Record<string, unknown> = {};

		if (typeof rec.patientId === 'number' && Number.isFinite(rec.patientId)) {
			compact.patientId = rec.patientId;
		}

		if (rec.pageData && typeof rec.pageData === 'object' && !Array.isArray(rec.pageData)) {
			const pd = rec.pageData as Record<string, unknown>;
			const compactPageData: Record<string, unknown> = {};
			if (pd.patient && typeof pd.patient === 'object' && !Array.isArray(pd.patient)) {
				const p = pd.patient as Record<string, unknown>;
				compactPageData.patient = {
					...(p.id != null ? { id: p.id } : {}),
					...(typeof p.first_name === 'string' ? { first_name: p.first_name } : {}),
					...(typeof p.last_name === 'string' ? { last_name: p.last_name } : {}),
					...(typeof p.name === 'string' ? { name: p.name } : {}),
					...(typeof p.date_of_birth === 'string' ? { date_of_birth: p.date_of_birth } : {})
				};
			}
			if (Array.isArray(pd.denials)) {
				compactPageData.denials = pd.denials.slice(0, 50).map((d) => {
					if (!d || typeof d !== 'object') return {};
					const dr = d as Record<string, unknown>;
					return {
						...(dr.id != null ? { id: dr.id } : {}),
						...(dr.denial_id != null ? { denial_id: dr.denial_id } : {}),
						...(dr.patient_id != null ? { patient_id: dr.patient_id } : {}),
						...(typeof dr.patient === 'string' ? { patient: dr.patient } : {})
					};
				});
			}
			if (pd.denial && typeof pd.denial === 'object' && !Array.isArray(pd.denial)) {
				const dr = pd.denial as Record<string, unknown>;
				compactPageData.denial = {
					...(dr.id != null ? { id: dr.id } : {}),
					...(dr.denial_id != null ? { denial_id: dr.denial_id } : {}),
					...(dr.patient_id != null ? { patient_id: dr.patient_id } : {}),
					...(typeof dr.patient === 'string' ? { patient: dr.patient } : {})
				};
			}
			if (Object.keys(compactPageData).length > 0) {
				compact.pageData = compactPageData;
			}
		}

		if (Object.keys(compact).length === 0) continue;
		const key = JSON.stringify(compact);
		if (seen.has(key)) continue;
		seen.add(key);
		snapshots.push(compact);
	}

	return snapshots.slice(-MAX_PRIOR_CONTEXT_SNAPSHOTS);
}

function unknownWriteResultJson(): string {
	return JSON.stringify({
		status: 'unknown',
		error: 'write_status_unknown',
		message: UNKNOWN_WRITE_MESSAGE
	});
}

function deriveToolMessageStatus(
	toolName: string | undefined,
	rawContent: unknown
): ChatMessage['status'] {
	if (toolName !== 'write_knowledge') return 'complete';
	const receipt = parseKnowledgeWriteReceiptForDisplay(rawContent);
	if (!receipt) return 'error';
	if (receipt.status === 'committed') return 'complete';
	if (receipt.status === 'cancelled') return 'cancelled';
	return 'error';
}

/**
 * Inspects an entire message slice that would be removed by `retryLast` or
 * `editAndResubmit` for committed or uncertain Knowledge Base writes.
 */
export function inspectRangeForKnowledgeWrites(range: ChatMessage[]): WriteReplayInspection {
	const committedWrites: CommittedWriteSummary[] = [];
	const uncertainWrites: UncertainWriteSummary[] = [];
	const seenToolCallIds = new Set<string>();

	for (const msg of range) {
		if (msg.role === 'tool' && msg.toolName === 'write_knowledge') {
			if (msg.toolCallId) seenToolCallIds.add(msg.toolCallId);

			if (msg.status === 'pending') {
				uncertainWrites.push({
					toolCallId: msg.toolCallId,
					reason: 'Write was still in progress when interrupted.'
				});
				continue;
			}

			const raw = msg.content || msg.toolResult;
			if (!raw) {
				uncertainWrites.push({
					toolCallId: msg.toolCallId,
					reason: 'Missing outcome for a Knowledge Base write.'
				});
				continue;
			}

			const receipt = parseKnowledgeWriteReceiptForDisplay(raw);
			if (!receipt || receipt.status === 'unknown') {
				uncertainWrites.push({
					toolCallId: msg.toolCallId,
					reason: receipt?.message ?? UNKNOWN_WRITE_MESSAGE
				});
				continue;
			}

			if (receipt.status === 'committed') {
				committedWrites.push({
					toolCallId: msg.toolCallId,
					operation: receipt.operation,
					title: receipt.title,
					path: receipt.path,
					revisionNo: receipt.revision_no,
					updatedAt: receipt.updated_at
				});
			}
			// status 'error' | 'blocked' | 'cancelled' are confirmed non-commits.
		}
	}

	// Check for assistant messages referencing a write_knowledge tool call whose
	// tool result row is missing from the removed range (incomplete turn reloaded
	// from storage or lost before persistence).
	for (const msg of range) {
		if (msg.role === 'assistant' && Array.isArray(msg.toolCalls)) {
			for (const tc of msg.toolCalls) {
				if (tc.name === 'write_knowledge' && (!tc.id || !seenToolCallIds.has(tc.id))) {
					uncertainWrites.push({
						toolCallId: tc.id || undefined,
						reason: 'Missing saved receipt for a Knowledge Base write.'
					});
				}
			}
		}
	}

	return { committedWrites, uncertainWrites };
}

function buildPreservedOutcomeMessage(inspection: WriteReplayInspection): ChatMessage | null {
	const lines: string[] = [];

	for (const item of inspection.committedWrites) {
		const verb = item.operation === 'create' ? 'created' : 'updated';
		const target =
			item.title && item.path
				? `"${item.title}" (${item.path})`
				: (item.path ?? item.title ?? 'Knowledge Base page');
		const rev = item.revisionNo != null ? `, revision ${item.revisionNo}` : '';
		const token = item.updatedAt ? `, updated_at ${item.updatedAt}` : '';
		lines.push(
			`[Preserved outcome: Knowledge Base write already committed — ${verb} ${target}${rev}${token}.]`
		);
	}

	if (inspection.uncertainWrites.length > 0) {
		lines.push(
			'[Preserved outcome: A previous Knowledge Base write had unknown status. Check the current Knowledge Base state with search_knowledge before writing again.]'
		);
	}

	if (lines.length === 0) return null;

	return {
		id: generateUUID(),
		role: 'assistant',
		content: lines.join('\n'),
		status: 'complete',
		createdAt: nowIso()
	};
}

// ── Persistence helpers ──────────────────────────────────────────

const ACTIVE_THREAD_KEY = 'aiChatActiveThreadId';
const LEGACY_HISTORY_KEY = 'aiChatHistory';

function loadActiveThreadFromStorage(): string | null {
	if (!browser) return null;
	return localStorage.getItem(ACTIVE_THREAD_KEY);
}

function saveActiveThreadToStorage(id: string | null) {
	if (!browser) return;
	if (id) {
		localStorage.setItem(ACTIVE_THREAD_KEY, id);
	} else {
		localStorage.removeItem(ACTIVE_THREAD_KEY);
	}
}

function removeLegacyHistory() {
	if (!browser) return;
	try {
		localStorage.removeItem(LEGACY_HISTORY_KEY);
	} catch {
		// ignore
	}
}

// ── API helpers ──────────────────────────────────────────────────

class ApiError extends Error {
	retryAfter?: number;
	constructor(message: string, retryAfter?: number) {
		super(message);
		this.name = 'ApiError';
		this.retryAfter = retryAfter;
	}
}

async function apiFetch(path: string, init?: RequestInit) {
	const res = await fetch(path, init);
	if (!res.ok) {
		const body = await res.json().catch(() => null);
		const msg = body?.error ?? `Request failed (${res.status})`;
		const retryAfter =
			res.status === 429
				? parseInt(res.headers.get('Retry-After') ?? '0', 10) || undefined
				: undefined;
		throw new ApiError(msg, retryAfter);
	}
	return res.json();
}

async function persistToolMessageBestEffort(threadId: string, msg: ChatMessage) {
	try {
		await apiFetch(`/api/v1/ai/threads/${threadId}/messages`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				clientMessageId: msg.id,
				role: 'tool',
				content: msg.content,
				toolName: msg.toolName,
				toolCallId: msg.toolCallId,
				toolArgs: msg.toolArgs,
				toolResult: msg.toolResult,
				round: msg.round,
				maxRounds: msg.maxRounds
			})
		});
	} catch {
		// Best-effort persistence when finalizing an interrupted turn.
	}
}

// ── Public methods ───────────────────────────────────────────────

export function getThreads(): ChatThread[] {
	return threads;
}

export function getActiveThreadId(): string | null {
	return activeThreadId;
}

export function getMessages(): ChatMessage[] {
	return messages;
}

export function getStatus(): StoreStatus {
	return status;
}

export function getError(): StoreError | null {
	return error;
}

export function getContextMeta(): ContextMeta | null {
	return contextMeta;
}

export function getPendingReplayConfirmation(): PendingReplayConfirmation | null {
	return pendingReplayConfirmation;
}

export function cancelPendingReplay(): void {
	pendingReplayConfirmation = null;
}

export async function loadThreads() {
	error = null;
	try {
		const data = await apiFetch('/api/v1/ai/threads');
		threads = data.threads as ChatThread[];
	} catch (err) {
		error = { message: err instanceof Error ? err.message : 'Failed to load threads' };
	}
}

export async function loadThread(threadId: string) {
	error = null;
	status = 'idle';
	pendingReplayConfirmation = null;
	try {
		const data = await apiFetch(`/api/v1/ai/threads/${threadId}/messages`);
		messages = (data.messages as ChatMessage[]).map((m) => {
			if (m.role === 'tool' && m.toolName === 'write_knowledge') {
				const raw = m.content || m.toolResult;
				if (!raw) {
					const unknown = unknownWriteResultJson();
					return {
						...m,
						content: unknown,
						toolResult: unknown,
						status: 'error' as const
					};
				}
				return {
					...m,
					status: deriveToolMessageStatus(m.toolName, raw)
				};
			}
			return {
				...m,
				status: 'complete' as const
			};
		});
		activeThreadId = threadId;
		saveActiveThreadToStorage(threadId);
	} catch (err) {
		error = { message: err instanceof Error ? err.message : 'Failed to load thread' };
	}
}

export function startNewThread() {
	status = 'idle';
	error = null;
	contextMeta = null;
	pendingReplayConfirmation = null;
	messages = [];
	activeThreadId = generateUUID();
	saveActiveThreadToStorage(activeThreadId);
	removeLegacyHistory();
}

export async function send(text: string) {
	if (!text.trim() || status === 'sending' || status === 'streaming') return;

	error = null;
	pendingReplayConfirmation = null;

	// Ensure we have an active thread
	let threadId = activeThreadId;
	if (!threadId) {
		threadId = generateUUID();
		activeThreadId = threadId;
		saveActiveThreadToStorage(threadId);
	}

	const userMsgId = generateUUID();
	const contextSnapshot = plainContextSnapshot();
	const userMsg: ChatMessage = {
		id: userMsgId,
		role: 'user',
		content: text,
		contextSnapshot,
		createdAt: nowIso()
	};

	const priorContextSnapshots = buildPriorContextSnapshots(messages);

	// Optimistic append
	messages = [...messages, userMsg];
	status = 'sending';

	abortController = new AbortController();

	// requestAnimationFrame throttle (declared here for finally-block access)
	let pendingDelta = '';
	let rafId: number | null = null;
	let assistantMsgId: string | null = null;
	const pendingWriteToolMsgIds = new Set<string>();
	let receivedDoneEvent = false;

	async function markPendingWritesUnknown(markErrorBanner: boolean) {
		if (pendingWriteToolMsgIds.size === 0) return;
		const unknown = unknownWriteResultJson();
		const toPersist: ChatMessage[] = [];
		messages = messages.map((m) => {
			if (pendingWriteToolMsgIds.has(m.id)) {
				const updated: ChatMessage = {
					...m,
					content: unknown,
					toolResult: unknown,
					status: 'error'
				};
				toPersist.push(updated);
				return updated;
			}
			return m;
		});
		pendingWriteToolMsgIds.clear();
		if (markErrorBanner) {
			error = { message: UNKNOWN_WRITE_MESSAGE };
		}
		if (threadId) {
			for (const item of toPersist) {
				await persistToolMessageBestEffort(threadId, item);
			}
		}
	}

	try {
		// Persist user message
		await apiFetch(`/api/v1/ai/threads/${threadId}/messages`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				clientMessageId: userMsgId,
				role: 'user',
				content: text,
				contextSnapshot
			})
		});

		// Check if thread is new → add to switcher, broadcast
		const existingThread = threads.find((t) => t.id === threadId);
		if (!existingThread) {
			const newThread: ChatThread = {
				id: threadId!,
				title: text.slice(0, 40),
				lastMessageAt: userMsg.createdAt,
				archivedAt: null,
				createdAt: userMsg.createdAt
			};
			threads = [newThread, ...threads];
			bcPost({ type: 'thread-created', thread: newThread });
		}

		bcPost({ type: 'message-added', threadId, message: userMsg });

		// ── Streaming call ──────────────────────────────────────

		const apiMessages = buildApiMessages(messages);

		const res = await fetch('/api/v1/ai/chat?stream=true', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			signal: abortController.signal,
			body: JSON.stringify({
				messages: apiMessages,
				context: {
					patientId: getChatContext().patientId,
					pageData: getChatContext().pageData
				},
				...(priorContextSnapshots.length > 0 ? { contextSnapshots: priorContextSnapshots } : {})
			})
		});

		if (!res.ok) {
			const errBody = await res.json().catch(() => null);
			const msg = errBody?.error ?? `Request failed (${res.status})`;
			const retryAfter =
				res.status === 429
					? parseInt(res.headers.get('Retry-After') ?? '0', 10) || undefined
					: undefined;
			throw new ApiError(msg, retryAfter);
		}

		// Create placeholder assistant message
		assistantMsgId = generateUUID();
		const currentAssistantId = assistantMsgId;
		const assistantMsg: ChatMessage = {
			id: currentAssistantId,
			role: 'assistant',
			content: '',
			createdAt: nowIso(),
			status: 'pending'
		};

		// Insert placeholder after the last user message
		const userMsgIdx = messages.findIndex((m) => m.id === userMsgId);
		messages = [
			...messages.slice(0, userMsgIdx + 1),
			assistantMsg,
			...messages.slice(userMsgIdx + 1)
		];
		status = 'streaming';

		bcPost({ type: 'stream-started', threadId, messageId: currentAssistantId });

		// Parse SSE stream
		const reader = res.body!.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		let currentRound = 0;
		let maxRounds = 5;
		const currentTurnToolCalls: Array<{ id: string; name: string; args: string }> = [];

		function flushDelta() {
			if (pendingDelta) {
				const idx = messages.findIndex((m) => m.id === currentAssistantId);
				if (idx !== -1) {
					const updated = {
						...messages[idx],
						content: messages[idx].content + pendingDelta,
						status: 'streaming' as const
					};
					messages = [...messages.slice(0, idx), updated, ...messages.slice(idx + 1)];
				}
				pendingDelta = '';
			}
			rafId = null;
		}

		function scheduleFlush() {
			if (rafId === null && browser && typeof requestAnimationFrame === 'function') {
				rafId = requestAnimationFrame(() => flushDelta());
			} else if (!browser || typeof requestAnimationFrame !== 'function') {
				flushDelta();
			}
		}

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			buffer += decoder.decode(value, { stream: true });

			// Split into complete SSE events (separated by \n\n)
			const parts = buffer.split('\n\n');
			buffer = parts.pop() ?? '';

			for (const part of parts) {
				if (!part.trim()) continue;

				// Parse event type and data
				const eventMatch = part.match(/^event: (.+)$/m);
				const dataMatch = part.match(/^data: (.+)$/m);
				if (!eventMatch || !dataMatch) continue;

				const eventType = eventMatch[1];
				let payload: Record<string, unknown>;
				try {
					payload = JSON.parse(dataMatch[1]);
				} catch {
					continue;
				}

				switch (eventType) {
					case 'reasoning_delta': {
						const ridx = messages.findIndex((m) => m.id === currentAssistantId);
						if (ridx !== -1) {
							const updated = {
								...messages[ridx],
								reasoningContent:
									(messages[ridx].reasoningContent ?? '') + ((payload.reasoning as string) ?? '')
							};
							messages = [...messages.slice(0, ridx), updated, ...messages.slice(ridx + 1)];
						}
						break;
					}
					case 'delta': {
						pendingDelta += (payload.content as string) ?? '';
						scheduleFlush();
						break;
					}
					case 'tool_call_start': {
						flushDelta();
						const rawId = typeof payload.id === 'string' ? payload.id.trim() : '';
						const toolCallId = rawId || generateUUID();
						const toolName = payload.name as string;
						const toolArgs = (payload.args as string) ?? '';
						currentTurnToolCalls.push({ id: toolCallId, name: toolName, args: toolArgs });
						const tcMsgId = generateUUID();
						const tcMsg: ChatMessage = {
							id: tcMsgId,
							role: 'tool',
							content: '',
							toolCallId,
							toolName,
							toolArgs,
							createdAt: nowIso(),
							status: 'pending',
							round: currentRound,
							maxRounds
						};
						if (toolName === 'write_knowledge') {
							pendingWriteToolMsgIds.add(tcMsgId);
						}
						// Insert tool message before assistant placeholder
						const aidx = messages.findIndex((m) => m.id === currentAssistantId);
						messages = [...messages.slice(0, aidx), tcMsg, ...messages.slice(aidx)];
						break;
					}
					case 'tool_call_result': {
						flushDelta();
						const toolCallId = payload.id as string;
						const resultStr = (payload.result as string) ?? '';
						const completedTool = messages.find(
							(m) => m.role === 'tool' && m.toolCallId === toolCallId
						);
						const nextToolStatus = deriveToolMessageStatus(completedTool?.toolName, resultStr);
						if (completedTool) {
							pendingWriteToolMsgIds.delete(completedTool.id);
						}
						messages = messages.map((m) => {
							if (m.role === 'tool' && m.toolCallId === toolCallId) {
								return {
									...m,
									content: resultStr,
									toolResult: resultStr,
									status: nextToolStatus
								};
							}
							return m;
						});
						if (completedTool) {
							const persistedTool: ChatMessage = {
								...completedTool,
								content: resultStr,
								toolResult: resultStr,
								status: nextToolStatus
							};
							await apiFetch(`/api/v1/ai/threads/${threadId}/messages`, {
								method: 'POST',
								headers: { 'Content-Type': 'application/json' },
								body: JSON.stringify({
									clientMessageId: persistedTool.id,
									role: 'tool',
									content: persistedTool.content,
									toolName: persistedTool.toolName,
									toolCallId: persistedTool.toolCallId,
									toolArgs: persistedTool.toolArgs,
									toolResult: persistedTool.toolResult,
									round: persistedTool.round,
									maxRounds: persistedTool.maxRounds
								})
							});
						}
						break;
					}
					case 'context_meta': {
						contextMeta = payload.contextMeta as ContextMeta;
						break;
					}
					case 'done': {
						receivedDoneEvent = true;
						flushDelta();
						await markPendingWritesUnknown(false);
						const idx = messages.findIndex((m) => m.id === currentAssistantId);
						if (idx !== -1) {
							const finalContent = (payload.content as string) ?? messages[idx].content;
							const updated: ChatMessage = {
								...messages[idx],
								content: finalContent,
								toolCalls: currentTurnToolCalls,
								status: 'complete' as const
							};
							messages = [...messages.slice(0, idx), updated, ...messages.slice(idx + 1)];

							// Persist assistant message
							await apiFetch(`/api/v1/ai/threads/${threadId}/messages`, {
								method: 'POST',
								headers: { 'Content-Type': 'application/json' },
								body: JSON.stringify({
									clientMessageId: currentAssistantId,
									role: 'assistant',
									content: finalContent,
									toolCalls: currentTurnToolCalls
								})
							});

							bcPost({ type: 'message-added', threadId, message: updated });
						}
						status = 'idle';
						break;
					}
					case 'error': {
						flushDelta();
						await markPendingWritesUnknown(false);
						error = { message: (payload.message as string) ?? 'AI stream failed' };
						status = 'error';
						// Mark assistant message as error while preserving any confirmed tool receipts
						const eidx = messages.findIndex((m) => m.id === currentAssistantId);
						if (eidx !== -1) {
							const errMsg: ChatMessage = {
								...messages[eidx],
								toolCalls: currentTurnToolCalls.length > 0 ? currentTurnToolCalls : undefined,
								status: 'error' as const
							};
							messages = [...messages.slice(0, eidx), errMsg, ...messages.slice(eidx + 1)];
						}
						break;
					}
					case 'round':
						currentRound = (payload.round as number) ?? 0;
						maxRounds = (payload.max as number) ?? 5;
						break;
				}
			}
		}

		// Flush any remaining delta
		flushDelta();

		// Handle stream EOF without done/error (e.g. abrupt server/network drop)
		if (!receivedDoneEvent && status === 'streaming') {
			const hadPendingWrites = pendingWriteToolMsgIds.size > 0;
			await markPendingWritesUnknown(hadPendingWrites);
			const idx = messages.findIndex((m) => m.id === currentAssistantId);
			if (idx !== -1) {
				const updated: ChatMessage = {
					...messages[idx],
					toolCalls: currentTurnToolCalls.length > 0 ? currentTurnToolCalls : undefined,
					status: 'error'
				};
				messages = [...messages.slice(0, idx), updated, ...messages.slice(idx + 1)];
			}
			if (!error) {
				error = {
					message: hadPendingWrites
						? UNKNOWN_WRITE_MESSAGE
						: 'Connection lost before the response finished.'
				};
			}
			status = 'error';
		}

		bcPost({ type: 'stream-ended', threadId, messageId: currentAssistantId });
	} catch (err) {
		if (
			(err instanceof DOMException && err.name === 'AbortError') ||
			(err instanceof Error && err.name === 'AbortError')
		) {
			const hadPendingWrites = pendingWriteToolMsgIds.size > 0;
			await markPendingWritesUnknown(hadPendingWrites);
			if (assistantMsgId) {
				const aidx = messages.findIndex((m) => m.id === assistantMsgId);
				if (aidx !== -1) {
					messages = [
						...messages.slice(0, aidx),
						{ ...messages[aidx], status: 'cancelled' as const },
						...messages.slice(aidx + 1)
					];
				}
			}
			status = 'cancelled';
			return;
		}
		const hadPendingWrites = pendingWriteToolMsgIds.size > 0;
		await markPendingWritesUnknown(hadPendingWrites);
		if (err instanceof ApiError) {
			error = { message: hadPendingWrites ? UNKNOWN_WRITE_MESSAGE : err.message, retryAfter: err.retryAfter };
		} else {
			error = {
				message: hadPendingWrites
					? UNKNOWN_WRITE_MESSAGE
					: err instanceof Error
						? err.message
						: 'An error occurred'
			};
		}
		status = 'error';
	} finally {
		if (rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(rafId);
			rafId = null;
		}
		abortController = null;
	}
}

export function cancel() {
	abortController?.abort();
	// Status is updated by the AbortError handler in send()
}

export async function retryLast(options?: { confirmed?: boolean }): Promise<ReplayResult> {
	if (status === 'sending' || status === 'streaming') return { requiresConfirmation: false };

	// Find last user message
	const lastUserIdx = findLastIndex(messages, (m) => m.role === 'user');
	if (lastUserIdx === -1) return { requiresConfirmation: false };

	const lastUserMsg = messages[lastUserIdx];
	const removedRange = messages.slice(lastUserIdx);
	const inspection = inspectRangeForKnowledgeWrites(removedRange);

	if (
		(inspection.committedWrites.length > 0 || inspection.uncertainWrites.length > 0) &&
		!options?.confirmed
	) {
		const summary: PendingReplayConfirmation = {
			action: 'retry',
			newText: lastUserMsg.content,
			...inspection
		};
		pendingReplayConfirmation = summary;
		return { requiresConfirmation: true, summary };
	}

	const preserved = buildPreservedOutcomeMessage(inspection);
	const prefix = messages.slice(0, lastUserIdx);
	messages = preserved ? [...prefix, preserved] : prefix;
	error = null;
	status = 'idle';
	pendingReplayConfirmation = null;

	// Re-send as a new logical operation
	await send(lastUserMsg.content);
	return { requiresConfirmation: false };
}

export async function editAndResubmit(
	messageId: string,
	newText: string,
	options?: { confirmed?: boolean }
): Promise<ReplayResult> {
	if (status === 'sending' || status === 'streaming') return { requiresConfirmation: false };

	const idx = messages.findIndex((m) => m.id === messageId);
	if (idx === -1) return { requiresConfirmation: false };

	const removedRange = messages.slice(idx);
	const inspection = inspectRangeForKnowledgeWrites(removedRange);

	if (
		(inspection.committedWrites.length > 0 || inspection.uncertainWrites.length > 0) &&
		!options?.confirmed
	) {
		const summary: PendingReplayConfirmation = {
			action: 'edit',
			targetMessageId: messageId,
			newText,
			...inspection
		};
		pendingReplayConfirmation = summary;
		return { requiresConfirmation: true, summary };
	}

	const preserved = buildPreservedOutcomeMessage(inspection);
	const prefix = messages.slice(0, idx);
	messages = preserved ? [...prefix, preserved] : prefix;
	error = null;
	status = 'idle';
	pendingReplayConfirmation = null;

	// Send new text as a new logical operation
	await send(newText);
	return { requiresConfirmation: false };
}

export async function confirmPendingReplay(): Promise<void> {
	const pending = pendingReplayConfirmation;
	if (!pending) return;
	pendingReplayConfirmation = null;
	if (pending.action === 'retry') {
		await retryLast({ confirmed: true });
	} else if (pending.targetMessageId) {
		await editAndResubmit(pending.targetMessageId, pending.newText, { confirmed: true });
	}
}

export async function clearThread() {
	const threadId = activeThreadId;
	if (!threadId) {
		startNewThread();
		return;
	}

	try {
		await apiFetch(`/api/v1/ai/threads/${threadId}/archive`, { method: 'POST' });
	} catch {
		// Best-effort archive
	}

	threads = threads.filter((t) => t.id !== threadId);
	bcPost({ type: 'thread-archived', threadId });

	startNewThread();
}

export async function copyMessage(messageId: string) {
	const msg = messages.find((m) => m.id === messageId);
	if (!msg) return;

	try {
		await navigator.clipboard.writeText(msg.content);
		toastSuccess('Copied');
	} catch {
		toastError('Copy failed');
	}
}

export function clearError() {
	error = null;
}

// ── Initialization ────────────────────────────────────────────────

export function initChatStore() {
	if (!browser) return;

	removeLegacyHistory();

	const savedThreadId = loadActiveThreadFromStorage();
	if (savedThreadId) {
		activeThreadId = savedThreadId;
		// Load threads in background; if active thread is in the list, auto-load
		loadThreads().then(() => {
			const found = threads.find((t) => t.id === savedThreadId);
			if (found) {
				loadThread(savedThreadId!);
			} else {
				// Active thread was archived or pruned
				activeThreadId = null;
				messages = [];
				saveActiveThreadToStorage(null);
			}
		});
	} else {
		loadThreads();
	}
}

// ── Helpers ───────────────────────────────────────────────────────

function findLastIndex<T>(arr: T[], predicate: (item: T) => boolean): number {
	for (let i = arr.length - 1; i >= 0; i--) {
		if (predicate(arr[i])) return i;
	}
	return -1;
}
