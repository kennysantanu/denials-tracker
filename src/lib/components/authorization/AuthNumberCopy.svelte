<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import Copy from '@lucide/svelte/icons/copy';
	import { onDestroy } from 'svelte';
	import { copyTextToClipboard } from '$lib/clipboard';
	import { toastError, toastSuccess } from '$lib/toast';

	let {
		value,
		truncate = true,
		class: className
	}: {
		value: string | null | undefined;
		truncate?: boolean;
		class?: string;
	} = $props();

	let copiedValue = $state<string>();
	let resetTimer: ReturnType<typeof setTimeout> | undefined;

	function copy(number: string) {
		clearTimeout(resetTimer);
		copiedValue = undefined;
		if (!copyTextToClipboard(number)) {
			toastError('Unable to copy auth number', 'Select the number and copy it manually.');
			return;
		}

		toastSuccess('Auth number copied');
		copiedValue = number;
		resetTimer = setTimeout(() => (copiedValue = undefined), 1500);
	}

	onDestroy(() => clearTimeout(resetTimer));
</script>

{#if value}
	<button
		type="button"
		aria-label={`Copy auth number ${value}`}
		title={`${value} — click to copy`}
		onclick={() => value && copy(value)}
		class={[
			'group inline-flex max-w-full cursor-pointer items-center gap-1 rounded text-left font-mono text-xs text-surface-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-700',
			className
		]}
	>
		<span class={['min-w-0 select-text', truncate ? 'truncate' : 'break-all']}>{value}</span>
		{#if copiedValue === value}
			<Check class="h-3.5 w-3.5 shrink-0 text-green-700" aria-hidden="true" />
		{:else}
			<Copy
				class="h-3.5 w-3.5 shrink-0 text-surface-500 group-hover:text-primary-700 group-focus-visible:text-primary-700"
				aria-hidden="true"
			/>
		{/if}
	</button>
{:else}
	<span class={['font-sans text-surface-400', className]}>—</span>
{/if}
