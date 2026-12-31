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
		hasRenewalMembershipFilters,
		type RenewalUiFilters
	} from '$lib/authorization/filters';
	import { canReceiveRenewal } from '$lib/authorization/permissions';
	import {
		RENEWAL_STATUSES,
		RENEWAL_STATUS_LABELS,
		type AuthorizationRenewalItem,
		type RenewalStatus
	} from '$lib/authorization/types';
	import AuthorizationSubNav from '$lib/components/authorization/AuthorizationSubNav.svelte';
	import ReceiveRenewalForm, {
		type ReceiveRenewalErrors,
		type ReceiveRenewalValues
	} from '$lib/components/authorization/ReceiveRenewalForm.svelte';
	import RenewalWorklist from '$lib/components/authorization/RenewalWorklist.svelte';

	let { data, form } = $props();

	let actionError = $state<string | null>(null);
	let actionConflict = $state(false);
	let approvalMessage = $state<string | null>(null);

	let effectivePermissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canReceive = $derived(canReceiveRenewal(effectivePermissions));
	let canReadKnowledge = $derived(
		effectivePermissions['knowledge.read'] === true ||
			effectivePermissions['break_glass.admin'] === true ||
			!('knowledge.read' in effectivePermissions)
	);

	let datedPages = $derived(Math.ceil(data.datedTotal / data.filters.pageSize));
	let noDatePages = $derived(Math.ceil(data.noRenewalDateTotal / data.filters.pageSize));

	let currentReturnTo = $derived(renewalsHref());
	let printHref = $derived(buildRenewalPrintUrl(data.filters));
	let filtersActive = $derived(hasActiveRenewalFilters(data.filters, data.currentMonth));
	let hasFilters = $derived(hasRenewalMembershipFilters(data.filters));
	let prevMonthHref = $derived(renewalsHref({ month: shiftYearMonth(data.filters.month, -1) }));
	let nextMonthHref = $derived(renewalsHref({ month: shiftYearMonth(data.filters.month, 1) }));
	let receiveActionHref = $derived(
		`?/receive&${renewalsHref({ receive: data.receiveTarget?.id }).split('?')[1] ?? ''}`
	);

	let serverReceipt = $derived(
		form && 'success' in form && form.success && form.action === 'receive' ? form.message : null
	);
	let serverReceiveValues = $derived(
		(form as { receiveForm?: { data?: ReceiveRenewalValues } } | null)?.receiveForm?.data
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

	function renewalsHref(overrides: Partial<RenewalUiFilters> & { receive?: number | null } = {}) {
		return buildRenewalsUrl(data.filters, overrides, data.currentMonth);
	}

	async function navigateFilters(overrides: Partial<RenewalUiFilters>) {
		clearTransientErrors();
		await goto(renewalsHref(overrides), { keepFocus: true, noScroll: true });
	}

	async function handleFilterSubmit(event: SubmitEvent) {
		event.preventDefault();
		const formData = new FormData(event.currentTarget as HTMLFormElement);
		const rawMonth = String(formData.get('month') ?? '').trim();
		const rawFacility = String(formData.get('facilityId') ?? '').trim();
		const rawInsurance = String(formData.get('insuranceId') ?? '').trim();
		const renewalStatus = formData.get('renewalStatus') as RenewalStatus | '';

		await navigateFilters({
			month: rawMonth || data.filters.month,
			facilityId: rawFacility ? Number(rawFacility) : null,
			insuranceId: rawInsurance ? Number(rawInsurance) : null,
			renewalStatus: renewalStatus || null,
			includeEarlier: formData.get('includeEarlier') === 'true'
		});
	}

	function clearTransientErrors() {
		actionError = null;
		actionConflict = false;
		approvalMessage = null;
	}

	async function handlePageSizeChange(event: Event) {
		const size = Number((event.currentTarget as HTMLSelectElement).value);
		await navigateFilters({ pageSize: size });
	}

	async function handleOpenReceive(auth: AuthorizationRenewalItem) {
		clearTransientErrors();
		await goto(renewalsHref({ receive: auth.id }), { keepFocus: true });
	}

	async function handleCancelReceive() {
		await goto(currentReturnTo, { keepFocus: true, noScroll: true });
	}

	async function handleReceiveSuccess(message: string) {
		clearTransientErrors();
		approvalMessage = message;
		await goto(currentReturnTo, { keepFocus: true, noScroll: true, invalidateAll: true });
	}

	function handleActionSuccess() {
		actionError = null;
		actionConflict = false;
	}

	function handleActionError(msg: string, code?: string) {
		actionError = msg;
		actionConflict = code === 'stale_record' || code === 'already_received';
	}

	async function refreshWorklist() {
		actionError = null;
		actionConflict = false;
		await invalidateAll();
	}
</script>

<svelte:head>
	<title>Renewals — {data.monthLabel} | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-7xl space-y-5">
	<header class="flex flex-wrap items-end justify-between gap-4">
		<div>
			<h1 class="text-2xl font-bold tracking-tight text-surface-900">Authorizations</h1>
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
		<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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

			<label class="label">
				<span class="label-text text-xs font-medium">Renewal status</span>
				<select
					name="renewalStatus"
					value={data.filters.renewalStatus ?? ''}
					onchange={(e) => {
						const value = e.currentTarget.value as RenewalStatus | '';
						navigateFilters({ renewalStatus: value || null });
					}}
					class="select text-sm"
				>
					<option value="">All renewal statuses</option>
					{#each RENEWAL_STATUSES as status (status)}
						<option value={status}>{RENEWAL_STATUS_LABELS[status]}</option>
					{/each}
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
				<span>Include earlier renewals</span>
			</label>
			<input type="hidden" name="includeEarlierDefault" value="false" />

			<div class="flex flex-wrap items-center gap-2">
				<button type="submit" class="btn preset-filled-primary-500 btn-sm">Apply</button>
				{#if filtersActive}
					<a
						href="/authorizations/renewals"
						onclick={clearTransientErrors}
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

	{#if data.receiveTargetError && !serverReceipt}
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

	{#if approvalMessage || serverReceipt}
		<div
			class="flex items-center gap-2.5 rounded-base border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950"
			role="status"
		>
			<CheckCircle2 class="h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
			<span>{approvalMessage ?? serverReceipt}</span>
		</div>
	{/if}

	{#if data.receiveTarget && canReceive}
		<ReceiveRenewalForm
			authorization={data.receiveTarget}
			facilities={data.facilities}
			insurances={data.insurances}
			facilitiesLoadFailed={data.facilitiesLoadFailed}
			insurancesLoadFailed={data.insurancesLoadFailed}
			enableKnowledgeLinks={canReadKnowledge}
			action={receiveActionHref}
			initialValues={serverReceiveValues}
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
			<span class="font-semibold text-surface-900">{data.total}</span>
			{data.total === 1 ? 'authorization' : 'authorizations'}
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

	<RenewalWorklist
		earlierRows={data.earlierRows}
		selectedMonthRows={data.selectedMonthRows}
		noRenewalDateRows={data.noRenewalDateRows}
		noRenewalDateTotal={data.noRenewalDateTotal}
		monthLabel={data.monthLabel}
		monthStart={data.monthStart}
		today={data.today}
		includeEarlier={data.filters.includeEarlier}
		isPaginated={datedPages > 1}
		{hasFilters}
		{effectivePermissions}
		returnTo={currentReturnTo}
		onReceive={handleOpenReceive}
		onActionSuccess={handleActionSuccess}
		onActionError={handleActionError}
	>
		{#snippet datedPagination()}
			{@render pagination('page', datedPages, 'Dated renewals pagination')}
		{/snippet}
		{#snippet noDatePagination()}
			{@render pagination('noDatePage', noDatePages, 'No renewal date pagination')}
		{/snippet}
	</RenewalWorklist>
</div>

{#snippet pagination(key: 'page' | 'noDatePage', totalPages: number, label: string)}
	{@const currentPage = data.filters[key]}
	{#if totalPages > 1}
		<nav
			class="flex flex-wrap items-center justify-between gap-3 border-t border-surface-200 pt-4"
			aria-label={label}
		>
			<p class="text-xs text-surface-600">
				Page <span class="font-semibold text-surface-900">{currentPage}</span> of
				<span class="font-semibold text-surface-900">{totalPages}</span>
			</p>
			<div class="flex items-center gap-2">
				{#if currentPage > 1}
					<a
						href={renewalsHref({ [key]: currentPage - 1 })}
						onclick={clearTransientErrors}
						class="btn preset-tonal btn-sm"
						rel="prev"
					>
						<ChevronLeft class="h-4 w-4" aria-hidden="true" />
						<span>Previous</span>
					</a>
				{/if}
				{#if currentPage < totalPages}
					<a
						href={renewalsHref({ [key]: currentPage + 1 })}
						onclick={clearTransientErrors}
						class="btn preset-tonal btn-sm"
						rel="next"
					>
						<span>Next</span>
						<ChevronRight class="h-4 w-4" aria-hidden="true" />
					</a>
				{/if}
			</div>
		</nav>
	{/if}
{/snippet}
