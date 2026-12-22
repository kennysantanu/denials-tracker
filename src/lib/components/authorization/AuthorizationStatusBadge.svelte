<script lang="ts">
	import {
		getAuthorizationDisplayStatus,
		type AuthorizationDisplayStatus
	} from '$lib/authorization/displayStatus';
	import type { AuthorizationStatus } from '$lib/authorization/types';

	let {
		status,
		startsInFuture = false,
		startDate = null,
		compact = false
	}: {
		status: AuthorizationStatus;
		startsInFuture?: boolean;
		startDate?: string | null;
		compact?: boolean;
	} = $props();

	const DISPLAY_STATUS_CLASSES: Record<AuthorizationDisplayStatus, string> = {
		closed: 'border-surface-300 bg-surface-200 text-surface-700',
		expired: 'border-red-300 bg-red-100 text-red-900',
		active: 'border-emerald-300 bg-emerald-50 text-emerald-900'
	};

	let display = $derived(
		getAuthorizationDisplayStatus({
			status,
			startsInFuture,
			startDate
		})
	);
	let pillSize = $derived(compact ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-0.5 text-xs');
</script>

<div class="flex flex-col items-start gap-0.5">
	<span
		data-testid="authorization-status-badge"
		data-status={display.key}
		class="inline-flex items-center rounded-full border font-medium whitespace-nowrap {pillSize} {DISPLAY_STATUS_CLASSES[
			display.key
		]}"
	>
		{display.label}
	</span>

	{#if display.futureStartText}
		<span data-testid="future-start-text" class="text-xs whitespace-nowrap text-surface-500">
			{display.futureStartText}
		</span>
	{/if}
</div>
