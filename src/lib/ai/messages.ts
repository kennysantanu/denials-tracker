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
	const apiMessages: ChatCompletionMessageParam[] = [];
	const emittedToolIds = new Set<string>();
	const handledToolMessageIds = new Set<string>();

	function findMatchingToolMessage(assistantIdx: number, toolCallId: string): AiChatMessage | null {
		// Prefer an unhandled tool row belonging to the same turn (immediately preceding
		// this assistant message back to the previous user/assistant boundary).
		for (let j = assistantIdx - 1; j >= 0; j--) {
			const candidate = messages[j];
			if (candidate.role === 'user' || candidate.role === 'assistant') break;
			if (
				candidate.role === 'tool' &&
				candidate.toolCallId === toolCallId &&
				!handledToolMessageIds.has(candidate.id)
			) {
				return candidate;
			}
		}

		// Fallback for non-standard ordering (e.g. assistant preceding tool):
		// take the first unhandled tool row with this ID.
		for (const candidate of messages) {
			if (
				candidate.role === 'tool' &&
				candidate.toolCallId === toolCallId &&
				!handledToolMessageIds.has(candidate.id)
			) {
				return candidate;
			}
		}

		return null;
	}

	function hasAssistantParentInTurn(toolIdx: number, toolCallId: string | undefined): boolean {
		if (!toolCallId) return false;
		for (let j = toolIdx + 1; j < messages.length; j++) {
			const next = messages[j];
			if (next.role === 'user') break;
			if (next.role === 'assistant') {
				return (next.toolCalls ?? []).some((tc) => tc.id === toolCallId);
			}
		}
		return false;
	}

	for (let i = 0; i < messages.length; i++) {
		const message = messages[i];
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
				const toolMessage = findMatchingToolMessage(i, tc.id);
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

		// Preserve standalone persisted tool rows from an interrupted turn without
		// a completed assistant reply in the same turn.
		if (message.role === 'tool' && !handledToolMessageIds.has(message.id)) {
			if (
				message.toolName === 'write_knowledge' &&
				!hasAssistantParentInTurn(i, message.toolCallId)
			) {
				handledToolMessageIds.add(message.id);
				apiMessages.push({
					role: 'assistant',
					content: formatRedactedExchangeOutcome('write_knowledge', message.content)
				});
				continue;
			}

			// Preserve standalone completed search_patients / search_denials rows from
			// stopped or reloaded incomplete turns so the server PHI guard still inspects them.
			if (
				(message.toolName === 'search_patients' || message.toolName === 'search_denials') &&
				message.toolCallId &&
				message.content &&
				!hasAssistantParentInTurn(i, message.toolCallId)
			) {
				const mapped = toAssistantToolCall({
					id: message.toolCallId,
					name: message.toolName,
					args: '{}'
				});
				if (mapped) {
					handledToolMessageIds.add(message.id);
					apiMessages.push({
						role: 'assistant',
						content: null,
						tool_calls: [mapped]
					});
					apiMessages.push({
						role: 'tool',
						tool_call_id: mapped.id,
						content: message.content
					});
					emittedToolIds.add(mapped.id);
				}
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
