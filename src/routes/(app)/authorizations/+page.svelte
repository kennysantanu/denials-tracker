<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import Plus from '@lucide/svelte/icons/plus';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import {
		buildTrackerUrl,
		hasActiveTrackerFilters,
		type TrackerUiFilters
	} from '$lib/authorization/filters';
	import { canCreateAuthorization } from '$lib/authorization/permissions';
	import {
		AUTHORIZATION_SORT_COLUMNS,
		type AuthorizationSortDirection,
		type AuthorizationSortKey
	} from '$lib/authorization/types';
	import AuthorizationCard from '$lib/components/authorization/AuthorizationCard.svelte';
	import AuthorizationFilters from '$lib/components/authorization/AuthorizationFilters.svelte';
	import AuthorizationSubNav from '$lib/components/authorization/AuthorizationSubNav.svelte';
	import AuthorizationTable from '$lib/components/authorization/AuthorizationTable.svelte';

	let { data } = $props();

	let actionError = $state<string | null>(null);
	let actionConflict = $state(false);

	let effectivePermissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canCreate = $derived(canCreateAuthorization(effectivePermissions));

	let totalPages = $derived(Math.max(1, Math.ceil(data.total / data.filters.pageSize)));
	let isOutOfRangePage = $derived(
		data.total > 0 && data.authorizations.length === 0 && data.filters.page > totalPages
	);
	let rangeStart = $derived(
		data.total === 0 || data.authorizations.length === 0
			? 0
			: (data.filters.page - 1) * data.filters.pageSize + 1
	);
	let rangeEnd = $derived(
		data.total === 0 || data.authorizations.length === 0
			? 0
			: Math.min(data.total, data.filters.page * data.filters.pageSize)
	);
	let currentReturnTo = $derived(buildTrackerUrl(data.filters));
	let filtersActive = $derived(hasActiveTrackerFilters(data.filters));
	let directionLabel = $derived(data.filters.dir === 'asc' ? 'Ascending' : 'Descending');

	let newAuthHref = $derived(
		currentReturnTo !== '/authorizations'
			? `/authorizations/new?returnTo=${encodeURIComponent(currentReturnTo)}`
			: '/authorizations/new'
	);

	async function applyFilters(next: TrackerUiFilters) {
		actionError = null;
		actionConflict = false;
		await goto(buildTrackerUrl(next), { keepFocus: true, noScroll: true });
	}

	async function clearFilters() {
		actionError = null;
		actionConflict = false;
		await goto('/authorizations');
	}

	async function goToPage(targetPage: number) {
		if (targetPage < 1 || targetPage > totalPages) return;
		await goto(buildTrackerUrl(data.filters, { page: targetPage }));
	}

	async function changeSort(sort: AuthorizationSortKey | null, dir: AuthorizationSortDirection) {
		await goto(buildTrackerUrl(data.filters, { sort, dir, page: 1 }), {
			keepFocus: true,
			noScroll: true
		});
	}

	async function handlePageSizeChange(event: Event) {
		const size = Number((event.target as HTMLSelectElement).value);
		if (!Number.isSafeInteger(size) || size < 1 || size > 100) return;
		await goto(buildTrackerUrl(data.filters, { pageSize: size, page: 1 }));
	}

	async function showClosedRecords() {
		await goto(buildTrackerUrl(data.filters, { closed: 'all', page: 1 }));
	}

	function handleActionSuccess() {
		actionError = null;
		actionConflict = false;
	}

	function handleActionError(msg: string, code?: string) {
		actionError = msg;
		actionConflict = code === 'stale_record';
	}

	async function refreshList() {
		actionError = null;
		actionConflict = false;
		await invalidateAll();
	}
</script>

<svelte:head>
	<title>Authorizations | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-7xl space-y-5">
	<header class="flex flex-wrap items-end justify-between gap-4">
		<div>
			<h1 class="text-2xl font-bold tracking-tight text-surface-900">Authorizations</h1>
			<p class="text-sm text-surface-500">
				Track dialysis authorization periods, approval status, and renewal dates.
			</p>
		</div>

		{#if canCreate}
			<a href={newAuthHref} class="btn preset-filled-primary-500">
				<Plus class="h-4 w-4" aria-hidden="true" />
				<span>New authorization</span>
			</a>
		{/if}
	</header>

	<AuthorizationSubNav active="all" />

	<AuthorizationFilters
		filters={data.filters}
		facilities={data.facilities}
		insurances={data.insurances}
		onApply={applyFilters}
		onClear={clearFilters}
	/>

	{#if data.loadError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			{data.loadError}
		</div>
	{/if}

	{#if actionError}
		<div
			class="flex flex-wrap items-center justify-between gap-3 rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			<span>{actionError}</span>
			{#if actionConflict}
				<button type="button" onclick={refreshList} class="btn preset-tonal-error btn-sm">
					Refresh list
				</button>
			{/if}
		</div>
	{/if}

	<!-- Result summary & page size -->
	<div class="flex flex-wrap items-center justify-between gap-3 text-sm text-surface-600">
		<p data-testid="authorization-result-count">
			{#if data.total === 0}
				Showing 0 authorizations
			{:else if data.authorizations.length === 0}
				Showing 0 of <span class="font-semibold text-surface-900">{data.total}</span>
				{data.total === 1 ? 'authorization' : 'authorizations'} (page {data.filters.page} of {totalPages})
			{:else}
				Showing <span class="font-semibold text-surface-900">{rangeStart}–{rangeEnd}</span> of
				<span class="font-semibold text-surface-900">{data.total}</span>
				{data.total === 1 ? 'authorization' : 'authorizations'}
			{/if}
		</p>

		<label class="flex items-center gap-2 text-xs text-surface-600">
			<span>Per page</span>
			<select
				aria-label="Results per page"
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

	{#if data.total > 0}
		<div class="flex flex-wrap items-center gap-2 lg:hidden">
			<label class="flex items-center gap-2 text-xs text-surface-600">
				<span>Sort by</span>
				<select
					aria-label="Sort by"
					value={data.filters.sort ?? ''}
					onchange={(event) => {
						const column = AUTHORIZATION_SORT_COLUMNS.find(
							({ key }) => key === event.currentTarget.value
						);
						void changeSort(column?.key ?? null, 'asc');
					}}
					class="select w-auto py-1 text-xs"
				>
					<option value="">Default</option>
					{#each AUTHORIZATION_SORT_COLUMNS as { key, label } (key)}
						<option value={key}>{label}</option>
					{/each}
				</select>
			</label>
			<button
				type="button"
				aria-label={`Sort direction: ${directionLabel}`}
				disabled={data.filters.sort === null}
				onclick={() => changeSort(data.filters.sort, data.filters.dir === 'asc' ? 'desc' : 'asc')}
				class="btn preset-tonal btn-sm"
			>
				{directionLabel}
			</button>
		</div>
	{/if}

	{#if data.authorizations.length === 0 && !data.loadError}
		{#if isOutOfRangePage || data.total > 0}
			<div
				class="rounded-container border-2 border-dashed border-surface-300 bg-white p-10 text-center"
				data-testid="out-of-range-page-state"
			>
				<h2 class="text-base font-semibold text-surface-900">Page out of range</h2>
				<p class="mx-auto mt-1 max-w-md text-sm text-surface-500">
					There are {data.total}
					{data.total === 1 ? 'matching authorization' : 'matching authorizations'} across {totalPages}
					{totalPages === 1 ? 'page' : 'pages'}.
				</p>
				<div class="mt-4">
					<button
						type="button"
						onclick={() => goToPage(totalPages)}
						class="btn preset-filled-primary-500 btn-sm"
					>
						Go to page {totalPages}
					</button>
				</div>
			</div>
		{:else if !data.hasAnyAuthorizations}
			<div
				class="rounded-container border-2 border-dashed border-surface-300 bg-white p-10 text-center"
				data-testid="empty-database-state"
			>
				<h2 class="text-base font-semibold text-surface-900">No authorizations yet</h2>
				<p class="mx-auto mt-1 max-w-md text-sm text-surface-500">
					Add your first dialysis authorization to start tracking approval periods, renewal dates,
					and history.
				</p>
				{#if canCreate}
					<div class="mt-4">
						<a href={newAuthHref} class="btn preset-filled-primary-500 btn-sm">
							<Plus class="h-4 w-4" aria-hidden="true" />
							<span>New authorization</span>
						</a>
					</div>
				{/if}
			</div>
		{:else}
			<div
				class="rounded-container border-2 border-dashed border-surface-300 bg-white p-10 text-center"
				data-testid="no-match-state"
			>
				<h2 class="text-base font-semibold text-surface-900">No matching authorizations found</h2>
				<p class="mx-auto mt-1 max-w-md text-sm text-surface-500">
					{#if filtersActive}
						Try adjusting or clearing your search and filters.
					{:else}
						There are no open authorizations right now, though closed records exist.
					{/if}
				</p>
				<div class="mt-4 flex flex-wrap justify-center gap-2">
					{#if filtersActive}
						<button
							type="button"
							onclick={clearFilters}
							class="btn preset-filled-primary-500 btn-sm"
						>
							Clear filters
						</button>
					{:else}
						<button
							type="button"
							onclick={showClosedRecords}
							class="btn preset-tonal-primary btn-sm"
						>
							Show all records (including closed)
						</button>
					{/if}
				</div>
			</div>
		{/if}
	{:else if data.authorizations.length > 0}
		<!-- Desktop table -->
		<div class="hidden lg:block">
			<AuthorizationTable
				authorizations={data.authorizations}
				sort={data.filters.sort}
				dir={data.filters.dir}
				onSort={changeSort}
				{effectivePermissions}
				returnTo={currentReturnTo}
				onActionSuccess={handleActionSuccess}
				onActionError={handleActionError}
			/>
		</div>

		<!-- Mobile cards -->
		<div class="space-y-3 lg:hidden">
			{#each data.authorizations as auth (auth.id)}
				<AuthorizationCard
					authorization={auth}
					{effectivePermissions}
					returnTo={currentReturnTo}
					onActionSuccess={handleActionSuccess}
					onActionError={handleActionError}
				/>
			{/each}
		</div>

		<!-- Pagination -->
		{#if totalPages > 1}
			<nav
				class="flex flex-wrap items-center justify-between gap-3 border-t border-surface-200 pt-4"
				aria-label="Authorization pagination"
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
