<script lang="ts">
	import Loader2 from '@lucide/svelte/icons/loader-2';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { SvelteSet } from 'svelte/reactivity';
	import type { ChatMessage } from '$lib/stores/chatStore.svelte';
	import {
		formatAiToolLabelSentence,
		getAiToolLabel,
		parseKnowledgeWriteReceiptForDisplay
	} from '$lib/ai/toolRedaction';

	interface Props {
		messages: ChatMessage[];
	}

	let { messages }: Props = $props();

	const expanded = new SvelteSet<string>();

	function toggle(id: string) {
		if (expanded.has(id)) {
			expanded.delete(id);
		} else {
			expanded.add(id);
		}
	}

	// Group consecutive tool messages by round for dividers
	const groups = $derived(
		messages.reduce<{ round: number; maxRounds: number; items: ChatMessage[] }[]>((acc, msg) => {
			const r = msg.round ?? 0;
			const last = acc[acc.length - 1];
			if (last && last.round === r) {
				last.items.push(msg);
				if (msg.maxRounds) last.maxRounds = msg.maxRounds;
			} else {
				acc.push({ round: r, maxRounds: msg.maxRounds ?? 5, items: [msg] });
			}
			return acc;
		}, [])
	);
</script>

<div class="my-1 space-y-1">
	{#each groups as group (group.round)}
		{#if group.round > 0}
			<div class="flex items-center gap-2 pt-1 pb-0.5">
				<div class="flex-1 border-t border-surface-200"></div>
				<span class="text-[10px] font-medium text-surface-400">
					Round {group.round + 1} of {group.maxRounds}
				</span>
				<div class="flex-1 border-t border-surface-200"></div>
			</div>
		{/if}

		{#each group.items as msg (msg.id)}
			{@const writeReceipt =
				msg.toolName === 'write_knowledge'
					? parseKnowledgeWriteReceiptForDisplay(msg.content || msg.toolResult)
					: null}
			<div class="flex justify-start">
				<div
					class="max-w-[85%] rounded-base border border-surface-200 bg-surface-50 px-3 py-1.5 text-xs"
				>
					<button
						type="button"
						class="flex w-full items-center gap-1.5 text-left text-surface-500 hover:text-surface-700"
						onclick={() => toggle(msg.id)}
					>
						<ChevronRight
							class="h-3 w-3 shrink-0 transition-transform {expanded.has(msg.id)
								? 'rotate-90'
								: ''}"
						/>
						{#if msg.status === 'pending'}
							<Loader2 class="h-3 w-3 shrink-0 animate-spin text-primary-500" />
							<span class="text-surface-500">
								Calling {getAiToolLabel(msg.toolName)}...
							</span>
						{:else if msg.toolName === 'write_knowledge' && writeReceipt}
							{#if writeReceipt.status === 'committed'}
								<span class="text-success-600">
									{formatAiToolLabelSentence(msg.toolName)} committed
								</span>
							{:else if writeReceipt.status === 'unknown'}
								<span class="text-warning-700">
									Write status unknown
								</span>
							{:else if writeReceipt.status === 'cancelled'}
								<span class="text-surface-500">
									{formatAiToolLabelSentence(msg.toolName)} cancelled
								</span>
							{:else}
								<span class="text-error-500">
									{formatAiToolLabelSentence(msg.toolName)} failed
								</span>
							{/if}
						{:else if msg.status === 'complete'}
							<span class="text-success-600">
								{formatAiToolLabelSentence(msg.toolName)} completed
							</span>
						{:else if msg.status === 'error'}
							<span class="text-error-500">
								{formatAiToolLabelSentence(msg.toolName)} failed
							</span>
						{:else}
							<span>{formatAiToolLabelSentence(msg.toolName)} call</span>
						{/if}
					</button>

					{#if writeReceipt?.status === 'committed' && writeReceipt.path}
						<div class="mt-1 pl-4 text-[11px] text-surface-700">
							<a href={writeReceipt.path} class="font-medium text-primary-700 underline">
								{writeReceipt.title ?? writeReceipt.path}
							</a>
							{#if writeReceipt.revision_no}
								<span class="ml-1 text-surface-500">(rev {writeReceipt.revision_no})</span>
							{/if}
						</div>
					{:else if writeReceipt?.status === 'unknown'}
						<p class="mt-1 pl-4 text-[11px] text-warning-700">
							Write status unknown. Check the Knowledge Base before retrying.
						</p>
					{/if}

					{#if expanded.has(msg.id) && msg.content}
						<pre
							class="mt-1.5 max-h-48 overflow-y-auto text-[11px] whitespace-pre-wrap text-surface-600">{msg.content}</pre>
					{/if}
				</div>
			</div>
		{/each}
	{/each}
</div>
