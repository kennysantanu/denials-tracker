import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { isAIConfigured } from '$lib/server/ai/client';
import {
	callChatStream,
	collectSubmittedToolCallIds,
	type StreamEvent,
	type ToolCallLog
} from '$lib/server/ai/chat';
import {
	createKnowledgeTurnState,
	getVisibleToolDefinitions,
	toolInteractionType,
	type ToolContext
} from '$lib/server/ai/tools';
import { TurnKnowledgeIdentifierTracker } from '$lib/server/ai/knowledgeIdentifiers';
import { logAudit } from '$lib/server/audit';
import { buildEventContext, type EventContext } from '$lib/server/auditContext';
import { getSystemPreference } from '$lib/server/db/preferences';
import { requirePermission, loadEffectivePermissions } from '$lib/server/authz';
import {
	DEFAULT_SYSTEM_PROMPT,
	buildPageContextSnippet,
	buildSystemPrompt
} from '$lib/server/ai/systemPrompt';
import { prepareLongThreadMessages } from '$lib/server/ai/longThread';
import { estimateChars } from '$lib/ai/messages';
import type {
	ChatCompletionMessageParam,
	ChatCompletionTool
} from 'openai/resources/chat/completions';

const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

interface ContextMeta {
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
	knowledgeWriteEnabled?: boolean;
}

type ContextMetaEvent = StreamEvent & { type: 'context_meta'; contextMeta: ContextMeta };

function checkRateLimit(userId: string): { allowed: boolean; retryAfter?: number } {
	const now = Date.now();
	const entry = rateLimitMap.get(userId);

	if (!entry || now >= entry.resetAt) {
		rateLimitMap.set(userId, { count: 1, resetAt: now + RATE_WINDOW_MS });
		return { allowed: true };
	}

	if (entry.count >= RATE_LIMIT) {
		const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
		return { allowed: false, retryAfter };
	}

	entry.count++;
	return { allowed: true };
}

if (typeof process !== 'undefined' && process.versions?.node) {
	setInterval(() => {
		const now = Date.now();
		for (const [key, val] of rateLimitMap) {
			if (now >= val.resetAt) rateLimitMap.delete(key);
		}
	}, 5 * 60_000);
}

function inferContextWindow(model: string): number | null {
	const lower = model.toLowerCase();
	if (lower.includes('128k')) return 128_000;
	if (lower.includes('32k')) return 32_000;
	if (lower.includes('16k')) return 16_000;
	if (lower.includes('8k')) return 8_000;
	return null;
}

function isContextLengthError(err: unknown): boolean {
	const message = err instanceof Error ? err.message : String(err);
	return /context|token|maximum|too large|too long|length/i.test(message);
}

const ALLOWED_CONTEXT_KEYS = ['patientId', 'pageData'] as const;

async function logStreamingInteraction(input: {
	locals: App.Locals;
	userId: string;
	eventContext: EventContext;
	messages: ChatCompletionMessageParam[];
	contextData: unknown;
	finalContent: string;
	finalToolCalls: ToolCallLog[] | undefined;
	observedToolNames: string[];
	writeAttempted: boolean;
	outcome: 'completed' | 'error' | 'cancelled';
	finalDurationMs: number;
	finalModel: string;
	fallbackModel: string;
	contextMeta: ContextMeta;
}) {
	const {
		locals,
		userId,
		eventContext,
		messages,
		contextData,
		finalContent,
		finalToolCalls,
		observedToolNames,
		writeAttempted,
		outcome,
		finalDurationMs,
		finalModel,
		fallbackModel,
		contextMeta
	} = input;

	const contextRecord =
		contextData !== null && typeof contextData === 'object' && !Array.isArray(contextData)
			? (contextData as Record<string, unknown>)
			: null;
	const contextKeys = ALLOWED_CONTEXT_KEYS.filter(
		(key) => contextRecord !== null && Object.hasOwn(contextRecord, key)
	);
	const contextBytes = new TextEncoder().encode(JSON.stringify(contextData ?? {}) ?? '').length;
	const contextPatientId =
		contextRecord !== null &&
		typeof contextRecord.patientId === 'number' &&
		Number.isFinite(contextRecord.patientId)
			? contextRecord.patientId
			: undefined;

	const toolNames =
		finalToolCalls && finalToolCalls.length > 0
			? finalToolCalls.map((t) => t.name)
			: observedToolNames;

	logAudit(eventContext, 'ai_chat', 'ai_interaction', null, {
		messageCount: messages.length,
		toolCalls: toolNames,
		contextKeys,
		contextBytes,
		...(contextPatientId !== undefined ? { contextPatientId } : {}),
		contextMeta
	});

	const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user');
	const interactionType = writeAttempted
		? 'knowledge_write_tool'
		: toolNames.length > 0
			? (toolInteractionType[toolNames[0]] ?? 'chat')
			: 'chat';
	const toolName = writeAttempted ? 'write_knowledge' : (toolNames[0] ?? null);
	const promptSummary = writeAttempted
		? null
		: typeof lastUserMessage?.content === 'string'
			? lastUserMessage.content.slice(0, 500)
			: null;
	const responseSummary = writeAttempted ? null : finalContent.slice(0, 500) || null;

	try {
		const { error: insertError } = await locals.supabase.from('ai_interactions').insert({
			user_id: userId,
			denial_id: null,
			interaction_type: interactionType,
			tool_name: toolName,
			prompt_summary: promptSummary,
			response_summary: responseSummary,
			model_used: finalModel || fallbackModel || null,
			tokens_used: contextMeta.estimatedTokens,
			duration_ms: finalDurationMs
		});
		if (insertError) {
			console.error('[ai/chat] Failed to log ai_interactions:', {
				code: insertError.code ?? 'unknown',
				interactionType,
				outcome
			});
		}
	} catch (err) {
		console.error('[ai/chat] Exception logging ai_interactions:', {
			name: err instanceof Error ? err.name : 'Error',
			interactionType,
			outcome
		});
	}
}

export const POST: RequestHandler = async (event) => {
	const { request, locals, url } = event;
	const user = await locals.getUser();
	if (!user) error(401, 'Unauthorized');
	const userId = user.id;

	await requirePermission(event, 'ai.chat', { resourceType: 'ai_interaction' });

	const configured = await isAIConfigured(locals.supabase);
	if (!configured) {
		error(
			503,
			'AI is not configured. An administrator must set the AI Base URL and Model Name in Settings > Admin > Preferences.'
		);
	}

	const rateCheck = checkRateLimit(user.id);
	if (!rateCheck.allowed) {
		return json(
			{ error: 'Rate limit exceeded. Please try again later.' },
			{
				status: 429,
				headers: { 'Retry-After': String(rateCheck.retryAfter ?? 60) }
			}
		);
	}

	const wantsStream =
		url.searchParams.get('stream') === 'true' ||
		request.headers.get('Accept') === 'text/event-stream';
	if (!wantsStream) {
		return json(
			{
				error:
					'Streaming is required. Use ?stream=true and accept server-sent events from this endpoint.'
			},
			{ status: 501 }
		);
	}

	const body = await request.json();
	const messages: ChatCompletionMessageParam[] = body.messages;
	const contextData: unknown = body.context ?? {};
	const contextSnapshots: unknown = body.contextSnapshots;
	const contextSnapshotsTruncated = body.contextSnapshotsTruncated === true;
	const contextRecord =
		contextData !== null && typeof contextData === 'object' && !Array.isArray(contextData)
			? (contextData as { patientId?: unknown; pageData?: unknown })
			: null;
	const contextPatientId =
		typeof contextRecord?.patientId === 'number' && Number.isFinite(contextRecord.patientId)
			? contextRecord.patientId
			: undefined;
	const contextPageData =
		contextRecord?.pageData !== null &&
		typeof contextRecord?.pageData === 'object' &&
		!Array.isArray(contextRecord?.pageData)
			? (contextRecord.pageData as Record<string, unknown>)
			: undefined;

	if (!Array.isArray(messages) || messages.length === 0) {
		error(400, 'Messages array is required');
	}

	// Build the request-local identifier tracker BEFORE prepareLongThreadMessages.
	// contextSnapshots is used only for comparison here and never reaches the model.
	const identifierTracker = new TurnKnowledgeIdentifierTracker();
	identifierTracker.collectFromPageContext({
		patientId: contextPatientId,
		pageData: contextPageData
	});
	identifierTracker.collectFromSubmittedMessages(messages);
	identifierTracker.collectFromContextSnapshots(contextSnapshots, {
		truncated: contextSnapshotsTruncated
	});

	const usedToolCallIds = collectSubmittedToolCallIds(messages);
	const turnState = createKnowledgeTurnState(identifierTracker);
	const turnAbortController = new AbortController();
	const onRequestAbort = () => turnAbortController.abort();
	if (request.signal.aborted) {
		turnAbortController.abort();
	} else {
		request.signal.addEventListener('abort', onRequestAbort, { once: true });
	}

	const effective = await loadEffectivePermissions(event);
	const eventContext = buildEventContext(locals, user.id);
	const toolContext: ToolContext = {
		supabase: locals.supabase,
		userId: user.id,
		patientId: contextPatientId,
		eventContext,
		requestEvent: event,
		abortSignal: turnAbortController.signal,
		turnState
	};
	// Expose only tools whose composite permission requirements are explicitly
	// satisfied right now. The executor re-checks immediately before running.
	const allowedTools: ChatCompletionTool[] = await getVisibleToolDefinitions(
		toolContext,
		effective
	);
	const knowledgeWriteEnabled = allowedTools.some(
		(tool) => tool.type === 'function' && tool.function.name === 'write_knowledge'
	);

	const promptResult = await getSystemPreference(locals.supabase, 'ai_chat_system_prompt');
	const modelResult = await getSystemPreference(locals.supabase, 'ai_model_name');
	const basePrompt = promptResult.data?.value?.trim() || DEFAULT_SYSTEM_PROMPT;
	const modelName = modelResult.data?.value?.trim() || 'configured';
	const modelContextWindow = inferContextWindow(modelName);
	const pageContext = buildPageContextSnippet(contextPageData);

	const initialPrompt = buildSystemPrompt({
		base: basePrompt,
		runtime: { model: modelName, role: 'user', timezone: 'America/Los_Angeles' },
		pageContext: pageContext.text
	});

	function createAttempt(forceSummary = false) {
		const longThread = prepareLongThreadMessages(
			messages,
			modelContextWindow,
			initialPrompt.length,
			{ forceSummary }
		);
		const systemPrompt = buildSystemPrompt({
			base: basePrompt,
			runtime: { model: modelName, role: 'user', timezone: 'America/Los_Angeles' },
			pageContext: pageContext.text,
			longThreadSummary: longThread.summary
		});
		const systemMessages: ChatCompletionMessageParam[] = [
			{ role: 'system', content: systemPrompt }
		];
		const fullMessages: ChatCompletionMessageParam[] = [...systemMessages, ...longThread.messages];
		const toolSchemaChars = JSON.stringify(allowedTools).length;
		const historyChars = estimateChars(longThread.messages);
		const contextMeta: ContextMeta = {
			systemPromptChars: systemPrompt.length,
			pageContextChars: pageContext.chars,
			historyChars,
			toolSchemaChars,
			longThreadSummaryChars: longThread.summaryChars,
			estimatedTokens: Math.ceil((systemPrompt.length + historyChars + toolSchemaChars) / 4),
			modelContextWindow,
			pageContextTruncated: pageContext.truncated,
			longThreadSummaryUsed: longThread.used,
			sourceMessageCount: longThread.sourceMessageCount,
			estimatedTokensSaved: longThread.estimatedTokensSaved,
			knowledgeWriteEnabled
		};

		return {
			contextMeta,
			stream: callChatStream(locals.supabase, fullMessages, allowedTools, toolContext, {
				abortSignal: turnAbortController.signal,
				usedToolCallIds,
				onWriteAttempt: () => {
					turnState.writeAttempted = true;
				}
			}),
			usedSummary: longThread.used
		};
	}

	const turnStartedAt = Date.now();
	let finalContent = '';
	let finalToolCalls: ToolCallLog[] | undefined;
	let finalDurationMs = 0;
	let finalModel = '';
	let latestContextMeta: ContextMeta | null = null;
	const observedToolNames: string[] = [];
	let finalized = false;

	async function finalizeOnce(outcome: 'completed' | 'error' | 'cancelled') {
		if (finalized) return;
		if (outcome !== 'completed' && !turnState.writeAttempted) return;
		finalized = true;

		const meta: ContextMeta = latestContextMeta ?? {
			systemPromptChars: initialPrompt.length,
			pageContextChars: pageContext.chars,
			historyChars: estimateChars(messages),
			toolSchemaChars: JSON.stringify(allowedTools).length,
			longThreadSummaryChars: 0,
			estimatedTokens: Math.ceil((initialPrompt.length + estimateChars(messages)) / 4),
			modelContextWindow,
			pageContextTruncated: pageContext.truncated,
			longThreadSummaryUsed: false,
			sourceMessageCount: messages.length,
			estimatedTokensSaved: 0
		};

		await logStreamingInteraction({
			locals,
			userId,
			eventContext,
			messages,
			contextData,
			finalContent,
			finalToolCalls,
			observedToolNames,
			writeAttempted: turnState.writeAttempted,
			outcome,
			finalDurationMs: finalDurationMs || Math.max(0, Date.now() - turnStartedAt),
			finalModel,
			fallbackModel: modelName,
			contextMeta: meta
		});
	}

	let streamClosed = false;

	const responseBody = new ReadableStream({
		async start(controller) {
			const encoder = new TextEncoder();

			function safeEnqueue(chunk: string) {
				if (streamClosed || turnAbortController.signal.aborted) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					streamClosed = true;
				}
			}

			function safeClose() {
				if (streamClosed) return;
				streamClosed = true;
				try {
					controller.close();
				} catch {
					// Already closed or cancelled.
				}
			}

			function sse(ev: StreamEvent | ContextMetaEvent) {
				const data = JSON.stringify(ev);
				safeEnqueue(`event: ${ev.type}\ndata: ${data}\n\n`);
			}

			async function runAttempt(attempt: ReturnType<typeof createAttempt>) {
				let contextMetaSent = false;
				latestContextMeta = attempt.contextMeta;

				for await (const ev of attempt.stream) {
					if (!contextMetaSent) {
						sse({ type: 'context_meta', contextMeta: attempt.contextMeta } as ContextMetaEvent);
						contextMetaSent = true;
					}
					if (ev.type === 'tool_call_start' && ev.name) {
						observedToolNames.push(ev.name);
						if (ev.name === 'write_knowledge') {
							turnState.writeAttempted = true;
						}
					}
					sse(ev);
					if (ev.type === 'done') {
						finalContent = ev.content ?? '';
						finalToolCalls = ev.toolCalls;
						finalDurationMs = ev.durationMs ?? 0;
						finalModel = ev.model ?? '';
					}
				}
				if (!contextMetaSent) {
					sse({ type: 'context_meta', contextMeta: attempt.contextMeta } as ContextMetaEvent);
				}
				return attempt.contextMeta;
			}

			try {
				let attempt = createAttempt();
				try {
					latestContextMeta = await runAttempt(attempt);
				} catch (err) {
					// Never replay with summarized context once a write attempt has begun
					// or if the request has been aborted.
					if (
						turnState.writeAttempted ||
						turnAbortController.signal.aborted ||
						attempt.usedSummary ||
						!isContextLengthError(err)
					) {
						throw err;
					}
					attempt = createAttempt(true);
					latestContextMeta = await runAttempt(attempt);
				}

				if (turnAbortController.signal.aborted) {
					await finalizeOnce('cancelled');
				} else {
					await finalizeOnce('completed');
				}
				safeClose();
			} catch (err) {
				if (turnAbortController.signal.aborted) {
					await finalizeOnce('cancelled');
					safeClose();
					return;
				}
				const safeMessage = turnState.writeAttempted
					? 'AI stream interrupted during a Knowledge Base write turn. Check the Knowledge Base before retrying.'
					: err instanceof Error
						? err.message
						: 'AI stream failed';
				if (turnState.writeAttempted) {
					console.error('[ai/chat] Stream error during Knowledge Base write turn:', {
						name: err instanceof Error ? err.name : 'Error'
					});
				} else {
					console.error('[ai/chat] Stream error:', safeMessage);
				}
				await finalizeOnce('error');
				const errorEvent: StreamEvent = { type: 'error', message: safeMessage };
				safeEnqueue(`event: error\ndata: ${JSON.stringify(errorEvent)}\n\n`);
				safeClose();
			} finally {
				request.signal.removeEventListener('abort', onRequestAbort);
			}
		},
		async cancel() {
			streamClosed = true;
			turnAbortController.abort();
			request.signal.removeEventListener('abort', onRequestAbort);
			await finalizeOnce('cancelled');
		}
	});

	return new Response(responseBody, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache',
			Connection: 'keep-alive'
		}
	});
};
