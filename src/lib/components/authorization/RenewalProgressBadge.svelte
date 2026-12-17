<script lang="ts">
	import { RENEWAL_PROGRESS_LABELS, type RenewalProgress } from '$lib/authorization/types';

	let {
		progress,
		compact = false
	}: {
		progress: RenewalProgress;
		compact?: boolean;
	} = $props();

	const PROGRESS_CLASSES: Record<RenewalProgress, string> = {
		not_requested: 'border-surface-200 bg-surface-50 text-surface-600',
		requested: 'border-blue-200 bg-blue-50 text-blue-800',
		received: 'border-emerald-200 bg-emerald-50 text-emerald-800'
	};

	let pillSize = $derived(compact ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-0.5 text-xs');
</script>

<span
	data-testid="renewal-progress-badge"
	data-progress={progress}
	class="inline-flex items-center rounded-full border font-medium whitespace-nowrap {pillSize} {PROGRESS_CLASSES[
		progress
	]}"
>
	{RENEWAL_PROGRESS_LABELS[progress]}
</span>
