<script lang="ts">
	import type { AuthorizationListItem } from '$lib/authorization/types';
	import { formatDate } from '$lib/utils';
	import AuthorizationActions from './AuthorizationActions.svelte';
	import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';

	let {
		authorizations,
		effectivePermissions = {},
		returnTo = '/authorizations',
		onActionSuccess,
		onActionError
	}: {
		authorizations: AuthorizationListItem[];
		effectivePermissions?: Record<string, boolean>;
		returnTo?: string;
		onActionSuccess?: (msg: string) => void;
		onActionError?: (msg: string, code?: string) => void;
	} = $props();

	function detailHref(id: number): string {
		if (returnTo && returnTo !== '/authorizations') {
			return `/authorizations/${id}?returnTo=${encodeURIComponent(returnTo)}`;
		}
		return `/authorizations/${id}`;
	}
</script>

<div class="overflow-visible card border border-surface-200 bg-white shadow-sm">
	<div class="overflow-x-auto">
		<table class="table w-full text-left text-sm">
			<thead>
				<tr class="border-b border-surface-200 bg-surface-50 text-xs text-surface-600 uppercase">
					<th class="px-3 py-3 font-semibold">Patient</th>
					<th class="px-3 py-3 font-semibold">Facility</th>
					<th class="px-3 py-3 font-semibold">Insurance</th>
					<th class="px-3 py-3 font-semibold">Auth #</th>
					<th class="px-3 py-3 font-semibold">Member ID</th>
					<th class="px-3 py-3 font-semibold">Qty</th>
					<th class="px-3 py-3 font-semibold">Validity</th>
					<th class="px-3 py-3 font-semibold">Renew on</th>
					<th class="px-3 py-3 font-semibold">Status</th>
					<th class="px-3 py-3 text-right font-semibold">Actions</th>
				</tr>
			</thead>
			<tbody class="divide-y divide-surface-100">
				{#each authorizations as auth (auth.id)}
					<tr class="hover:bg-surface-50/70" data-authorization-id={auth.id}>
						<td class="px-3 py-3 align-top">
							<div class="flex flex-col gap-1">
								<a href={detailHref(auth.id)} class="font-medium text-primary-700 hover:underline">
									{auth.patient_last_name}, {auth.patient_first_name}
								</a>
								{#if !auth.patient_is_active}
									<span
										class="inline-flex w-fit items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900"
									>
										Archived patient
									</span>
								{/if}
							</div>
						</td>

						<td class="max-w-[180px] px-3 py-3 align-top break-words text-surface-800">
							{auth.facility_name}
						</td>

						<td class="max-w-[180px] px-3 py-3 align-top break-words text-surface-800">
							{auth.insurance_name}
						</td>

						<td class="px-3 py-3 align-top font-mono text-xs break-all text-surface-800">
							{#if auth.auth_number}
								{auth.auth_number}
							{:else}
								<span class="font-sans text-surface-400">—</span>
							{/if}
						</td>

						<td class="px-3 py-3 align-top font-mono text-xs break-all text-surface-700">
							{#if auth.member_id}
								{auth.member_id}
							{:else}
								<span class="font-sans text-surface-400">—</span>
							{/if}
						</td>

						<td class="px-3 py-3 align-top text-surface-800 tabular-nums">
							{auth.qty ?? '—'}
						</td>

						<td class="px-3 py-3 align-top text-xs whitespace-nowrap text-surface-700">
							{#if auth.start_date && auth.end_date}
								<div class="flex flex-col">
									<span>{formatDate(auth.start_date)}</span>
									<span class="text-surface-500">to {formatDate(auth.end_date)}</span>
								</div>
							{:else}
								<span class="text-surface-400">Not set</span>
							{/if}
						</td>

						<td class="px-3 py-3 align-top text-xs whitespace-nowrap">
							{#if auth.renew_on}
								<span class={auth.is_overdue ? 'font-semibold text-red-700' : 'text-surface-800'}>
									{formatDate(auth.renew_on)}
								</span>
							{:else}
								<span class="text-surface-400">Not set</span>
							{/if}
						</td>

						<td class="px-3 py-3 align-top">
							<AuthorizationStatusBadge
								status={auth.status}
								progress={auth.progress}
								startsInFuture={auth.starts_in_future}
								isOverdue={auth.is_overdue}
								compact
							/>
						</td>

						<td class="px-3 py-3 text-right align-top whitespace-nowrap">
							<AuthorizationActions
								authorization={auth}
								{effectivePermissions}
								variant="row"
								{returnTo}
								{onActionSuccess}
								{onActionError}
							/>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</div>
