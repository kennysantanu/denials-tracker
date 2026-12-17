<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import Archive from '@lucide/svelte/icons/archive';
	import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
	import History from '@lucide/svelte/icons/history';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Send from '@lucide/svelte/icons/send';
	import { canReceiveRenewal, canUpdateAuthorization } from '$lib/authorization/permissions';
	import type { AuthorizationRenewalItem } from '$lib/authorization/types';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import { toastError, toastSuccess } from '$lib/toast';
	import { formatDate } from '$lib/utils';
	import AuthorizationStatusBadge from './AuthorizationStatusBadge.svelte';
	import RenewalProgressBadge from './RenewalProgressBadge.svelte';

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
	let closeTarget = $state<AuthorizationRenewalItem | null>(null);
	let closeFormRef = $state<HTMLFormElement>();

	function detailHref(id: number): string {
		return `/authorizations/${id}?returnTo=${encodeURIComponent(returnTo)}`;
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

	function createRowEnhance(key: string, fallbackSuccess: string, clearCloseTarget = false) {
		return ({ cancel }: { cancel: () => void }) => {
			if (pendingKey !== null) {
				cancel();
				return;
			}
			pendingKey = key;
			return async ({
				result,
				update
			}: {
				result: { type: string; data?: Record<string, unknown> };
				update: (options?: { reset?: boolean }) => Promise<void>;
			}) => {
				pendingKey = null;
				if (clearCloseTarget) {
					closeTarget = null;
				}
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

<!-- Hidden close-without-renewal form triggered by confirmation dialog -->
<form
	bind:this={closeFormRef}
	method="POST"
	action="?/close"
	class="hidden"
	use:enhance={createRowEnhance(
		closeTarget ? `close:${closeTarget.id}` : 'close',
		'Authorization closed without renewal.',
		true
	)}
>
	{#if closeTarget}
		<input type="hidden" name="id" value={closeTarget.id} />
		<input type="hidden" name="expected_updated_at" value={closeTarget.updated_at} />
	{/if}
</form>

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
				class="hidden overflow-x-auto rounded-container border border-surface-200 bg-white shadow-sm lg:block"
			>
				<table class="w-full border-collapse text-left text-sm">
					<thead
						class="border-b border-surface-200 bg-surface-50 text-xs text-surface-600 uppercase"
					>
						<tr>
							<th scope="col" class="px-3 py-2.5 font-semibold">Patient</th>
							<th scope="col" class="px-3 py-2.5 font-semibold">Facility &amp; Insurance</th>
							<th scope="col" class="px-3 py-2.5 font-semibold">Auth # &amp; Member ID</th>
							<th scope="col" class="px-3 py-2.5 font-semibold">Qty</th>
							<th scope="col" class="px-3 py-2.5 font-semibold">Validity</th>
							<th scope="col" class="px-3 py-2.5 font-semibold">Renew on</th>
							<th scope="col" class="px-3 py-2.5 font-semibold">Method</th>
							<th scope="col" class="px-3 py-2.5 font-semibold">Progress &amp; Status</th>
							<th scope="col" class="px-3 py-2.5 text-right font-semibold">Actions</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-surface-200">
						{#each section.rows as row (row.id)}
							{@const rowDetailHref = detailHref(row.id)}
							{@const canRequest =
								hasUpdate &&
								!row.is_closed &&
								row.progress === 'not_requested' &&
								row.patient_is_active}
							{@const canUndoReq = hasUpdate && !row.is_closed && row.progress === 'requested'}
							{@const rowCanReceive = canReceiveRow(row)}
							{@const rowMissingQty = missingQtyForReceipt(row)}
							<tr
								class="align-top hover:bg-surface-50/70"
								data-testid="renewal-row"
								data-authorization-id={row.id}
								data-section={section.key}
							>
								<td class="px-3 py-3">
									<div class="space-y-1">
										<a href={rowDetailHref} class="font-semibold text-primary-700 hover:underline">
											{row.patient_last_name}, {row.patient_first_name}
										</a>
										{#if !row.patient_is_active}
											<div>
												<span
													class="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900"
												>
													Archived patient
												</span>
											</div>
										{/if}
									</div>
								</td>

								<td class="max-w-[14rem] px-3 py-3">
									<div class="font-medium break-words text-surface-900">{row.facility_name}</div>
									<div class="text-xs break-words text-surface-600">{row.insurance_name}</div>
								</td>

								<td class="px-3 py-3">
									<div class="font-mono text-xs font-semibold break-all text-surface-900">
										{row.auth_number ?? '—'}
									</div>
									<div class="font-mono text-xs break-all text-surface-500">
										{row.member_id ?? '—'}
									</div>
								</td>

								<td class="px-3 py-3 font-medium text-surface-900 tabular-nums">
									{row.qty ?? '—'}
								</td>

								<td class="px-3 py-3 text-xs whitespace-nowrap text-surface-800">
									{formatValidity(row.start_date, row.end_date)}
								</td>

								<td class="px-3 py-3 whitespace-nowrap">
									<div
										class="text-xs font-semibold {row.is_overdue
											? 'text-red-700'
											: 'text-surface-900'}"
									>
										{row.renew_on ? formatDate(row.renew_on) : '—'}
									</div>
									{#if section.key === 'earlier' && !row.is_overdue}
										<span
											class="mt-0.5 inline-flex rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-900"
											data-testid="not-yet-overdue-badge"
										>
											Not yet overdue
										</span>
									{/if}
								</td>

								<td class="px-3 py-3 text-xs text-surface-700">
									{row.request_method ?? '—'}
								</td>

								<td class="px-3 py-3">
									<div class="space-y-1.5">
										<RenewalProgressBadge progress={row.progress} compact />
										<AuthorizationStatusBadge
											status={row.status}
											startsInFuture={row.starts_in_future}
											isOverdue={row.is_overdue}
											showProgress={false}
											compact
										/>
									</div>
								</td>

								<td class="px-3 py-3">
									<div class="flex flex-wrap items-center justify-end gap-1.5">
										{#if canRequest}
											<form
												method="POST"
												action="?/request"
												use:enhance={createRowEnhance(
													`request:${row.id}`,
													'Renewal marked as requested.'
												)}
											>
												<input type="hidden" name="id" value={row.id} />
												<input type="hidden" name="expected_updated_at" value={row.updated_at} />
												<button
													type="submit"
													disabled={pendingKey !== null}
													class="btn preset-tonal-primary btn-sm whitespace-nowrap"
												>
													<Send class="h-3.5 w-3.5" aria-hidden="true" />
													<span>
														{pendingKey === `request:${row.id}` ? 'Marking...' : 'Mark requested'}
													</span>
												</button>
											</form>
										{:else if canUndoReq}
											<form
												method="POST"
												action="?/undoRequest"
												use:enhance={createRowEnhance(
													`undoRequest:${row.id}`,
													'Renewal request undone.'
												)}
											>
												<input type="hidden" name="id" value={row.id} />
												<input type="hidden" name="expected_updated_at" value={row.updated_at} />
												<button
													type="submit"
													disabled={pendingKey !== null}
													class="btn preset-tonal btn-sm whitespace-nowrap"
												>
													<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
													<span>
														{pendingKey === `undoRequest:${row.id}`
															? 'Undoing...'
															: 'Undo requested'}
													</span>
												</button>
											</form>
										{/if}

										{#if rowCanReceive}
											<button
												type="button"
												onclick={() => onReceive?.(row)}
												disabled={pendingKey !== null}
												class="btn preset-filled-primary-500 btn-sm whitespace-nowrap"
											>
												<CheckCircle2 class="h-3.5 w-3.5" aria-hidden="true" />
												<span>Receive renewal</span>
											</button>
										{:else if rowMissingQty}
											<button
												type="button"
												disabled
												title="Add approved quantity on the authorization detail page before receiving a renewal."
												class="btn preset-tonal btn-sm whitespace-nowrap opacity-60"
											>
												<CheckCircle2 class="h-3.5 w-3.5" aria-hidden="true" />
												<span>Receive renewal</span>
											</button>
										{/if}

										{#if hasUpdate && !row.is_closed}
											<button
												type="button"
												onclick={() => openCloseConfirm(row)}
												disabled={pendingKey !== null}
												class="btn preset-tonal btn-sm whitespace-nowrap"
											>
												<Archive class="h-3.5 w-3.5" aria-hidden="true" />
												<span>Close without renewal</span>
											</button>
										{/if}

										<a href={rowDetailHref} class="btn preset-tonal btn-sm whitespace-nowrap">
											<History class="h-3.5 w-3.5" aria-hidden="true" />
											<span>View history</span>
										</a>
									</div>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>

			<!-- Mobile / compact cards -->
			<div class="space-y-3 lg:hidden">
				{#each section.rows as row (row.id)}
					{@const rowDetailHref = detailHref(row.id)}
					{@const canRequest =
						hasUpdate &&
						!row.is_closed &&
						row.progress === 'not_requested' &&
						row.patient_is_active}
					{@const canUndoReq = hasUpdate && !row.is_closed && row.progress === 'requested'}
					{@const rowCanReceive = canReceiveRow(row)}
					{@const rowMissingQty = missingQtyForReceipt(row)}
					<article
						class="space-y-3 card border border-surface-200 bg-white p-4 shadow-sm"
						data-testid="renewal-card"
						data-authorization-id={row.id}
						data-section={section.key}
					>
						<div class="flex flex-wrap items-start justify-between gap-2">
							<div class="min-w-0 space-y-1">
								<div class="flex flex-wrap items-center gap-2">
									<a
										href={rowDetailHref}
										class="text-base font-semibold text-primary-700 hover:underline"
									>
										{row.patient_last_name}, {row.patient_first_name}
									</a>
									{#if !row.patient_is_active}
										<span
											class="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900"
										>
											Archived patient
										</span>
									{/if}
								</div>
								<p class="text-sm break-words text-surface-700">
									{row.facility_name} <span class="text-surface-300">•</span>
									{row.insurance_name}
								</p>
							</div>
							<div class="flex flex-wrap items-center gap-1.5">
								<RenewalProgressBadge progress={row.progress} compact />
								<AuthorizationStatusBadge
									status={row.status}
									startsInFuture={row.starts_in_future}
									isOverdue={row.is_overdue}
									showProgress={false}
									compact
								/>
							</div>
						</div>

						<dl
							class="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-surface-100 pt-3 text-xs sm:grid-cols-3"
						>
							<div>
								<dt class="text-surface-500">Auth #</dt>
								<dd class="font-mono font-semibold break-all text-surface-900">
									{row.auth_number ?? '—'}
								</dd>
							</div>
							<div>
								<dt class="text-surface-500">Member ID</dt>
								<dd class="font-mono break-all text-surface-900">{row.member_id ?? '—'}</dd>
							</div>
							<div>
								<dt class="text-surface-500">Approved qty</dt>
								<dd class="font-medium text-surface-900 tabular-nums">{row.qty ?? '—'}</dd>
							</div>
							<div>
								<dt class="text-surface-500">Validity</dt>
								<dd class="font-medium text-surface-900">
									{formatValidity(row.start_date, row.end_date)}
								</dd>
							</div>
							<div>
								<dt class="text-surface-500">Renew on</dt>
								<dd class="font-semibold {row.is_overdue ? 'text-red-700' : 'text-surface-900'}">
									{row.renew_on ? formatDate(row.renew_on) : '—'}
									{#if section.key === 'earlier' && !row.is_overdue}
										<span class="ml-1 font-normal text-sky-800">(Not yet overdue)</span>
									{/if}
								</dd>
							</div>
							<div>
								<dt class="text-surface-500">Method</dt>
								<dd class="font-medium text-surface-900">{row.request_method ?? '—'}</dd>
							</div>
						</dl>

						<div class="flex flex-wrap items-center gap-2 border-t border-surface-100 pt-3">
							{#if canRequest}
								<form
									method="POST"
									action="?/request"
									use:enhance={createRowEnhance(
										`request:${row.id}`,
										'Renewal marked as requested.'
									)}
								>
									<input type="hidden" name="id" value={row.id} />
									<input type="hidden" name="expected_updated_at" value={row.updated_at} />
									<button
										type="submit"
										disabled={pendingKey !== null}
										class="btn preset-tonal-primary btn-sm"
									>
										<Send class="h-3.5 w-3.5" aria-hidden="true" />
										<span>
											{pendingKey === `request:${row.id}` ? 'Marking...' : 'Mark requested'}
										</span>
									</button>
								</form>
							{:else if canUndoReq}
								<form
									method="POST"
									action="?/undoRequest"
									use:enhance={createRowEnhance(`undoRequest:${row.id}`, 'Renewal request undone.')}
								>
									<input type="hidden" name="id" value={row.id} />
									<input type="hidden" name="expected_updated_at" value={row.updated_at} />
									<button
										type="submit"
										disabled={pendingKey !== null}
										class="btn preset-tonal btn-sm"
									>
										<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
										<span>
											{pendingKey === `undoRequest:${row.id}` ? 'Undoing...' : 'Undo requested'}
										</span>
									</button>
								</form>
							{/if}

							{#if rowCanReceive}
								<button
									type="button"
									onclick={() => onReceive?.(row)}
									disabled={pendingKey !== null}
									class="btn preset-filled-primary-500 btn-sm"
								>
									<CheckCircle2 class="h-3.5 w-3.5" aria-hidden="true" />
									<span>Receive renewal</span>
								</button>
							{:else if rowMissingQty}
								<button
									type="button"
									disabled
									title="Add approved quantity on the authorization detail page before receiving a renewal."
									class="btn preset-tonal btn-sm opacity-60"
								>
									<CheckCircle2 class="h-3.5 w-3.5" aria-hidden="true" />
									<span>Receive renewal</span>
								</button>
							{/if}

							{#if hasUpdate && !row.is_closed}
								<button
									type="button"
									onclick={() => openCloseConfirm(row)}
									disabled={pendingKey !== null}
									class="btn preset-tonal btn-sm"
								>
									<Archive class="h-3.5 w-3.5" aria-hidden="true" />
									<span>Close without renewal</span>
								</button>
							{/if}

							<a href={rowDetailHref} class="btn preset-tonal btn-sm">
								<History class="h-3.5 w-3.5" aria-hidden="true" />
								<span>View history</span>
							</a>
						</div>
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
