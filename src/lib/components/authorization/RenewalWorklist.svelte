<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { tick, type Snippet } from 'svelte';
	import type { HTMLAnchorAttributes } from 'svelte/elements';
	import { Menu, Portal } from '@skeletonlabs/skeleton-svelte';
	import Lock from '@lucide/svelte/icons/lock';
	import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
	import History from '@lucide/svelte/icons/history';
	import MoreVertical from '@lucide/svelte/icons/more-vertical';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Send from '@lucide/svelte/icons/send';
	import {
		canMarkRenewalRequested,
		canReceiveRenewal,
		canRecordRenewalApproval,
		canUpdateAuthorization
	} from '$lib/authorization/permissions';
	import type { AuthorizationRenewalItem } from '$lib/authorization/types';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import { toastError, toastSuccess } from '$lib/toast';
	import { formatDate } from '$lib/utils';
	import RenewalStatusBadge from './RenewalStatusBadge.svelte';

	let {
		earlierRows,
		selectedMonthRows,
		noRenewalDateRows,
		noRenewalDateTotal,
		hasFilters = false,
		datedPagination,
		noDatePagination,
		monthLabel,
		monthStart,
		today,
		includeEarlier = true,
		isPaginated = false,
		effectivePermissions = {},
		returnTo = '/authorizations/renewals',
		onReceive,
		onActionSuccess,
		onActionError
	}: {
		earlierRows: AuthorizationRenewalItem[];
		selectedMonthRows: AuthorizationRenewalItem[];
		noRenewalDateRows: AuthorizationRenewalItem[];
		noRenewalDateTotal: number;
		hasFilters?: boolean;
		datedPagination?: Snippet;
		noDatePagination?: Snippet;
		monthLabel: string;
		monthStart: string;
		today: string;
		includeEarlier?: boolean;
		isPaginated?: boolean;
		effectivePermissions?: Record<string, boolean>;
		returnTo?: string;
		onReceive?: (auth: AuthorizationRenewalItem) => void;
		onActionSuccess?: (msg: string) => void;
		onActionError?: (msg: string, code?: string) => void;
	} = $props();

	let hasUpdate = $derived(canUpdateAuthorization(effectivePermissions));
	let hasReceive = $derived(canReceiveRenewal(effectivePermissions));
	let isFutureMonth = $derived(monthStart > today);

	let earlierOverdueCount = $derived(earlierRows.filter((row) => row.is_overdue).length);
	let earlierUpcomingCount = $derived(earlierRows.length - earlierOverdueCount);

	let pendingKey = $state<string | null>(null);
	let requestTarget = $state<AuthorizationRenewalItem | null>(null);
	let undoRequestTarget = $state<AuthorizationRenewalItem | null>(null);
	let confirmation = $state<{
		action: 'close' | 'resetToRequested';
		row: AuthorizationRenewalItem;
	} | null>(null);
	let requestFormRef = $state<HTMLFormElement>();
	let undoRequestFormRef = $state<HTMLFormElement>();
	let confirmFormRef = $state<HTMLFormElement>();

	function detailHref(id: number): string {
		return `/authorizations/${id}?returnTo=${encodeURIComponent(returnTo)}`;
	}

	function canRequestRow(row: AuthorizationRenewalItem): boolean {
		return hasUpdate && canMarkRenewalRequested(row);
	}

	function canUndoRequestRow(row: AuthorizationRenewalItem): boolean {
		return hasUpdate && !row.is_closed && row.renewal_status === 'requested';
	}

	function canReceiveRow(row: AuthorizationRenewalItem): boolean {
		return hasReceive && canRecordRenewalApproval(row);
	}

	function canResetRow(row: AuthorizationRenewalItem): boolean {
		return hasUpdate && row.renewal_status === 'renewed';
	}

	function actionHref(action: string): string {
		const query = returnTo.split('?')[1];
		return `?/${action}${query ? `&${query}` : ''}`;
	}

	function formatValidity(start: string | null, end: string | null): string {
		if (!start && !end) return 'Not set';
		return `${start ? formatDate(start) : '—'} – ${end ? formatDate(end) : '—'}`;
	}

	async function handleRowMenuSelect(row: AuthorizationRenewalItem, value: string) {
		if (pendingKey !== null) return;
		if (value === 'request' && canRequestRow(row)) {
			requestTarget = row;
			await tick();
			requestFormRef?.requestSubmit();
		} else if (value === 'undoRequest' && canUndoRequestRow(row)) {
			undoRequestTarget = row;
			await tick();
			undoRequestFormRef?.requestSubmit();
		} else if (value === 'receive' && canReceiveRow(row)) {
			onReceive?.(row);
		} else if (
			(value === 'close' && hasUpdate && !row.is_closed) ||
			(value === 'resetToRequested' && canResetRow(row))
		) {
			// Let the menu restore focus to its trigger before the dialog takes focus.
			await tick();
			confirmation = { action: value, row };
		}
	}

	function createRowEnhance(
		getKey: () => string,
		fallbackSuccess: () => string,
		onSettled: () => void
	) {
		return ({ cancel }: { cancel: () => void }) => {
			if (pendingKey !== null) {
				cancel();
				return;
			}
			pendingKey = getKey();
			return async ({
				result,
				update
			}: {
				result: { type: string; data?: Record<string, unknown> };
				update: (options?: { reset?: boolean; invalidateAll?: boolean }) => Promise<void>;
			}) => {
				const successMessage = fallbackSuccess();
				try {
					if (result.type === 'success') {
						const msg =
							typeof result.data?.message === 'string' ? result.data.message : successMessage;
						toastSuccess(msg);
						onActionSuccess?.(msg);
						await invalidateAll();
					} else if (result.type === 'failure') {
						const msg =
							typeof result.data?.error === 'string'
								? result.data.error
								: 'Unable to complete renewal action.';
						const code = typeof result.data?.code === 'string' ? result.data.code : undefined;
						toastError(msg);
						onActionError?.(msg, code);
						await update({ reset: false, invalidateAll: false });
					} else {
						await update({ reset: false, invalidateAll: false });
					}
				} finally {
					pendingKey = null;
					onSettled();
				}
			};
		};
	}

	let sections = $derived.by(() => {
		const list: Array<{
			key: 'earlier' | 'selected' | 'no-date';
			testId: string;
			title: string;
			subtitle?: string;
			rows: AuthorizationRenewalItem[];
		}> = [];

		if (includeEarlier && earlierRows.length > 0) {
			let subtitle: string;
			if (!isFutureMonth) {
				subtitle = `Past-due renewals scheduled before ${monthLabel}.`;
			} else if (earlierOverdueCount > 0 && earlierUpcomingCount > 0) {
				subtitle = isPaginated
					? `On this page: ${earlierOverdueCount} overdue and ${earlierUpcomingCount} due before ${monthLabel} (not yet overdue).`
					: `${earlierOverdueCount} overdue and ${earlierUpcomingCount} due before ${monthLabel} (not yet overdue).`;
			} else if (earlierOverdueCount > 0) {
				subtitle = `Overdue renewals scheduled before ${monthLabel}.`;
			} else {
				subtitle = `Open renewals due before ${monthLabel} that are not yet overdue.`;
			}

			list.push({
				key: 'earlier',
				testId: 'earlier-outstanding-section',
				title: 'Earlier outstanding',
				subtitle,
				rows: earlierRows
			});
		}

		if (selectedMonthRows.length > 0) {
			list.push({
				key: 'selected',
				testId: 'selected-month-section',
				title: monthLabel,
				subtitle: `Open renewals scheduled in ${monthLabel}.`,
				rows: selectedMonthRows
			});
		}

		list.push({
			key: 'no-date',
			testId: 'no-renewal-date-section',
			title: 'No renewal date',
			rows: noRenewalDateRows
		});

		return list;
	});
</script>

<!-- Hidden enhanced mutation forms shared by desktop and mobile kebab menus -->
<form
	bind:this={requestFormRef}
	method="POST"
	action={actionHref('request')}
	class="hidden"
	use:enhance={createRowEnhance(
		() => (requestTarget ? `request:${requestTarget.id}` : 'request'),
		() => 'Renewal marked as requested.',
		() => {
			requestTarget = null;
		}
	)}
>
	{#if requestTarget}
		<input type="hidden" name="id" value={requestTarget.id} />
		<input type="hidden" name="expected_updated_at" value={requestTarget.updated_at} />
	{/if}
</form>

<form
	bind:this={undoRequestFormRef}
	method="POST"
	action={actionHref('undoRequest')}
	class="hidden"
	use:enhance={createRowEnhance(
		() => (undoRequestTarget ? `undoRequest:${undoRequestTarget.id}` : 'undoRequest'),
		() => 'Renewal request undone.',
		() => {
			undoRequestTarget = null;
		}
	)}
>
	{#if undoRequestTarget}
		<input type="hidden" name="id" value={undoRequestTarget.id} />
		<input type="hidden" name="expected_updated_at" value={undoRequestTarget.updated_at} />
	{/if}
</form>

<form
	bind:this={confirmFormRef}
	method="POST"
	action={actionHref(confirmation?.action ?? 'close')}
	class="hidden"
	use:enhance={createRowEnhance(
		() => (confirmation ? `${confirmation.action}:${confirmation.row.id}` : ''),
		() =>
			confirmation?.action === 'resetToRequested'
				? 'Renewal reset to Requested.'
				: 'Authorization closed.',
		() => {
			confirmation = null;
		}
	)}
>
	{#if confirmation}
		<input type="hidden" name="id" value={confirmation.row.id} />
		<input type="hidden" name="expected_updated_at" value={confirmation.row.updated_at} />
	{/if}
</form>

{#snippet rowActionsMenu(row: AuthorizationRenewalItem, rowDetailHref: string)}
	{@const canRequest = canRequestRow(row)}
	{@const canUndoReq = canUndoRequestRow(row)}
	{@const rowCanReceive = canReceiveRow(row)}
	<div class="relative inline-flex justify-end">
		<Menu
			onSelect={(details) => handleRowMenuSelect(row, details.value)}
			positioning={{ placement: 'bottom-end' }}
		>
			<Menu.Trigger>
				{#snippet element(attributes)}
					<button
						{...attributes}
						type="button"
						disabled={pendingKey !== null}
						class="btn p-1.5 hover:bg-surface-200-800"
						aria-label="Actions for {row.patient_last_name}, {row.patient_first_name}"
						title="Actions"
					>
						<MoreVertical class="h-4 w-4" aria-hidden="true" />
					</button>
				{/snippet}
			</Menu.Trigger>
			<Portal>
				<Menu.Positioner>
					<Menu.Content
						class="z-50 min-w-48 rounded-container border border-surface-200 bg-white py-1 shadow-lg outline-none"
					>
						{#if canRequest}
							<Menu.Item
								value="request"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								<Send class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>{pendingKey === `request:${row.id}` ? 'Marking...' : 'Mark requested'}</span>
							</Menu.Item>
						{:else if canUndoReq}
							<Menu.Item
								value="undoRequest"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								<RotateCcw class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>
									{pendingKey === `undoRequest:${row.id}` ? 'Undoing...' : 'Undo requested'}
								</span>
							</Menu.Item>
						{/if}
						{#if rowCanReceive}
							<Menu.Item
								value="receive"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								<CheckCircle2 class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Received approval</span>
							</Menu.Item>
						{/if}
						{#if canResetRow(row)}
							<Menu.Item
								value="resetToRequested"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								<RotateCcw class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Reset to Requested</span>
							</Menu.Item>
						{/if}
						{#if hasUpdate && !row.is_closed}
							<Menu.Item
								value="close"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								<Lock class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Close</span>
							</Menu.Item>
						{/if}
						<Menu.Item
							value="viewHistory"
							class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
						>
							{#snippet element(attributes)}
								<a {...attributes as unknown as HTMLAnchorAttributes} href={rowDetailHref}>
									<History class="h-4 w-4 shrink-0" aria-hidden="true" />
									<span>View history</span>
								</a>
							{/snippet}
						</Menu.Item>
					</Menu.Content>
				</Menu.Positioner>
			</Portal>
		</Menu>
	</div>
{/snippet}

<div class="space-y-6">
	{#if earlierRows.length === 0 && selectedMonthRows.length === 0}
		<p
			class="rounded-container border border-dashed border-surface-300 bg-white p-6 text-center text-sm text-surface-600"
			data-testid="renewals-empty-state"
		>
			{#if hasFilters}
				No dated renewals match your filters.
			{:else if includeEarlier}
				No dated renewals for {monthLabel} or earlier.
			{:else}
				No dated renewals for {monthLabel}.
			{/if}
		</p>
	{/if}
	{#each sections as section (section.key)}
		{#if section.key === 'no-date'}
			{@render datedPagination?.()}
		{/if}
		<section class="space-y-3" data-testid={section.testId}>
			<div class="flex flex-wrap items-baseline justify-between gap-2">
				<div>
					<div class="flex flex-wrap items-center gap-2">
						<h2 class="text-lg font-semibold text-surface-900">{section.title}</h2>
						<span
							class="rounded-full border border-surface-300 bg-surface-100 px-2.5 py-0.5 text-xs font-semibold text-surface-700"
							data-testid="{section.key}-section-count"
						>
							{section.key === 'no-date'
								? noRenewalDateTotal
								: isPaginated
									? `${section.rows.length} on this page`
									: section.rows.length}
						</span>
					</div>
					{#if section.subtitle}
						<p class="text-xs text-surface-500">{section.subtitle}</p>
					{/if}
				</div>
			</div>

			{#if section.rows.length === 0}
				<p
					class="rounded-container border border-dashed border-surface-300 bg-white p-6 text-center text-sm text-surface-600"
				>
					{hasFilters
						? 'No authorizations without a renewal date match your filters.'
						: 'No open authorizations without a renewal date.'}
				</p>
			{:else}
				<!-- Desktop table -->
				<div
					class="hidden overflow-visible card border border-surface-200 bg-white shadow-sm lg:block"
				>
					<div class="overflow-x-auto">
						<table class="table w-full text-left text-sm">
							<thead>
								<tr
									class="border-b border-surface-200 bg-surface-50 text-xs text-surface-600 uppercase"
								>
									<th scope="col" class="px-3 py-2 font-semibold">Patient</th>
									<th scope="col" class="px-3 py-2 font-semibold">Facility</th>
									<th scope="col" class="px-3 py-2 font-semibold">Insurance</th>
									<th scope="col" class="px-3 py-2 font-semibold">Auth #</th>
									<th scope="col" class="px-3 py-2 font-semibold">Qty</th>
									<th scope="col" class="px-3 py-2 font-semibold">Validity</th>
									<th scope="col" class="px-3 py-2 font-semibold">Renew on</th>
									<th scope="col" class="px-3 py-2 font-semibold">Method</th>
									<th scope="col" class="px-3 py-2 font-semibold">Renewal status</th>
									<th scope="col" class="px-3 py-2 text-right font-semibold">Actions</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-surface-100">
								{#each section.rows as row (row.id)}
									{@const rowDetailHref = detailHref(row.id)}
									<tr
										class="hover:bg-surface-50/70"
										data-testid="renewal-row"
										data-authorization-id={row.id}
										data-section={section.key}
									>
										<td class="px-3 py-2 align-middle">
											<div class="flex flex-col gap-0.5">
												<a
													href={rowDetailHref}
													class="font-medium text-primary-700 hover:underline"
												>
													{row.patient_last_name}, {row.patient_first_name}
												</a>
												{#if !row.patient_is_active}
													<span
														class="inline-flex w-fit items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900"
													>
														Archived patient
													</span>
												{/if}
											</div>
										</td>

										<td
											class="max-w-[180px] px-3 py-2 align-middle text-xs break-words text-surface-700"
										>
											{row.facility_name}
										</td>

										<td
											class="max-w-[180px] px-3 py-2 align-middle text-xs break-words text-surface-700"
										>
											{row.insurance_name}
										</td>

										<td class="px-3 py-2 align-middle font-mono text-xs break-all text-surface-800">
											{#if row.auth_number}
												{row.auth_number}
											{:else}
												<span class="font-sans text-surface-400">—</span>
											{/if}
										</td>

										<td class="px-3 py-2 align-middle text-xs text-surface-800 tabular-nums">
											{row.qty ?? '—'}
										</td>

										<td class="px-3 py-2 align-middle text-xs whitespace-nowrap text-surface-700">
											{#if row.start_date && row.end_date}
												<div class="flex flex-col leading-tight">
													<span>{formatDate(row.start_date)}</span>
													<span class="text-surface-500">to {formatDate(row.end_date)}</span>
												</div>
											{:else}
												<span class="text-surface-400">Not set</span>
											{/if}
										</td>

										<td class="px-3 py-2 align-middle text-xs whitespace-nowrap">
											<div class="flex flex-col items-start gap-0.5">
												{#if row.renew_on}
													<span
														class={row.is_overdue
															? 'font-semibold text-red-700'
															: 'text-surface-800'}
													>
														{formatDate(row.renew_on)}
													</span>
												{:else}
													<span class="text-surface-400">—</span>
												{/if}
												{#if section.key === 'earlier' && !row.is_overdue}
													<span
														class="text-[11px] text-sky-800"
														data-testid="not-yet-overdue-badge"
													>
														Not yet overdue
													</span>
												{/if}
											</div>
										</td>

										<td class="px-3 py-2 align-middle text-xs whitespace-nowrap text-surface-700">
											{row.request_method ?? '—'}
										</td>

										<td class="px-3 py-2 align-middle">
											<RenewalStatusBadge status={row.renewal_status} />
										</td>

										<td class="px-3 py-2 text-right align-middle whitespace-nowrap">
											{@render rowActionsMenu(row, rowDetailHref)}
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</div>

				<!-- Mobile / compact cards -->
				<div class="space-y-3 lg:hidden">
					{#each section.rows as row (row.id)}
						{@const rowDetailHref = detailHref(row.id)}
						<article
							class="space-y-3 card border border-surface-200 bg-white p-4 shadow-sm"
							data-testid="renewal-card"
							data-authorization-id={row.id}
							data-section={section.key}
						>
							<div class="flex items-start justify-between gap-2">
								<div class="min-w-0 space-y-1.5">
									<div class="flex flex-wrap items-center gap-2">
										<a
											href={rowDetailHref}
											class="text-base font-semibold break-words text-primary-700 hover:underline"
										>
											{row.patient_last_name}, {row.patient_first_name}
										</a>
										{#if !row.patient_is_active}
											<span
												class="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900"
											>
												Archived patient
											</span>
										{/if}
									</div>

									<RenewalStatusBadge status={row.renewal_status} />
								</div>

								<div class="shrink-0">
									{@render rowActionsMenu(row, rowDetailHref)}
								</div>
							</div>

							<dl
								class="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-surface-100 pt-3 text-xs sm:grid-cols-3"
							>
								<div class="col-span-2 min-w-0 sm:col-span-3">
									<dt class="text-surface-500">Facility</dt>
									<dd class="font-medium break-words text-surface-800">{row.facility_name}</dd>
								</div>
								<div class="col-span-2 min-w-0 sm:col-span-3">
									<dt class="text-surface-500">Insurance</dt>
									<dd class="font-medium break-words text-surface-800">{row.insurance_name}</dd>
								</div>
								<div class="min-w-0">
									<dt class="text-surface-500">Auth #</dt>
									<dd class="font-mono break-all text-surface-800">
										{row.auth_number ?? '—'}
									</dd>
								</div>
								<div>
									<dt class="text-surface-500">Approved qty</dt>
									<dd class="font-medium text-surface-800 tabular-nums">{row.qty ?? '—'}</dd>
								</div>
								<div>
									<dt class="text-surface-500">Method</dt>
									<dd class="font-medium text-surface-800">{row.request_method ?? '—'}</dd>
								</div>
								<div>
									<dt class="text-surface-500">Validity</dt>
									<dd class="font-medium text-surface-800">
										{formatValidity(row.start_date, row.end_date)}
									</dd>
								</div>
								<div>
									<dt class="text-surface-500">Renew on</dt>
									<dd class="font-medium {row.is_overdue ? 'text-red-700' : 'text-surface-800'}">
										{row.renew_on ? formatDate(row.renew_on) : '—'}
										{#if section.key === 'earlier' && !row.is_overdue}
											<span class="ml-1 font-normal text-sky-800">(Not yet overdue)</span>
										{/if}
									</dd>
								</div>
							</dl>
						</article>
					{/each}
				</div>
			{/if}
			{#if section.key === 'no-date'}
				{@render noDatePagination?.()}
			{/if}
		</section>
	{/each}
</div>

<ConfirmDialog
	manageFocus
	open={confirmation !== null && pendingKey === null}
	title={confirmation?.action === 'resetToRequested' ? 'Reset to Requested' : 'Close authorization'}
	message={confirmation?.action === 'resetToRequested'
		? 'The new authorization stays in Authorizations. Delete it there if it was created by mistake.'
		: confirmation
			? `Close ${confirmation.row.patient_last_name}, ${confirmation.row.patient_first_name}? This removes the authorization from Renewals and the open tracker.`
			: ''}
	confirmLabel={confirmation?.action === 'resetToRequested'
		? 'Reset to Requested'
		: 'Close authorization'}
	onconfirm={() => confirmFormRef?.requestSubmit()}
	oncancel={() => (confirmation = null)}
/>
