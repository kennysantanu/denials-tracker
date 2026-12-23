<script lang="ts">
	import { RENEWAL_STATUS_LABELS, type RenewalStatus } from '$lib/authorization/types';

	let { status }: { status: RenewalStatus } = $props();

	const statusClasses: Record<RenewalStatus, string> = {
		not_requested: 'border-surface-300 bg-surface-100 text-surface-700',
		requested: 'border-blue-200 bg-blue-50 text-blue-800',
		renewed: 'border-emerald-200 bg-emerald-50 text-emerald-800'
	};
</script>

<span
	data-testid="renewal-status-badge"
	data-status={status}
	class="inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap {statusClasses[
		status
	]}"
>
	{RENEWAL_STATUS_LABELS[status]}
</span>
