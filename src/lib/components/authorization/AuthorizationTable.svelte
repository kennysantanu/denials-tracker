<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
	import {
		AUTHORIZATION_SORT_COLUMNS,
		type AuthorizationListItem,
		type AuthorizationSortDirection,
		type AuthorizationSortKey
	} from '$lib/authorization/types';
	import { formatDate } from '$lib/utils';
	import AuthNumberCopy from './AuthNumberCopy.svelte';
	import AuthorizationActions from './AuthorizationActions.svelte';
	import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';

	let {
		authorizations,
		sort = null,
		dir = 'asc',
		onSort,
		effectivePermissions = {},
		returnTo = '/authorizations',
		onActionSuccess,
		onActionError
	}: {
		authorizations: AuthorizationListItem[];
		sort?: AuthorizationSortKey | null;
		dir?: AuthorizationSortDirection;
		onSort?: (sort: AuthorizationSortKey, dir: AuthorizationSortDirection) => void;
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
					{#each AUTHORIZATION_SORT_COLUMNS as { key, label } (key)}
						{@const isBuiltInStartDate = sort === null && key === 'validity'}
						<th
							scope="col"
							aria-sort={sort === key
								? dir === 'asc'
									? 'ascending'
									: 'descending'
								: isBuiltInStartDate
									? 'descending'
									: undefined}
							class="px-3 py-2 font-semibold"
						>
							<button
								type="button"
								onclick={() => onSort?.(key, sort === key && dir === 'asc' ? 'desc' : 'asc')}
								class="inline-flex items-center gap-1 rounded whitespace-nowrap uppercase hover:text-primary-700"
							>
								{label}
								{#if sort === key}
									{#if dir === 'asc'}
										<ArrowUp class="h-3 w-3" aria-hidden="true" />
									{:else}
										<ArrowDown class="h-3 w-3" aria-hidden="true" />
									{/if}
								{:else if isBuiltInStartDate}
									<ArrowDown class="h-3 w-3 text-surface-500" aria-hidden="true" />
								{:else}
									<ChevronsUpDown class="h-3 w-3 text-surface-500" aria-hidden="true" />
								{/if}
							</button>
						</th>
					{/each}
					<th scope="col" class="px-3 py-2 text-right font-semibold">Actions</th>
				</tr>
			</thead>
			<tbody class="divide-y divide-surface-100">
				{#each authorizations as auth (auth.id)}
					{@const patientName = `${auth.patient_last_name}, ${auth.patient_first_name}`}
					<tr class="hover:bg-surface-50/70" data-authorization-id={auth.id}>
						<td class="px-3 py-2 align-middle">
							<div class="flex flex-col gap-0.5">
								<a
									href={detailHref(auth.id)}
									title={patientName}
									class="max-w-[11rem] truncate font-medium text-primary-700 hover:underline"
								>
									{patientName}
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

						<td class="px-3 py-2 align-middle text-xs text-surface-700">
							<div class="max-w-[10rem] truncate" title={auth.facility_name}>
								{auth.facility_name}
							</div>
						</td>

						<td class="px-3 py-2 align-middle text-xs text-surface-700">
							<div class="max-w-[10rem] truncate" title={auth.insurance_name}>
								{auth.insurance_name}
							</div>
						</td>

						<td class="px-3 py-2 align-middle text-xs">
							<div class="max-w-[10rem]">
								<AuthNumberCopy value={auth.auth_number} />
							</div>
						</td>

						<td class="px-3 py-2 align-middle text-xs text-surface-800 tabular-nums">
							{auth.qty ?? '—'}
						</td>

						<td class="px-3 py-2 align-middle text-xs whitespace-nowrap text-surface-700">
							{#if auth.start_date && auth.end_date}
								<div class="flex flex-col leading-tight">
									<span>{formatDate(auth.start_date)}</span>
									<span class="text-surface-500">to {formatDate(auth.end_date)}</span>
								</div>
							{:else}
								<span class="text-surface-400">Not set</span>
							{/if}
						</td>

						<td class="px-3 py-2 align-middle text-xs whitespace-nowrap">
							{#if auth.renew_on}
								<span class={auth.is_overdue ? 'font-semibold text-red-700' : 'text-surface-800'}>
									{formatDate(auth.renew_on)}
								</span>
							{:else}
								<span class="text-surface-400">Not set</span>
							{/if}
						</td>

						<td class="px-3 py-2 align-middle">
							<AuthorizationStatusBadge
								status={auth.status}
								progress={auth.progress}
								startsInFuture={auth.starts_in_future}
								startDate={auth.start_date}
								compact
							/>
						</td>

						<td class="px-3 py-2 text-right align-middle whitespace-nowrap">
							<AuthorizationActions
								authorization={auth}
								{effectivePermissions}
								variant="menu"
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
