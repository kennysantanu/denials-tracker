<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { DefaultViewSource } from '$lib/authorization/defaultView';

	export interface DefaultViewFeedback {
		kind: 'success' | 'error';
		message: string;
	}

	let {
		title,
		sourceSummary,
		effectiveSource,
		available,
		feedback = null,
		testId,
		sourceTestId,
		children
	}: {
		title: string;
		sourceSummary: string;
		effectiveSource: DefaultViewSource;
		available: boolean;
		feedback?: DefaultViewFeedback | null;
		testId: string;
		sourceTestId: string;
		children: Snippet;
	} = $props();
</script>

<section
	class="space-y-4 card border border-surface-200 bg-white p-4 shadow-sm sm:p-5"
	data-testid={testId}
>
	<div class="flex flex-wrap items-start justify-between gap-2">
		<div class="min-w-0 flex-1">
			<h4 class="text-base font-semibold text-surface-900">{title}</h4>
			<p class="text-xs text-surface-500" data-testid={sourceTestId}>
				{sourceSummary}
			</p>
		</div>
		<span
			class="badge shrink-0 {effectiveSource === 'personal'
				? 'preset-tonal-primary'
				: 'preset-tonal'}"
		>
			{effectiveSource === 'personal' ? 'Personal override' : 'Inherited'}
		</span>
	</div>

	{#if !available}
		<div
			class="rounded-base border-l-4 border-warning-500 bg-warning-50 p-3 text-xs text-surface-800"
			role="alert"
		>
			Default view settings are currently unavailable. Saving is temporarily disabled.
		</div>
	{/if}

	{#if feedback}
		{#if feedback.kind === 'error'}
			<div
				class="rounded-base border-l-4 border-error-500 bg-error-50 p-3 text-xs text-error-700"
				role="alert"
				data-testid="{testId}-feedback"
			>
				{feedback.message}
			</div>
		{:else}
			<div
				class="rounded-base border-l-4 border-success-500 bg-success-50 p-3 text-xs text-success-800"
				role="status"
				aria-live="polite"
				data-testid="{testId}-feedback"
			>
				{feedback.message}
			</div>
		{/if}
	{/if}

	{@render children()}
</section>
