<script lang="ts">
	import type { TextDiff } from '$lib/knowledge/diff';

	interface Props {
		diff: TextDiff;
		/** What a removed line belongs to, such as "This revision". */
		removedLabel: string;
		/** What an added line belongs to, such as "Current version". */
		addedLabel: string;
	}

	let { diff, removedLabel, addedLabel }: Props = $props();
</script>

{#if diff.rows.length === 0}
	<p class="text-sm text-surface-600">The text is identical.</p>
{:else}
	<div class="space-y-2">
		<p class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-surface-600">
			<span>
				<span class="font-mono font-semibold text-error-700">−</span>
				{removedLabel} only ({diff.removed})
			</span>
			<span>
				<span class="font-mono font-semibold text-success-800">+</span>
				{addedLabel} only ({diff.added})
			</span>
		</p>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard access to a scrolling region) -->
		<div
			class="max-h-128 overflow-auto rounded-base border border-surface-200 bg-white font-mono text-xs leading-5"
			role="region"
			aria-label="Line changes"
			tabindex="0"
			data-testid="kb-diff"
		>
			{#each diff.rows as row, index (index)}
				{#if row.type === 'gap'}
					<p class="bg-surface-100 px-3 py-1 text-surface-600">{row.count} unchanged lines</p>
				{:else if row.type === 'removed'}
					<del class="flex bg-error-50 text-error-900 no-underline">
						<span class="w-6 shrink-0 text-center select-none" aria-hidden="true">−</span>
						<span class="sr-only">Removed: </span>
						<span class="min-w-0 flex-1 pr-3 break-words whitespace-pre-wrap"
							>{row.text || ' '}</span
						>
					</del>
				{:else if row.type === 'added'}
					<ins class="flex bg-success-50 text-success-900 no-underline">
						<span class="w-6 shrink-0 text-center select-none" aria-hidden="true">+</span>
						<span class="sr-only">Added: </span>
						<span class="min-w-0 flex-1 pr-3 break-words whitespace-pre-wrap"
							>{row.text || ' '}</span
						>
					</ins>
				{:else}
					<div class="flex text-surface-700">
						<span class="w-6 shrink-0" aria-hidden="true"></span>
						<span class="min-w-0 flex-1 pr-3 break-words whitespace-pre-wrap"
							>{row.text || ' '}</span
						>
					</div>
				{/if}
			{/each}
		</div>
	</div>
{/if}
