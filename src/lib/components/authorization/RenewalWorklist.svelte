<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import type { HTMLAnchorAttributes } from 'svelte/elements';
	import { Menu, Portal } from '@skeletonlabs/skeleton-svelte';
	import Archive from '@lucide/svelte/icons/archive';
	import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
	import History from '@lucide/svelte/icons/history';
	import MoreVertical from '@lucide/svelte/icons/more-vertical';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Send from '@lucide/svelte/icons/send';
	import { canReceiveRenewal, canUpdateAuthorization } from '$lib/authorization/permissions';
	import type { AuthorizationRenewalItem } from '$lib/authorization/types';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import { toastError, toastSuccess } from '$lib/toast';
	import { formatDate } from '$lib/utils';
	import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';

	let {
		earlierRows,
		selectedMonthRows,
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
	let closeTarget = $state<AuthorizationRenewalItem | null>(null);
	let requestFormRef = $state<HTMLFormElement>();
	let undoRequestFormRef = $state<HTMLFormElement>();
	let closeFormRef = $state<HTMLFormElement>();

	function detailHref(id: number): string {
		return `/authorizations/${id}?returnTo=${encodeURIComponent(returnTo)}`;
	}

	function canRequestRow(row: AuthorizationRenewalItem): boolean {
		return hasUpdate && !row.is_closed && row.progress === 'not_requested' && row.patient_is_active;
	}

	function canUndoRequestRow(row: AuthorizationRenewalItem): boolean {
		return hasUpdate && !row.is_closed && row.progress === 'requested';
	}

	function canReceiveRow(row: AuthorizationRenewalItem): boolean {
		return (
			hasReceive &&
			!row.is_closed &&
			row.renewal_received_at === null &&
			row.patient_is_active &&
			row.auth_number !== null &&
			row.qty !== null &&
			row.start_date !== null &&
			row.end_date !== null &&
			row.renew_on !== null
		);
	}

	function missingQtyForReceipt(row: AuthorizationRenewalItem): boolean {
		return (
			hasReceive &&
			!row.is_closed &&
			row.renewal_received_at === null &&
			row.patient_is_active &&
			row.qty === null
		);
	}

	function formatValidity(start: string | null, end: string | null): string {
		if (!start && !end) return 'Not set';
		return `${start ? formatDate(start) : '—'} – ${end ? formatDate(end) : '—'}`;
	}

	function openCloseConfirm(row: AuthorizationRenewalItem) {
		closeTarget = row;
	}

	function cancelCloseConfirm() {
		closeTarget = null;
	}

	function executeCloseConfirm() {
		if (!closeTarget) return;
		closeFormRef?.requestSubmit();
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
		} else if (value === 'close' && hasUpdate && !row.is_closed) {
			openCloseConfirm(row);
		}
	}

	function createRowEnhance(getKey: () => string, fallbackSuccess: string, onSettled?: () => void) {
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
				update: (options?: { reset?: boolean }) => Promise<void>;
			}) => {
				pendingKey = null;
				onSettled?.();
				if (result.type === 'success') {
					const msg =
						typeof result.data?.message === 'string' ? result.data.message : fallbackSuccess;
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
					await update({ reset: false });
				} else {
					await update({ reset: false });
				}
			};
		};
	}

	let sections = $derived.by(() => {
		const list: Array<{
			key: 'earlier' | 'selected';
			testId: string;
			title: string;
			subtitle: string;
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

		return list;
	});
</script>

<!-- Hidden enhanced mutation forms shared by desktop and mobile kebab menus -->
<form
	bind:this={requestFormRef}
	method="POST"
	action="?/request"
	class="hidden"
	use:enhance={createRowEnhance(
		() => (requestTarget ? `request:${requestTarget.id}` : 'request'),
		'Renewal marked as requested.',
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
	action="?/undoRequest"
	class="hidden"
	use:enhance={createRowEnhance(
		() => (undoRequestTarget ? `undoRequest:${undoRequestTarget.id}` : 'undoRequest'),
		'Renewal request undone.',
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
	bind:this={closeFormRef}
	method="POST"
	action="?/close"
	class="hidden"
	use:enhance={createRowEnhance(
		() => (closeTarget ? `close:${closeTarget.id}` : 'close'),
		'Authorization closed without renewal.',
		() => {
			closeTarget = null;
		}
	)}
>
	{#if closeTarget}
		<input type="hidden" name="id" value={closeTarget.id} />
		<input type="hidden" name="expected_updated_at" value={closeTarget.updated_at} />
	{/if}
</form>

{#snippet rowActionsMenu(row: AuthorizationRenewalItem, rowDetailHref: string)}
	{@const canRequest = canRequestRow(row)}
	{@const canUndoReq = canUndoRequestRow(row)}
	{@const rowCanReceive = canReceiveRow(row)}
	{@const rowMissingQty = missingQtyForReceipt(row)}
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
								<span>Receive renewal</span>
							</Menu.Item>
						{:else if rowMissingQty}
							<Menu.Item
								value="receive"
								disabled
								title="Add approved quantity on the authorization detail page before receiving a renewal."
								class="flex w-full cursor-not-allowed items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-400 opacity-60"
							>
								<CheckCircle2 class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Receive renewal</span>
							</Menu.Item>
						{/if}
						{#if hasUpdate && !row.is_closed}
							<Menu.Item
								value="close"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								<Archive class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Close without renewal</span>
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
	{#each sections as section (section.key)}
		<section class="space-y-3" data-testid={section.testId}>
			<div class="flex flex-wrap items-baseline justify-between gap-2">
				<div>
					<div class="flex flex-wrap items-center gap-2">
						<h2 class="text-lg font-semibold text-surface-900">{section.title}</h2>
						<span
							class="rounded-full border border-surface-300 bg-surface-100 px-2.5 py-0.5 text-xs font-semibold text-surface-700"
							data-testid="{section.key}-section-count"
						>
							{isPaginated ? `${section.rows.length} on this page` : section.rows.length}
						</span>
					</div>
					<p class="text-xs text-surface-500">{section.subtitle}</p>
				</div>
			</div>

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
								<th scope="col" class="px-3 py-2 font-semibold">Status</th>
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
											<a href={rowDetailHref} class="font-medium text-primary-700 hover:underline">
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
													class={row.is_overdue ? 'font-semibold text-red-700' : 'text-surface-800'}
												>
													{formatDate(row.renew_on)}
												</span>
											{:else}
												<span class="text-surface-400">—</span>
											{/if}
											{#if section.key === 'earlier' && !row.is_overdue}
												<span class="text-[11px] text-sky-800" data-testid="not-yet-overdue-badge">
													Not yet overdue
												</span>
											{/if}
										</div>
									</td>

									<td class="px-3 py-2 align-middle text-xs whitespace-nowrap text-surface-700">
										{row.request_method ?? '—'}
									</td>

									<td class="px-3 py-2 align-middle">
										<AuthorizationStatusBadge
											status={row.status}
											progress={row.progress}
											startsInFuture={row.starts_in_future}
											startDate={row.start_date}
											compact
										/>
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

								<AuthorizationStatusBadge
									status={row.status}
									progress={row.progress}
									startsInFuture={row.starts_in_future}
									startDate={row.start_date}
									compact
								/>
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
		</section>
	{/each}
</div>

<ConfirmDialog
	open={closeTarget !== null}
	title="Close without renewal"
	message={closeTarget
		? `Close ${closeTarget.patient_last_name}, ${closeTarget.patient_first_name} (${closeTarget.auth_number ?? `Authorization #${closeTarget.id}`}) without recording a renewal? This removes it from the renewal worklist and open tracker.`
		: ''}
	confirmLabel="Close without renewal"
	onconfirm={executeCloseConfirm}
	oncancel={cancelCloseConfirm}
/>
