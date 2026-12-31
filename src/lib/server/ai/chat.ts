import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase';
import type {
	ChatCompletionMessageParam,
	ChatCompletionTool
} from 'openai/resources/chat/completions';
import {
	sanitizeToolArgsForDisplay,
	sanitizeToolResultForDisplay
} from '$lib/ai/toolRedaction';
import { getOpenAIClient } from './client';
import { createKnowledgeTurnState, executeToolCall, type ToolContext } from './tools';

const MAX_TOOL_ROUNDS = 5;
const TOOL_RESULT_CONTINUATION =
	'Use the tool results above to continue answering the original user request. If more information is required, call another allowed tool.';

export interface ToolCallLog {
	id: string;
	name: string;
	args: Record<string, unknown>;
	argsText: string;
	result: string;
}

export interface StreamEvent {
	type:
		| 'delta'
		| 'reasoning_delta'
		| 'tool_call_start'
		| 'tool_call_result'
		| 'round'
		| 'context_meta'
		| 'done'
		| 'error';
	content?: string;
	reasoning?: string;
	id?: string;
	name?: string;
	args?: string;
	result?: string;
	round?: number;
	max?: number;
	durationMs?: number;
	tokensUsed?: number;
	model?: string;
	toolCalls?: ToolCallLog[];
	contextMeta?: unknown;
	message?: string;
}

export interface CallChatStreamOptions {
	abortSignal?: AbortSignal;
	/** Tool-call IDs already present in submitted history (collected before summarization). */
	existingToolCallIds?: Iterable<string>;
	/** Shared mutable set of used tool-call IDs reused across summary-retry attempts. */
	usedToolCallIds?: Set<string>;
	/** Called immediately when write_knowledge is encountered, before validation or dispatch. */
	onWriteAttempt?: () => void;
}

/**
 * Extracts all non-empty tool-call IDs from submitted OpenAI chat messages.
 */
export function collectSubmittedToolCallIds(
	messages: readonly ChatCompletionMessageParam[]
): Set<string> {
	const ids = new Set<string>();
	for (const message of messages) {
		if (!message) continue;
		if (message.role === 'assistant' && 'tool_calls' in message && Array.isArray(message.tool_calls)) {
			for (const tc of message.tool_calls) {
				if (typeof tc?.id === 'string' && tc.id.trim().length > 0) {
					ids.add(tc.id.trim());
				}
			}
		} else if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
			const trimmed = message.tool_call_id.trim();
			if (trimmed.length > 0) ids.add(trimmed);
		}
	}
	return ids;
}

/**
 * Always assigns a fresh server UUID that has not appeared in `usedIds`,
 * guaranteeing collision-proof tool-call identity across turns, rounds,
 * redacted KB history, and summary-retry attempts.
 */
export function normalizeToolCallId(_rawId: string | undefined, usedIds: Set<string>): string {
	let normalized = randomUUID();
	while (usedIds.has(normalized)) {
		normalized = randomUUID();
	}
	usedIds.add(normalized);
	return normalized;
}

function isAbortError(err: unknown): boolean {
	if (!err || typeof err !== 'object') return false;
	const rec = err as { name?: unknown; code?: unknown };
	return rec.name === 'AbortError' || rec.name === 'APIUserAbortError' || rec.code === 'ABORT_ERR';
}

/**
 * Streaming chat loop. Returns an async generator that yields StreamEvent
 * objects as the model responds. Normalizes tool-call IDs, propagates abort
 * signals, keeps raw KB drafts and exact-read bodies inside the live model
 * exchange, and emits redacted SSE events and tool logs.
 */
export async function* callChatStream(
	supabase: SupabaseClient<Database>,
	messages: ChatCompletionMessageParam[],
	tools: ChatCompletionTool[],
	toolContext: ToolContext,
	options: CallChatStreamOptions = {}
): AsyncGenerator<StreamEvent> {
	const abortSignal = options.abortSignal ?? toolContext.abortSignal;
	if (abortSignal?.aborted) return;

	const ai = await getOpenAIClient(supabase);
	if (!ai) {
		yield { type: 'error', message: 'AI is not configured' };
		return;
	}

	const { client, model, reasoningEffort } = ai;
	const reasoningEffortParams =
		reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort };
	const toolLog: ToolCallLog[] = [];
	const conversationMessages: ChatCompletionMessageParam[] = [...messages];
	const usedToolCallIds = options.usedToolCallIds ?? new Set<string>();
	for (const id of collectSubmittedToolCallIds(messages)) {
		usedToolCallIds.add(id);
	}
	if (options.existingToolCallIds) {
		for (const id of options.existingToolCallIds) {
			const trimmed = id.trim();
			if (trimmed.length > 0) usedToolCallIds.add(trimmed);
		}
	}

	let toolsSupported = true;
	const startTime = Date.now();

	for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
		if (abortSignal?.aborted) return;

		const useTools = toolsSupported && tools.length > 0;

		let stream;
		try {
			stream = await client.chat.completions.create(
				{
					model,
					messages: conversationMessages,
					tools: useTools ? tools : undefined,
					stream: true,
					...reasoningEffortParams
					// stream_options is OpenAI-proprietary; omitted for local OpenAI-compatible servers
				},
				abortSignal ? { signal: abortSignal } : undefined
			);
		} catch (err) {
			if (abortSignal?.aborted || isAbortError(err)) return;
			throw err;
		}

		yield { type: 'round', round, max: MAX_TOOL_ROUNDS };

		// Accumulate streaming deltas by index
		let contentAcc = '';
		const toolCallAcc: Map<number, { id: string; name: string; args: string }> = new Map();

		let hasChoices = false;

		try {
			for await (const chunk of stream) {
				if (abortSignal?.aborted) return;
				const delta = chunk.choices?.[0]?.delta;
				if (!delta) continue;

				hasChoices = true;

				// Reasoning content delta (extended thinking)
				if ((delta as Record<string, unknown>).reasoning_content) {
					yield {
						type: 'reasoning_delta',
						reasoning: (delta as Record<string, unknown>).reasoning_content as string
					};
				}

				// Text content delta
				if (delta.content) {
					contentAcc += delta.content;
					yield { type: 'delta', content: delta.content };
				}

				// Tool call deltas (accumulated by index)
				if (delta.tool_calls) {
					for (const tc of delta.tool_calls) {
						const idx = tc.index;
						if (!toolCallAcc.has(idx)) {
							toolCallAcc.set(idx, { id: tc.id ?? '', name: '', args: '' });
						}
						const acc = toolCallAcc.get(idx)!;
						if (tc.id) acc.id = tc.id;
						if (tc.function?.name) acc.name = tc.function.name;
						if (tc.function?.arguments) acc.args += tc.function.arguments;
					}
				}
			}
		} catch (err) {
			if (abortSignal?.aborted || isAbortError(err)) return;
			throw err;
		}

		if (abortSignal?.aborted) return;

		// No choices in first round → tools not supported
		if (!hasChoices && round === 0 && useTools) {
			toolsSupported = false;
			continue;
		}

		// If we got content but no tool calls, we're done
		if (toolCallAcc.size === 0) {
			const durationMs = Date.now() - startTime;
			yield {
				type: 'done',
				content: contentAcc,
				toolCalls: toolLog.length > 0 ? toolLog : undefined,
				durationMs,
				model
			};
			return;
		}

		// Finish assembling deltas by index and normalize every tool-call ID
		// before building model messages, emitting events, or recording logs.
		const toolCalls = [...toolCallAcc.entries()]
			.sort(([a], [b]) => a - b)
			.map(([, tc]) => ({
				id: normalizeToolCallId(tc.id, usedToolCallIds),
				name: tc.name,
				args: tc.args
			}));

		const assistantToolCalls = toolCalls.map((tc) => ({
			id: tc.id,
			type: 'function' as const,
			function: { name: tc.name, arguments: tc.args }
		}));

		conversationMessages.push({
			role: 'assistant',
			content: contentAcc || null,
			tool_calls: assistantToolCalls
		});

		for (const tc of toolCalls) {
			if (abortSignal?.aborted) return;

			if (tc.name === 'write_knowledge') {
				if (!toolContext.turnState) {
					toolContext.turnState = createKnowledgeTurnState();
				}
				toolContext.turnState.writeAttempted = true;
				options.onWriteAttempt?.();
			}

			const sanitizedArgs = sanitizeToolArgsForDisplay(tc.name, tc.args);

			yield {
				type: 'tool_call_start',
				id: tc.id,
				name: tc.name,
				args: sanitizedArgs.argsText
			};

			if (abortSignal?.aborted) return;

			const rawResult = await executeToolCall(
				abortSignal ? { ...toolContext, abortSignal } : toolContext,
				tc.name,
				tc.args
			);

			const displayResult = sanitizeToolResultForDisplay(tc.name, rawResult);

			toolLog.push({
				id: tc.id,
				name: tc.name,
				args: sanitizedArgs.argsObject,
				argsText: sanitizedArgs.argsText,
				result: displayResult
			});

			yield {
				type: 'tool_call_result',
				id: tc.id,
				name: tc.name,
				result: displayResult
			};

			// Keep raw exact-read bodies and write outputs inside the live model exchange.
			conversationMessages.push({
				role: 'tool',
				tool_call_id: tc.id,
				content: rawResult
			});

			if (abortSignal?.aborted) return;
		}

		conversationMessages.push({
			role: 'user',
			content: TOOL_RESULT_CONTINUATION
		});
	}

	if (abortSignal?.aborted) return;

	// Exhausted tool rounds — make one final streaming call without more tools.
	let finalStream;
	try {
		finalStream = await client.chat.completions.create(
			{
				model,
				messages: conversationMessages,
				stream: true,
				...reasoningEffortParams
			},
			abortSignal ? { signal: abortSignal } : undefined
		);
	} catch (err) {
		if (abortSignal?.aborted || isAbortError(err)) return;
		throw err;
	}

	let finalContent = '';
	try {
		for await (const chunk of finalStream) {
			if (abortSignal?.aborted) return;
			const delta = chunk.choices?.[0]?.delta;
			if (!delta) continue;
			if ((delta as Record<string, unknown>).reasoning_content) {
				yield {
					type: 'reasoning_delta',
					reasoning: (delta as Record<string, unknown>).reasoning_content as string
				};
			}
			if (delta.content) {
				finalContent += delta.content;
				yield { type: 'delta', content: delta.content };
			}
		}
	} catch (err) {
		if (abortSignal?.aborted || isAbortError(err)) return;
		throw err;
	}

	if (abortSignal?.aborted) return;

	const durationMs = Date.now() - startTime;
	yield {
		type: 'done',
		content: finalContent,
		toolCalls: toolLog.length > 0 ? toolLog : undefined,
		durationMs,
		model
	};
}
