<script lang="ts">
	import {
		AUTHORIZATION_STATUS_LABELS,
		type AuthorizationStatus,
		type RenewalProgress
	} from '$lib/authorization/types';
	import RenewalProgressBadge from './RenewalProgressBadge.svelte';

	let {
		status,
		progress,
		startsInFuture = false,
		isOverdue = false,
		showProgress = true,
		compact = false
	}: {
		status: AuthorizationStatus;
		progress?: RenewalProgress;
		startsInFuture?: boolean;
		isOverdue?: boolean;
		showProgress?: boolean;
		compact?: boolean;
	} = $props();

	const STATUS_CLASSES: Record<AuthorizationStatus, string> = {
		pending_approval: 'border-amber-300 bg-amber-50 text-amber-900',
		active: 'border-emerald-300 bg-emerald-50 text-emerald-900',
		expiring_soon: 'border-amber-400 bg-amber-100 text-amber-950',
		renewal_due: 'border-orange-300 bg-orange-100 text-orange-950',
		expired: 'border-red-300 bg-red-100 text-red-900',
		closed: 'border-surface-300 bg-surface-200 text-surface-700'
	};

	let pillSize = $derived(compact ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-0.5 text-xs');
</script>

<div class="flex flex-wrap items-center gap-1.5">
	<span
		data-testid="authorization-status-badge"
		data-status={status}
		class="inline-flex items-center rounded-full border font-medium whitespace-nowrap {pillSize} {STATUS_CLASSES[
			status
		]}"
	>
		{AUTHORIZATION_STATUS_LABELS[status]}
	</span>

	{#if startsInFuture}
		<span
			data-testid="starts-in-future-badge"
			class="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 font-medium whitespace-nowrap text-sky-900 {pillSize}"
		>
			Starts in future
		</span>
	{/if}

	{#if isOverdue}
		<span
			data-testid="overdue-badge"
			class="inline-flex items-center rounded-full border border-red-200 bg-red-50 font-semibold whitespace-nowrap text-red-700 {pillSize}"
		>
			Overdue
		</span>
	{/if}

	{#if showProgress && progress}
		<RenewalProgressBadge {progress} {compact} />
	{/if}
</div>
