<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Printer from '@lucide/svelte/icons/printer';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import {
		buildRenewalPrintUrl,
		buildRenewalsUrl,
		hasActiveRenewalFilters,
		type RenewalUiFilters
	} from '$lib/authorization/filters';
	import { canReceiveRenewal } from '$lib/authorization/permissions';
	import type {
		AuthorizationRenewalItem,
		AuthorizationStatus,
		RenewalProgress
	} from '$lib/authorization/types';
	import AuthorizationSubNav from '$lib/components/authorization/AuthorizationSubNav.svelte';
	import ReceiveRenewalForm, {
		type ReceiveRenewalErrors,
		type ReceiveRenewalSuccessPayload
	} from '$lib/components/authorization/ReceiveRenewalForm.svelte';
	import RenewalWorklist from '$lib/components/authorization/RenewalWorklist.svelte';

	let { data, form } = $props();

	let actionError = $state<string | null>(null);
	let actionConflict = $state(false);
	let recentReceipt = $state<ReceiveRenewalSuccessPayload | null>(null);

	let effectivePermissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canReceive = $derived(canReceiveRenewal(effectivePermissions));

	let totalPages = $derived(Math.max(1, Math.ceil(data.total / data.filters.pageSize)));
	let isPaginated = $derived(data.total > data.rows.length);
	let rangeStart = $derived(
		data.total === 0 || data.rows.length === 0
			? 0
			: (data.filters.page - 1) * data.filters.pageSize + 1
	);
	let rangeEnd = $derived(
		data.total === 0 || data.rows.length === 0
			? 0
			: Math.min(data.total, data.filters.page * data.filters.pageSize)
	);

	let currentReturnTo = $derived(buildRenewalsUrl(data.filters, {}, data.currentMonth));
	let printHref = $derived(buildRenewalPrintUrl(data.filters));
	let filtersActive = $derived(hasActiveRenewalFilters(data.filters, data.currentMonth));
	let prevMonthHref = $derived(
		buildRenewalsUrl(
			data.filters,
			{ month: shiftYearMonth(data.filters.month, -1), page: 1, receive: null },
			data.currentMonth
		)
	);
	let nextMonthHref = $derived(
		buildRenewalsUrl(
			data.filters,
			{ month: shiftYearMonth(data.filters.month, 1), page: 1, receive: null },
			data.currentMonth
		)
	);
	let includeEarlierHref = $derived(
		buildRenewalsUrl(
			data.filters,
			{ includeEarlier: true, page: 1, receive: null },
			data.currentMonth
		)
	);

	let serverReceiveErrors = $derived(
		((form as { receiveForm?: { errors?: ReceiveRenewalErrors } } | null)?.receiveForm?.errors ??
			{}) as ReceiveRenewalErrors
	);
	let serverReceiveFormError = $derived(
		(form as { receiveForm?: unknown; error?: unknown } | null)?.receiveForm &&
			typeof (form as { error?: unknown } | null)?.error === 'string'
			? (form as { error: string }).error
			: null
	);
	let serverReceiveFormCode = $derived(
		(form as { receiveForm?: unknown; code?: unknown } | null)?.receiveForm &&
			typeof (form as { code?: unknown } | null)?.code === 'string'
			? (form as { code: string }).code
			: null
	);

	function shiftYearMonth(month: string, delta: number): string {
		const [yearStr, monthStr] = month.split('-');
		const totalMonths = Number(yearStr) * 12 + (Number(monthStr) - 1) + delta;
		const nextYear = Math.floor(totalMonths / 12);
		const nextMonth = (totalMonths % 12) + 1;
		return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
	}

	async function navigateFilters(overrides: Partial<RenewalUiFilters>) {
		actionError = null;
		actionConflict = false;
		await goto(
			buildRenewalsUrl(data.filters, { ...overrides, page: 1, receive: null }, data.currentMonth),
			{ keepFocus: true, noScroll: true }
		);
	}

	async function handleFilterSubmit(event: SubmitEvent) {
		event.preventDefault();
		const formData = new FormData(event.currentTarget as HTMLFormElement);
		const rawMonth = String(formData.get('month') ?? '').trim();
		const rawFacility = String(formData.get('facilityId') ?? '').trim();
		const rawInsurance = String(formData.get('insuranceId') ?? '').trim();
		const rawProgress = String(formData.get('progress') ?? '').trim() as RenewalProgress | '';
		const rawStatus = String(formData.get('status') ?? '').trim() as AuthorizationStatus | '';
		const includeEarlier = formData.get('includeEarlier') === 'true';

		await navigateFilters({
			month: rawMonth || data.filters.month,
			facilityId: rawFacility ? Number(rawFacility) : null,
			insuranceId: rawInsurance ? Number(rawInsurance) : null,
			progress: rawProgress || null,
			status: rawStatus || null,
			includeEarlier
		});
	}

	function clearTransientErrors() {
		actionError = null;
		actionConflict = false;
	}

	function handleResetLinkClick() {
		actionError = null;
		actionConflict = false;
		recentReceipt = null;
	}

	async function goToPage(targetPage: number) {
		if (targetPage < 1 || targetPage > totalPages) return;
		await goto(
			buildRenewalsUrl(data.filters, { page: targetPage, receive: null }, data.currentMonth)
		);
	}

	async function handlePageSizeChange(event: Event) {
		const size = Number((event.target as HTMLSelectElement).value);
		if (!Number.isSafeInteger(size) || size < 1 || size > 100) return;
		await goto(
			buildRenewalsUrl(data.filters, { pageSize: size, page: 1, receive: null }, data.currentMonth)
		);
	}

	async function handleOpenReceive(auth: AuthorizationRenewalItem) {
		actionError = null;
		actionConflict = false;
		recentReceipt = null;
		await goto(buildRenewalsUrl(data.filters, { receive: auth.id }, data.currentMonth), {
			keepFocus: true,
			noScroll: false
		});
	}

	async function handleCancelReceive() {
		await goto(buildRenewalsUrl(data.filters, { receive: null }, data.currentMonth), {
			keepFocus: true,
			noScroll: true
		});
	}

	async function handleReceiveSuccess(payload: ReceiveRenewalSuccessPayload) {
		actionError = null;
		actionConflict = false;
		recentReceipt = payload;
		await goto(buildRenewalsUrl(data.filters, { receive: null }, data.currentMonth), {
			keepFocus: true,
			noScroll: true,
			invalidateAll: true
		});
	}

	function handleActionSuccess() {
		actionError = null;
		actionConflict = false;
	}

	function handleActionError(msg: string, code?: string) {
		actionError = msg;
		actionConflict = code === 'stale_record' || code === 'stale_successor';
	}

	async function refreshWorklist() {
		actionError = null;
		actionConflict = false;
		await invalidateAll();
	}

	function detailHref(id: number): string {
		return `/authorizations/${id}?returnTo=${encodeURIComponent(currentReturnTo)}`;
	}
</script>

<svelte:head>
	<title>Renewals — {data.monthLabel} | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-7xl space-y-5">
	<header class="flex flex-wrap items-end justify-between gap-4">
		<div>
			<h1 class="text-2xl font-bold tracking-tight text-surface-900">Authorizations</h1>
			<p class="text-sm text-surface-500">
				Manage monthly dialysis renewal requests, receipts, and earlier outstanding approvals.
			</p>
		</div>

		<a href={printHref} class="btn preset-filled-primary-500" data-testid="print-renewal-list-link">
			<Printer class="h-4 w-4" aria-hidden="true" />
			<span>Print renewal list</span>
		</a>
	</header>

	<AuthorizationSubNav active="renewals" />

	<!-- Worklist filter bar -->
	<form
		method="GET"
		action="/authorizations/renewals"
		onsubmit={handleFilterSubmit}
		class="space-y-4 card border border-surface-200 bg-white p-4 shadow-sm"
		aria-label="Renewal worklist filters"
		data-testid="renewal-filters"
	>
		{#if data.filters.pageSize !== 25}
			<input type="hidden" name="pageSize" value={data.filters.pageSize} />
		{/if}
		<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
			<!-- Month picker with prev/next -->
			<div class="space-y-1">
				<label for="renewal-month-input" class="block text-xs font-medium text-surface-700">
					Renewal month
				</label>
				<div class="flex items-center gap-1">
					<a
						href={prevMonthHref}
						onclick={clearTransientErrors}
						class="btn preset-tonal p-2"
						aria-label="Previous month"
						title="Previous month"
					>
						<ChevronLeft class="h-4 w-4" aria-hidden="true" />
					</a>
					<input
						id="renewal-month-input"
						name="month"
						type="month"
						value={data.filters.month}
						onchange={(e) => {
							const val = (e.currentTarget as HTMLInputElement).value;
							if (val) navigateFilters({ month: val });
						}}
						class="input min-w-0 flex-1 text-sm"
					/>
					<a
						href={nextMonthHref}
						onclick={clearTransientErrors}
						class="btn preset-tonal p-2"
						aria-label="Next month"
						title="Next month"
					>
						<ChevronRight class="h-4 w-4" aria-hidden="true" />
					</a>
				</div>
			</div>

			<!-- Facility -->
			<label class="label">
				<span class="label-text text-xs font-medium">Facility</span>
				<select
					name="facilityId"
					value={data.filters.facilityId !== null ? String(data.filters.facilityId) : ''}
					onchange={(e) => {
						const val = (e.currentTarget as HTMLSelectElement).value;
						navigateFilters({ facilityId: val ? Number(val) : null });
					}}
					class="select text-sm"
				>
					<option value="">All facilities</option>
					{#each data.facilities as facility (facility.id)}
						<option value={String(facility.id)}>{facility.name}</option>
					{/each}
				</select>
			</label>

			<!-- Insurance -->
			<label class="label">
				<span class="label-text text-xs font-medium">Insurance</span>
				<select
					name="insuranceId"
					value={data.filters.insuranceId !== null ? String(data.filters.insuranceId) : ''}
					onchange={(e) => {
						const val = (e.currentTarget as HTMLSelectElement).value;
						navigateFilters({ insuranceId: val ? Number(val) : null });
					}}
					class="select text-sm"
				>
					<option value="">All insurances</option>
					{#each data.insurances as insurance (insurance.id)}
						<option value={String(insurance.id)}>{insurance.name}</option>
					{/each}
				</select>
			</label>

			<!-- Progress -->
			<label class="label">
				<span class="label-text text-xs font-medium">Renewal progress</span>
				<select
					name="progress"
					value={data.filters.progress ?? ''}
					onchange={(e) => {
						const val = (e.currentTarget as HTMLSelectElement).value as RenewalProgress | '';
						navigateFilters({ progress: val || null });
					}}
					class="select text-sm"
				>
					<option value="">Not requested &amp; Requested</option>
					<option value="not_requested">Not requested</option>
					<option value="requested">Requested</option>
				</select>
			</label>

			<!-- Status -->
			<label class="label">
				<span class="label-text text-xs font-medium">Authorization status</span>
				<select
					name="status"
					value={data.filters.status ?? ''}
					onchange={(e) => {
						const val = (e.currentTarget as HTMLSelectElement).value as AuthorizationStatus | '';
						navigateFilters({ status: val || null });
					}}
					class="select text-sm"
				>
					<option value="">All open statuses</option>
					<option value="active">Active</option>
					<option value="expiring_soon">Expiring soon</option>
					<option value="renewal_due">Renewal due</option>
					<option value="expired">Expired</option>
				</select>
			</label>
		</div>

		<div class="flex flex-wrap items-center justify-between gap-3 border-t border-surface-100 pt-3">
			<label class="flex items-center gap-2 text-sm text-surface-800">
				<input
					type="checkbox"
					name="includeEarlier"
					value="true"
					checked={data.filters.includeEarlier}
					onchange={(e) =>
						navigateFilters({ includeEarlier: (e.currentTarget as HTMLInputElement).checked })}
					class="checkbox"
				/>
				<span>Include earlier outstanding renewals</span>
			</label>
			<input type="hidden" name="includeEarlierDefault" value="false" />

			<div class="flex flex-wrap items-center gap-2">
				<button type="submit" class="btn preset-filled-primary-500 btn-sm">Apply</button>
				{#if filtersActive}
					<a
						href="/authorizations/renewals"
						onclick={handleResetLinkClick}
						class="btn preset-tonal btn-sm"
					>
						<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
						<span>Reset filters</span>
					</a>
				{/if}
			</div>
		</div>
	</form>

	{#if data.loadError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			{data.loadError}
		</div>
	{/if}

	{#if data.receiveTargetError}
		<div
			class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"
			role="alert"
			data-testid="receive-target-error"
		>
			{data.receiveTargetError}
		</div>
	{/if}

	{#if actionError}
		<div
			class="flex flex-wrap items-center justify-between gap-3 rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			<span>{actionError}</span>
			{#if actionConflict}
				<button type="button" onclick={refreshWorklist} class="btn preset-tonal-error btn-sm">
					Refresh worklist
				</button>
			{/if}
		</div>
	{/if}

	{#if recentReceipt}
		<div
			class="flex flex-wrap items-center justify-between gap-3 rounded-base border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950"
			role="status"
			data-testid="recent-receipt-banner"
		>
			<div class="flex items-start gap-2.5">
				<CheckCircle2 class="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
				<div>
					<p class="font-semibold">
						Renewal received
						{#if recentReceipt.successorAuthNumber}
							— Auth #{recentReceipt.successorAuthNumber}
						{:else}
							— Pending approval created
						{/if}
					</p>
					<p class="mt-0.5 text-xs text-emerald-900">
						The predecessor has been closed and removed from outstanding renewals.
					</p>
				</div>
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<a
					href={detailHref(recentReceipt.successorId)}
					class="btn preset-filled-primary-500 btn-sm"
					data-testid="view-new-successor-link"
				>
					View new approval
				</a>
				<a
					href={detailHref(recentReceipt.predecessorId)}
					class="btn preset-tonal btn-sm"
					data-testid="view-closed-predecessor-link"
				>
					View predecessor
				</a>
				<button
					type="button"
					onclick={() => (recentReceipt = null)}
					class="btn preset-tonal btn-sm"
				>
					Dismiss
				</button>
			</div>
		</div>
	{/if}

	{#if data.receiveTarget && canReceive}
		<ReceiveRenewalForm
			predecessor={data.receiveTarget}
			facilities={data.facilities}
			insurances={data.insurances}
			facilitiesLoadFailed={data.facilitiesLoadFailed}
			insurancesLoadFailed={data.insurancesLoadFailed}
			action="?/receive"
			errors={serverReceiveErrors}
			formError={serverReceiveFormError}
			formErrorCode={serverReceiveFormCode}
			onCancel={handleCancelReceive}
			onSuccess={handleReceiveSuccess}
		/>
	{/if}

	<!-- Result summary & page size -->
	<div class="flex flex-wrap items-center justify-between gap-3 text-sm text-surface-600">
		<p data-testid="renewal-result-count">
			{#if data.total === 0}
				Showing 0 outstanding renewals for <span class="font-semibold text-surface-900"
					>{data.monthLabel}</span
				>
			{:else if data.rows.length === 0}
				Showing 0 of <span class="font-semibold text-surface-900">{data.total}</span>
				{data.total === 1 ? 'outstanding renewal' : 'outstanding renewals'} (page
				{data.filters.page} of {totalPages})
			{:else if isPaginated}
				Showing <span class="font-semibold text-surface-900">{rangeStart}–{rangeEnd}</span> of
				<span class="font-semibold text-surface-900">{data.total}</span>
				{data.total === 1 ? 'outstanding renewal' : 'outstanding renewals'}
				(on this page: {data.earlierRows.length} earlier, {data.selectedMonthRows.length} in
				{data.monthLabel})
			{:else}
				Showing <span class="font-semibold text-surface-900">{rangeStart}–{rangeEnd}</span> of
				<span class="font-semibold text-surface-900">{data.total}</span>
				{data.total === 1 ? 'outstanding renewal' : 'outstanding renewals'}
				({data.earlierRows.length} earlier, {data.selectedMonthRows.length} in {data.monthLabel})
			{/if}
		</p>

		<label class="flex items-center gap-2 text-xs text-surface-600">
			<span>Per page</span>
			<select
				aria-label="Renewals per page"
				value={String(data.filters.pageSize)}
				onchange={handlePageSizeChange}
				class="select w-20 py-1 text-xs"
			>
				<option value="25">25</option>
				<option value="50">50</option>
				<option value="100">100</option>
			</select>
		</label>
	</div>

	{#if data.rows.length === 0 && !data.loadError}
		<div
			class="rounded-container border-2 border-dashed border-surface-300 bg-white p-10 text-center"
			data-testid="renewals-empty-state"
		>
			<h2 class="text-base font-semibold text-surface-900">
				No outstanding renewals for {data.monthLabel}
			</h2>
			<p class="mx-auto mt-1 max-w-md text-sm text-surface-500">
				{#if filtersActive}
					No open renewals match your current filters. Try clearing filters or checking another
					month.
				{:else}
					All scheduled renewals through {data.monthLabel} are closed, received, or have no matching open
					approvals.
				{/if}
			</p>
			<div class="mt-4 flex flex-wrap justify-center gap-2">
				{#if !data.filters.includeEarlier}
					<a
						href={includeEarlierHref}
						onclick={clearTransientErrors}
						class="btn preset-tonal-primary btn-sm"
					>
						Include earlier outstanding renewals
					</a>
				{/if}
				{#if filtersActive}
					<a
						href="/authorizations/renewals"
						onclick={handleResetLinkClick}
						class="btn preset-filled-primary-500 btn-sm"
					>
						Reset filters
					</a>
				{/if}
			</div>
		</div>
	{:else if data.rows.length > 0}
		<RenewalWorklist
			earlierRows={data.earlierRows}
			selectedMonthRows={data.selectedMonthRows}
			monthLabel={data.monthLabel}
			monthStart={data.monthStart}
			today={data.today}
			includeEarlier={data.filters.includeEarlier}
			{isPaginated}
			{effectivePermissions}
			returnTo={currentReturnTo}
			onReceive={handleOpenReceive}
			onActionSuccess={handleActionSuccess}
			onActionError={handleActionError}
		/>

		{#if totalPages > 1}
			<nav
				class="flex flex-wrap items-center justify-between gap-3 border-t border-surface-200 pt-4"
				aria-label="Renewal worklist pagination"
			>
				<p class="text-xs text-surface-600">
					Page <span class="font-semibold text-surface-900">{data.filters.page}</span> of
					<span class="font-semibold text-surface-900">{totalPages}</span>
				</p>
				<div class="flex items-center gap-2">
					<button
						type="button"
						onclick={() => goToPage(data.filters.page - 1)}
						disabled={data.filters.page <= 1}
						class="btn preset-tonal btn-sm"
					>
						<ChevronLeft class="h-4 w-4" aria-hidden="true" />
						<span>Previous</span>
					</button>
					<button
						type="button"
						onclick={() => goToPage(data.filters.page + 1)}
						disabled={data.filters.page >= totalPages}
						class="btn preset-tonal btn-sm"
					>
						<span>Next</span>
						<ChevronRight class="h-4 w-4" aria-hidden="true" />
					</button>
				</div>
			</nav>
		{/if}
	{/if}
</div>
