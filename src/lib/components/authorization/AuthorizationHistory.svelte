<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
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

	let predecessor = $derived(
		current.renewed_from_id !== null
			? (history.find((item) => item.id === current.renewed_from_id) ?? null)
			: null
	);

	let successor = $derived(
		current.successor_id !== null
			? (history.find((item) => item.id === current.successor_id) ?? null)
			: null
	);

	let successorStatusHint = $derived.by(() => {
		if (current.successor_id === null) return '';
		if (successor?.renewal_received_at) {
			return 'Later renewal received on this successor';
		}
		if (successor?.renewal_requested_at) {
			return 'Renewal requested on this successor';
		}
		if (current.successor_has_activity) {
			return 'Has later renewal activity';
		}
		if (current.successor_is_closed) {
			return 'Closed successor';
		}
		return 'Active renewal period';
	});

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

	{#if current.renewed_from_id !== null || current.successor_id !== null}
		<div
			class="grid gap-3 rounded-container border border-primary-200 bg-primary-50/50 p-4 sm:grid-cols-2"
			data-testid="renewal-links"
		>
			{#if current.renewed_from_id !== null}
				<div class="space-y-1">
					<p class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
						Renewed from (predecessor)
					</p>
					<a
						href={itemHref(current.renewed_from_id)}
						class="inline-flex items-center gap-1.5 text-sm font-medium text-primary-700 hover:underline"
					>
						<ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
						<span>
							{predecessor?.auth_number
								? `Auth #${predecessor.auth_number}`
								: `Authorization #${current.renewed_from_id}`}
						</span>
					</a>
					{#if predecessor}
						<p class="text-xs text-surface-600">
							{formatValidity(predecessor.start_date, predecessor.end_date)}
						</p>
					{/if}
				</div>
			{/if}

			{#if current.successor_id !== null}
				<div class="space-y-1">
					<p class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
						Renewed by (successor)
					</p>
					<a
						href={itemHref(current.successor_id)}
						class="inline-flex items-center gap-1.5 text-sm font-medium text-primary-700 hover:underline"
					>
						<span>
							{current.successor_auth_number
								? `Auth #${current.successor_auth_number}`
								: `Authorization #${current.successor_id} (Pending approval)`}
						</span>
						<ArrowRight class="h-4 w-4 shrink-0" aria-hidden="true" />
					</a>
					<p class="text-xs text-surface-600">
						{successorStatusHint}
					</p>
					{#if successor}
						<p class="text-xs text-surface-500">
							{formatValidity(successor.start_date, successor.end_date)}
						</p>
					{/if}
				</div>
			{/if}
		</div>
	{/if}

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
									{item.auth_number ?? 'Pending approval (no auth #)'}
								</a>
								{#if item.id === current.renewed_from_id}
									<span
										class="rounded-full border border-surface-300 bg-surface-100 px-2 py-0.5 text-xs font-medium text-surface-700"
									>
										Predecessor
									</span>
								{:else if item.id === current.successor_id}
									<span
										class="rounded-full border border-primary-300 bg-primary-50 px-2 py-0.5 text-xs font-medium text-primary-800"
									>
										Successor
									</span>
								{/if}
							</div>
							<p class="text-sm break-words text-surface-700">
								<span>{item.facility_name}</span>
								<span class="mx-1.5 text-surface-300">•</span>
								<span>{item.insurance_name}</span>
							</p>
						</div>

						<AuthorizationStatusBadge
							status={item.status}
							progress={item.progress}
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
					</dl>
				</article>
			{/each}
		</div>
	{/if}
</section>
