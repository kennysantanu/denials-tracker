<script lang="ts">
	import type { AuthorizationListItem } from '$lib/authorization/types';
	import { formatDate } from '$lib/utils';
	import AuthorizationActions from './AuthorizationActions.svelte';
	import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';

	let {
		authorization,
		effectivePermissions = {},
		returnTo = '/authorizations',
		onActionSuccess,
		onActionError
	}: {
		authorization: AuthorizationListItem;
		effectivePermissions?: Record<string, boolean>;
		returnTo?: string;
		onActionSuccess?: (msg: string) => void;
		onActionError?: (msg: string, code?: string) => void;
	} = $props();

	let detailHref = $derived(
		returnTo && returnTo !== '/authorizations'
			? `/authorizations/${authorization.id}?returnTo=${encodeURIComponent(returnTo)}`
			: `/authorizations/${authorization.id}`
	);
</script>

<article
	class="space-y-3 card border border-surface-200 bg-white p-4 shadow-sm"
	data-authorization-card-id={authorization.id}
>
	<div class="flex items-start justify-between gap-2">
		<div class="min-w-0 space-y-1.5">
			<div class="flex flex-wrap items-center gap-2">
				<a
					href={detailHref}
					class="text-base font-semibold break-words text-primary-700 hover:underline"
				>
					{authorization.patient_last_name}, {authorization.patient_first_name}
				</a>
				{#if !authorization.patient_is_active}
					<span
						class="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900"
					>
						Archived patient
					</span>
				{/if}
			</div>

			<AuthorizationStatusBadge
				status={authorization.status}
				progress={authorization.progress}
				startsInFuture={authorization.starts_in_future}
				isOverdue={authorization.is_overdue}
				compact
			/>
		</div>

		<div class="shrink-0">
			<AuthorizationActions
				{authorization}
				{effectivePermissions}
				variant="menu"
				{returnTo}
				{onActionSuccess}
				{onActionError}
			/>
		</div>
	</div>

	<dl class="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-surface-100 pt-3 text-xs">
		<div class="col-span-2 min-w-0">
			<dt class="text-surface-500">Facility</dt>
			<dd class="font-medium break-words text-surface-800">{authorization.facility_name}</dd>
		</div>

		<div class="col-span-2 min-w-0">
			<dt class="text-surface-500">Insurance</dt>
			<dd class="font-medium break-words text-surface-800">{authorization.insurance_name}</dd>
		</div>

		<div class="min-w-0">
			<dt class="text-surface-500">Auth #</dt>
			<dd class="font-mono break-all text-surface-800">
				{authorization.auth_number ?? '—'}
			</dd>
		</div>

		<div class="min-w-0">
			<dt class="text-surface-500">Member ID</dt>
			<dd class="font-mono break-all text-surface-800">
				{authorization.member_id ?? '—'}
			</dd>
		</div>

		<div class="col-span-2">
			<dt class="text-surface-500">Validity</dt>
			<dd class="font-medium text-surface-800">
				{#if authorization.start_date && authorization.end_date}
					{formatDate(authorization.start_date)} – {formatDate(authorization.end_date)}
				{:else}
					<span class="font-normal text-surface-400">Not set</span>
				{/if}
			</dd>
		</div>

		<div>
			<dt class="text-surface-500">Approved qty</dt>
			<dd class="font-medium text-surface-800 tabular-nums">
				{authorization.qty ?? '—'}
			</dd>
		</div>

		<div>
			<dt class="text-surface-500">Renew on</dt>
			<dd class="font-medium {authorization.is_overdue ? 'text-red-700' : 'text-surface-800'}">
				{#if authorization.renew_on}
					{formatDate(authorization.renew_on)}
				{:else}
					<span class="font-normal text-surface-400">Not set</span>
				{/if}
			</dd>
		</div>
	</dl>
</article>
