import type {
	ChatCompletionMessageParam,
	ChatCompletionMessageToolCall
} from 'openai/resources/chat/completions';
import {
	formatRedactedExchangeOutcome,
	isRedactedKnowledgeExchange
} from '$lib/ai/toolRedaction';

export interface AiChatMessage {
	id: string;
	role: 'user' | 'assistant' | 'tool';
	content: string;
	toolName?: string;
	toolCallId?: string;
	toolCalls?: Array<{ id: string; name: string; args: string }>;
	round?: number;
	createdAt: string;
}

function toAssistantToolCall(toolCall: {
	id: string;
	name: string;
	args: string;
}): ChatCompletionMessageToolCall | null {
	if (!toolCall.id || !toolCall.name) return null;
	return {
		id: toolCall.id,
		type: 'function',
		function: {
			name: toolCall.name,
			arguments: toolCall.args || '{}'
		}
	};
}

export function buildApiMessages(messages: AiChatMessage[]): ChatCompletionMessageParam[] {
	const byToolCallId = new Map<string, AiChatMessage>();
	for (const message of messages) {
		if (message.role === 'tool' && message.toolCallId && !byToolCallId.has(message.toolCallId)) {
			byToolCallId.set(message.toolCallId, message);
		}
	}

	const apiMessages: ChatCompletionMessageParam[] = [];
	const emittedToolIds = new Set<string>();
	const handledToolMessageIds = new Set<string>();

	for (const message of messages) {
		if (message.role === 'user') {
			apiMessages.push({ role: 'user', content: message.content });
			continue;
		}

		if (message.role === 'assistant') {
			const rawToolCalls = message.toolCalls ?? [];
			const normalCalls: Array<{
				call: ChatCompletionMessageToolCall;
				toolMessage: AiChatMessage;
				round: number;
			}> = [];
			const redactedOutcomes: string[] = [];

			for (const tc of rawToolCalls) {
				const toolMessage = byToolCallId.get(tc.id);
				if (!toolMessage) continue;

				if (isRedactedKnowledgeExchange(tc.name, tc.args, toolMessage.content)) {
					handledToolMessageIds.add(toolMessage.id);
					redactedOutcomes.push(formatRedactedExchangeOutcome(tc.name, toolMessage.content));
					continue;
				}

				const mapped = toAssistantToolCall(tc);
				if (mapped) {
					handledToolMessageIds.add(toolMessage.id);
					normalCalls.push({
						call: mapped,
						toolMessage,
						round: toolMessage.round ?? 0
					});
				}
			}

			if (normalCalls.length > 0) {
				const toolCallsByRound = new Map<
					number,
					Array<{ call: ChatCompletionMessageToolCall; toolMessage: AiChatMessage }>
				>();
				for (const item of normalCalls) {
					const list = toolCallsByRound.get(item.round) ?? [];
					list.push({ call: item.call, toolMessage: item.toolMessage });
					toolCallsByRound.set(item.round, list);
				}

				for (const [, roundItems] of [...toolCallsByRound].sort(([a], [b]) => a - b)) {
					apiMessages.push({
						role: 'assistant',
						content: null,
						tool_calls: roundItems.map((item) => item.call)
					});

					for (const item of roundItems) {
						apiMessages.push({
							role: 'tool',
							tool_call_id: item.call.id,
							content: item.toolMessage.content
						});
						emittedToolIds.add(item.call.id);
					}
				}
			}

			const combinedAssistantParts: string[] = [];
			if (redactedOutcomes.length > 0) {
				combinedAssistantParts.push(redactedOutcomes.join('\n'));
			}
			if (message.content.trim()) {
				combinedAssistantParts.push(message.content);
			}
			if (combinedAssistantParts.length > 0) {
				apiMessages.push({
					role: 'assistant',
					content: combinedAssistantParts.join('\n\n')
				});
			}
			continue;
		}

		// Preserve standalone persisted write_knowledge outcomes (e.g. from an
		// interrupted turn without a completed assistant reply) as safe text.
		if (
			message.role === 'tool' &&
			message.toolName === 'write_knowledge' &&
			!handledToolMessageIds.has(message.id)
		) {
			const hasAssistantParent = messages.some(
				(other) =>
					other.role === 'assistant' &&
					(other.toolCalls ?? []).some((tc) => tc.id === message.toolCallId)
			);
			if (!hasAssistantParent) {
				handledToolMessageIds.add(message.id);
				apiMessages.push({
					role: 'assistant',
					content: formatRedactedExchangeOutcome('write_knowledge', message.content)
				});
			}
		}
	}

	return apiMessages.filter((message) => {
		if (message.role !== 'tool') return true;
		if (emittedToolIds.has(message.tool_call_id)) return true;
		return false;
	});
}

export function estimateChars(messages: ChatCompletionMessageParam[]): number {
	return messages.reduce((total, message) => {
		if (typeof message.content === 'string') return total + message.content.length;
		if (Array.isArray(message.content)) return total + JSON.stringify(message.content).length;
		return total;
	}, 0);
}
