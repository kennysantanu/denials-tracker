<script lang="ts">
	import { untrack } from 'svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Search from '@lucide/svelte/icons/search';
	import X from '@lucide/svelte/icons/x';
	import {
		countAdvancedTrackerFilters,
		hasActiveTrackerFilters,
		type RenewalWindow,
		type TrackerUiFilters
	} from '$lib/authorization/filters';
	import {
		AUTHORIZATION_STATUSES,
		AUTHORIZATION_STATUS_LABELS,
		RENEWAL_PROGRESSES,
		RENEWAL_PROGRESS_LABELS,
		type AuthorizationStatus,
		type ClosedFilter,
		type FacilityRow,
		type RenewalProgress
	} from '$lib/authorization/types';

	let {
		filters,
		facilities,
		insurances,
		onApply,
		onClear
	}: {
		filters: TrackerUiFilters;
		facilities: FacilityRow[];
		insurances: { id: number; name: string }[];
		onApply: (next: TrackerUiFilters) => void;
		onClear: () => void;
	} = $props();

	const panelId = $props.id();
	let expanded = $state(untrack(() => countAdvancedTrackerFilters(filters) > 0));
	let advancedCount = $derived(countAdvancedTrackerFilters(filters));

	let search = $derived(filters.search);
	let facilityId = $derived(filters.facilityId !== null ? String(filters.facilityId) : '');
	let insuranceId = $derived(filters.insuranceId !== null ? String(filters.insuranceId) : '');
	let closed = $derived<ClosedFilter>(filters.closed);
	let status = $derived<AuthorizationStatus | ''>(filters.status ?? '');
	let progress = $derived<RenewalProgress | ''>(filters.progress ?? '');
	let windowMode = $derived<RenewalWindow | ''>(filters.window);
	let renewFrom = $derived(filters.renewFrom);
	let renewTo = $derived(filters.renewTo);
	let invalidRangeFor = $state.raw<TrackerUiFilters | null>(null);

	let showClear = $derived(hasActiveTrackerFilters(filters));

	function buildNextFilters(overrides: Partial<TrackerUiFilters> = {}): TrackerUiFilters {
		const activeWindow = overrides.window !== undefined ? overrides.window : windowMode;
		const isOverdue = activeWindow === 'overdue';
		return {
			...filters,
			search: search.trim(),
			facilityId: facilityId ? Number(facilityId) : null,
			insuranceId: insuranceId ? Number(insuranceId) : null,
			closed: isOverdue ? 'open' : closed,
			status: status || null,
			progress: progress || null,
			overdue: isOverdue,
			window: activeWindow,
			renewFrom: activeWindow === 'custom' ? renewFrom : '',
			renewTo: activeWindow === 'custom' ? renewTo : '',
			page: 1,
			...overrides
		};
	}

	function submitFilters(event?: SubmitEvent) {
		event?.preventDefault();
		invalidRangeFor = null;

		if (windowMode === 'custom' && renewFrom && renewTo && renewFrom > renewTo) {
			invalidRangeFor = filters;
			return;
		}

		onApply(buildNextFilters());
	}

	function selectWindow(nextWindow: RenewalWindow | '') {
		invalidRangeFor = null;
		windowMode = nextWindow;
		if (nextWindow === 'overdue') {
			closed = 'open';
		}
		if (nextWindow !== 'custom') {
			renewFrom = '';
			renewTo = '';
			onApply(buildNextFilters({ window: nextWindow, overdue: nextWindow === 'overdue' }));
		}
	}

	function handleSelectChange() {
		if (windowMode === 'overdue' && closed !== 'open') {
			windowMode = '';
		}
		submitFilters();
	}

	function clearSearchText() {
		search = '';
		submitFilters();
	}
</script>

<form
	method="GET"
	action="/authorizations"
	onsubmit={submitFilters}
	class="card border border-surface-200 bg-white p-3 shadow-sm"
	aria-label="Filter authorizations"
>
	{#if filters.patientId !== null}
		<input type="hidden" name="patientId" value={filters.patientId} />
	{/if}
	{#if filters.sort !== null}
		<input type="hidden" name="sort" value={filters.sort} />
		<input type="hidden" name="dir" value={filters.dir} />
	{/if}
	{#if filters.pageSize !== 25}
		<input type="hidden" name="pageSize" value={filters.pageSize} />
	{/if}
	{#if windowMode === 'overdue'}
		<input type="hidden" name="overdue" value="1" />
	{:else if windowMode === 'this_month' || windowMode === 'next_30_days'}
		<input type="hidden" name="window" value={windowMode} />
	{/if}
	<div class="flex flex-wrap items-center gap-2">
		<div class="min-w-0 grow basis-full sm:basis-64">
			<label class="label">
				<span class="sr-only">Search</span>
				<div class="relative flex items-center">
					<Search
						class="pointer-events-none absolute left-3 h-4 w-4 text-surface-400"
						aria-hidden="true"
					/>
					<input
						name="search"
						type="search"
						bind:value={search}
						placeholder="Patient name, auth #, or member ID"
						class="input py-1.5 pr-8 pl-9 text-sm"
					/>
					{#if search}
						<button
							type="button"
							onclick={clearSearchText}
							class="absolute right-2 rounded p-1 text-surface-400 hover:text-surface-700"
							aria-label="Clear search"
						>
							<X class="h-3.5 w-3.5" aria-hidden="true" />
						</button>
					{/if}
				</div>
			</label>
		</div>

		<button
			type="button"
			onclick={() => (expanded = !expanded)}
			aria-expanded={expanded}
			aria-controls={panelId}
			data-testid="authorization-advanced-filters-toggle"
			class="btn preset-tonal btn-sm whitespace-nowrap"
		>
			More filters{advancedCount ? ` (${advancedCount})` : ''}
			<ChevronDown class="h-4 w-4 {expanded ? 'rotate-180' : ''}" aria-hidden="true" />
		</button>
		<button type="submit" class="btn preset-filled-primary-500 btn-sm">Apply</button>
	</div>

	<div
		id={panelId}
		hidden={!expanded}
		data-testid="authorization-advanced-filters-panel"
		class="mt-3 space-y-3 border-t border-surface-100 pt-3"
	>
		<div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
			<!-- Facility -->
			<div>
				<label class="label">
					<span class="label-text text-xs font-medium text-surface-600">Facility</span>
					<select
						name="facilityId"
						bind:value={facilityId}
						onchange={handleSelectChange}
						class="select text-sm"
					>
						<option value="">All facilities</option>
						{#each facilities as facility (facility.id)}
							<option value={String(facility.id)}>{facility.name}</option>
						{/each}
					</select>
				</label>
			</div>

			<!-- Insurance -->
			<div>
				<label class="label">
					<span class="label-text text-xs font-medium text-surface-600">Insurance</span>
					<select
						name="insuranceId"
						bind:value={insuranceId}
						onchange={handleSelectChange}
						class="select text-sm"
					>
						<option value="">All insurances</option>
						{#each insurances as insurance (insurance.id)}
							<option value={String(insurance.id)}>{insurance.name}</option>
						{/each}
					</select>
				</label>
			</div>

			<!-- Closure state -->
			<div>
				<label class="label">
					<span class="label-text text-xs font-medium text-surface-600">Records</span>
					<select
						name="closed"
						bind:value={closed}
						onchange={handleSelectChange}
						class="select text-sm"
					>
						<option value="all">All records</option>
						<option value="open">Open only</option>
						<option value="closed">Closed only</option>
					</select>
				</label>
			</div>

			<!-- Derived status -->
			<div>
				<label class="label">
					<span class="label-text text-xs font-medium text-surface-600">Status</span>
					<select
						name="status"
						bind:value={status}
						onchange={handleSelectChange}
						class="select text-sm"
					>
						<option value="">All statuses</option>
						{#each AUTHORIZATION_STATUSES as st (st)}
							<option value={st}>{AUTHORIZATION_STATUS_LABELS[st]}</option>
						{/each}
					</select>
				</label>
			</div>
			<label class="label">
				<span class="label-text text-xs font-medium text-surface-600">Renewal progress</span>
				<select
					name="progress"
					bind:value={progress}
					onchange={handleSelectChange}
					class="select text-sm"
				>
					<option value="">All progress</option>
					{#each RENEWAL_PROGRESSES as prog (prog)}
						<option value={prog}>{RENEWAL_PROGRESS_LABELS[prog]}</option>
					{/each}
				</select>
			</label>
		</div>

		<div class="flex flex-wrap items-center justify-between gap-2">
			<div class="flex flex-wrap items-center gap-2">
				<span class="text-xs font-medium text-surface-600">Renewal window:</span>
				<button
					type="button"
					onclick={() => selectWindow('')}
					aria-pressed={windowMode === ''}
					class="btn btn-sm {windowMode === '' ? 'preset-filled-primary-500' : 'preset-tonal'}"
				>
					All dates
				</button>
				<button
					type="button"
					onclick={() => selectWindow('overdue')}
					aria-pressed={windowMode === 'overdue'}
					class="btn btn-sm {windowMode === 'overdue' ? 'preset-filled-error-500' : 'preset-tonal'}"
				>
					Overdue
				</button>
				<button
					type="button"
					onclick={() => selectWindow('this_month')}
					aria-pressed={windowMode === 'this_month'}
					class="btn btn-sm {windowMode === 'this_month'
						? 'preset-filled-primary-500'
						: 'preset-tonal'}"
				>
					This month
				</button>
				<button
					type="button"
					onclick={() => selectWindow('next_30_days')}
					aria-pressed={windowMode === 'next_30_days'}
					class="btn btn-sm {windowMode === 'next_30_days'
						? 'preset-filled-primary-500'
						: 'preset-tonal'}"
				>
					Next 30 days
				</button>
				<button
					type="button"
					onclick={() => selectWindow('custom')}
					aria-pressed={windowMode === 'custom'}
					class="btn btn-sm {windowMode === 'custom'
						? 'preset-filled-primary-500'
						: 'preset-tonal'}"
				>
					Custom range
				</button>
			</div>

			{#if showClear}
				<button type="button" onclick={onClear} class="btn preset-tonal btn-sm">
					Clear filters
				</button>
			{/if}
		</div>

		{#if windowMode === 'custom'}
			<div
				class="grid gap-3 rounded-base border border-surface-200 bg-surface-50 p-3 sm:grid-cols-2"
			>
				<label class="label">
					<span class="label-text text-xs font-medium text-surface-600">Renew from (inclusive)</span
					>
					<input
						name="renewFrom"
						type="date"
						bind:value={renewFrom}
						class="input bg-white text-sm"
					/>
				</label>
				<label class="label">
					<span class="label-text text-xs font-medium text-surface-600"
						>Renew through (inclusive)</span
					>
					<input name="renewTo" type="date" bind:value={renewTo} class="input bg-white text-sm" />
				</label>
			</div>
		{/if}
	</div>

	{#if invalidRangeFor === filters}
		<p class="mt-2 text-xs text-error-600" role="alert">
			Renew through date must be on or after renew from date.
		</p>
	{/if}
</form>
