<script lang="ts">
	import type { AuthorizationDetailItem, AuthorizationHistoryItem } from '$lib/authorization/types';
	import { formatDate } from '$lib/utils';
	import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';

	let {
		current,
		history,
		historyTotal,
		returnTo = '/authorizations'
	}: {
		current: AuthorizationDetailItem;
		history: AuthorizationHistoryItem[];
		historyTotal: number;
		returnTo?: string;
	} = $props();

	const timestampOptions: Intl.DateTimeFormatOptions = {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit'
	};

	function itemHref(id: number): string {
		if (returnTo && returnTo !== '/authorizations') {
			return `/authorizations/${id}?returnTo=${encodeURIComponent(returnTo)}`;
		}
		return `/authorizations/${id}`;
	}

	function formatValidity(start: string | null, end: string | null): string {
		if (!start && !end) return 'Not set';
		return `${start ? formatDate(start) : '—'} – ${end ? formatDate(end) : '—'}`;
	}
</script>

<section class="space-y-4" aria-labelledby="authorization-history-heading">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div>
			<h2 id="authorization-history-heading" class="text-lg font-semibold text-surface-900">
				Approval history
			</h2>
			<p class="text-sm text-surface-500">
				Other authorization periods for {current.patient_first_name}
				{current.patient_last_name} ({historyTotal}
				{historyTotal === 1 ? 'record' : 'records'}), ordered by end date descending.
			</p>
		</div>
	</div>

	{#if history.length === 0}
		<div class="rounded-container border border-dashed border-surface-300 bg-white p-6 text-center">
			<p class="text-sm text-surface-500">No other approval periods recorded for this patient.</p>
		</div>
	{:else}
		<div class="space-y-3">
			{#each history as item (item.id)}
				<article
					class="card border border-surface-200 bg-white p-4 shadow-sm"
					data-history-id={item.id}
				>
					<div class="flex flex-wrap items-start justify-between gap-3">
						<div class="min-w-0 space-y-1">
							<div class="flex flex-wrap items-center gap-2">
								<a href={itemHref(item.id)} class="font-semibold text-primary-700 hover:underline">
									{item.auth_number ?? 'Authorization number not set'}
								</a>
							</div>
							<p class="text-sm break-words text-surface-700">
								<span>{item.facility_name}</span>
								<span class="mx-1.5 text-surface-300">•</span>
								<span>{item.insurance_name}</span>
							</p>
						</div>

						<AuthorizationStatusBadge
							status={item.status}
							startsInFuture={item.starts_in_future}
							startDate={item.start_date}
							compact
						/>
					</div>

					<dl class="mt-3 grid gap-2 border-t border-surface-100 pt-3 text-xs sm:grid-cols-4">
						<div>
							<dt class="text-surface-500">Validity</dt>
							<dd class="font-medium text-surface-800">
								{formatValidity(item.start_date, item.end_date)}
							</dd>
						</div>
						<div>
							<dt class="text-surface-500">Approved quantity</dt>
							<dd class="font-medium text-surface-800">{item.qty ?? '—'}</dd>
						</div>
						<div>
							<dt class="text-surface-500">Renew on</dt>
							<dd class="font-medium text-surface-800">
								{item.renew_on ? formatDate(item.renew_on) : 'Not set'}
							</dd>
						</div>
						<div>
							<dt class="text-surface-500">Member ID</dt>
							<dd class="font-medium break-all text-surface-800">{item.member_id ?? '—'}</dd>
						</div>
						{#if item.renewal_requested_at}
							<div>
								<dt class="text-surface-500">Renewal requested</dt>
								<dd class="font-medium text-surface-800">
									{formatDate(item.renewal_requested_at, timestampOptions)}
								</dd>
							</div>
						{/if}
						{#if item.renewal_received_at}
							<div>
								<dt class="text-surface-500">Approval received</dt>
								<dd class="font-medium text-surface-800">
									{formatDate(item.renewal_received_at, timestampOptions)}
								</dd>
							</div>
						{/if}
					</dl>
				</article>
			{/each}
		</div>
	{/if}
</section>
