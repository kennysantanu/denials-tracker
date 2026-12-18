<script lang="ts">
	import {
		getAuthorizationDisplayStatus,
		type AuthorizationDisplayStatus
	} from '$lib/authorization/displayStatus';
	import type { AuthorizationStatus, RenewalProgress } from '$lib/authorization/types';

	let {
		status,
		progress,
		startsInFuture = false,
		startDate = null,
		compact = false
	}: {
		status: AuthorizationStatus;
		progress?: RenewalProgress | null;
		startsInFuture?: boolean;
		startDate?: string | null;
		compact?: boolean;
	} = $props();

	const DISPLAY_STATUS_CLASSES: Record<AuthorizationDisplayStatus, string> = {
		received: 'border-emerald-200 bg-emerald-50 text-emerald-800',
		closed: 'border-surface-300 bg-surface-200 text-surface-700',
		pending_approval: 'border-amber-300 bg-amber-50 text-amber-900',
		expired: 'border-red-300 bg-red-100 text-red-900',
		requested: 'border-blue-200 bg-blue-50 text-blue-800',
		renewal_due: 'border-orange-300 bg-orange-100 text-orange-950',
		expiring_soon: 'border-amber-400 bg-amber-100 text-amber-950',
		active: 'border-emerald-300 bg-emerald-50 text-emerald-900'
	};

	let display = $derived(
		getAuthorizationDisplayStatus({
			status,
			progress,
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
