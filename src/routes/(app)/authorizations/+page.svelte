<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import Plus from '@lucide/svelte/icons/plus';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import {
		areDefaultViewsEqual,
		projectTrackerFiltersToDefaultView
	} from '$lib/authorization/defaultView';
	import {
		BUILT_IN_TRACKER_DEFAULTS,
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
	import { toastError, toastSuccess } from '$lib/toast';

	const STANDARD_PAGE_SIZES = [25, 50, 100] as const;

	let { data } = $props();

	let actionError = $state<string | null>(null);
	let actionConflict = $state(false);
	let pendingDefaultAction = $state<'save' | 'remove' | null>(null);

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
	let pageSizeOptions = $derived(
		STANDARD_PAGE_SIZES.includes(data.filters.pageSize as (typeof STANDARD_PAGE_SIZES)[number])
			? [...STANDARD_PAGE_SIZES]
			: [...STANDARD_PAGE_SIZES, data.filters.pageSize].sort((a, b) => a - b)
	);

	let saveDefaultAction = $derived.by(() => {
		const queryIndex = currentReturnTo.indexOf('?');
		const query = queryIndex >= 0 ? currentReturnTo.slice(queryIndex + 1) : '';
		return query ? `?/saveDefault&${query}` : '?/saveDefault';
	});

	let currentProjectedView = $derived(projectTrackerFiltersToDefaultView(data.filters));
	let matchesPersonalDefault = $derived(
		data.defaultView.hasPersonalOverride &&
			!data.defaultView.personalInvalid &&
			areDefaultViewsEqual(currentProjectedView, data.defaultView.personalView)
	);

	let defaultStatusText = $derived.by(() => {
		if (!data.defaultView.available) {
			return 'Default view settings are currently unavailable.';
		}
		if (data.defaultView.hasPersonalOverride && data.defaultView.personalInvalid) {
			return 'Saved default could not be read; using inherited default.';
		}
		if (data.defaultView.hasPersonalOverride) {
			return matchesPersonalDefault ? 'Using your saved default.' : 'Personal default saved.';
		}
		if (data.defaultView.effectiveSource === 'system') {
			return 'Using system default.';
		}
		return 'Using built-in default.';
	});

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
		await goto(
			buildTrackerUrl(BUILT_IN_TRACKER_DEFAULTS, {
				sort: data.filters.sort,
				dir: data.filters.dir,
				pageSize: data.filters.pageSize
			})
		);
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

	function handleActionSuccess() {
		actionError = null;
		actionConflict = false;
	}

	function handleActionError(msg: string, code?: string) {
		actionError = msg;
		actionConflict = code === 'stale_record';
	}

	function createDefaultViewEnhanceHandler(
		mode: 'save' | 'remove',
		successMessage: string
	) {
		return ({ cancel }: { cancel: () => void }) => {
			if (pendingDefaultAction !== null) {
				cancel();
				return;
			}
			pendingDefaultAction = mode;
			return async ({
				result,
				update
			}: {
				result: { type: string; location?: string; data?: Record<string, unknown> };
				update: (options?: { reset?: boolean }) => Promise<void>;
			}) => {
				pendingDefaultAction = null;
				if (result.type === 'redirect' && result.location) {
					actionError = null;
					actionConflict = false;
					toastSuccess(successMessage);
					await goto(result.location, { invalidateAll: true, noScroll: true });
				} else if (result.type === 'failure') {
					const msg =
						typeof result.data?.error === 'string'
							? result.data.error
							: 'Unable to update default view.';
					actionError = msg;
					actionConflict = false;
					toastError(msg);
				} else {
					await update({ reset: false });
				}
			};
		};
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

	<div
		class="flex flex-wrap items-center justify-between gap-2 rounded-base border border-surface-200 bg-surface-50 px-3 py-2 text-xs text-surface-600"
		data-testid="authorization-default-view-bar"
	>
		<span data-testid="authorization-default-view-status">{defaultStatusText}</span>

		<div class="flex flex-wrap items-center gap-2">
			<form
				method="POST"
				action={saveDefaultAction}
				use:enhance={createDefaultViewEnhanceHandler('save', 'Default view saved.')}
			>
				<button
					type="submit"
					disabled={!data.defaultView.available || pendingDefaultAction !== null}
					class="btn preset-tonal-primary btn-sm whitespace-nowrap"
				>
					{pendingDefaultAction === 'save' ? 'Saving...' : 'Save as my default'}
				</button>
			</form>

			{#if data.defaultView.hasPersonalOverride}
				<a href="/authorizations" class="btn preset-tonal btn-sm whitespace-nowrap">
					Open my default
				</a>

				<form
					method="POST"
					action="?/removeDefault"
					use:enhance={createDefaultViewEnhanceHandler('remove', 'Personal default removed.')}
				>
					<button
						type="submit"
						disabled={!data.defaultView.available || pendingDefaultAction !== null}
						class="btn preset-tonal btn-sm whitespace-nowrap"
					>
						{pendingDefaultAction === 'remove' ? 'Removing...' : 'Remove my default'}
					</button>
				</form>
			{/if}
		</div>
	</div>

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

		<div class="flex flex-wrap items-center gap-2">
			{#if data.filters.sort !== null}
				<button
					type="button"
					onclick={() => changeSort(null, 'asc')}
					class="btn preset-tonal btn-sm hidden lg:inline-flex"
				>
					Reset sort
				</button>
			{/if}

			<label class="flex items-center gap-2 text-xs text-surface-600">
				<span>Per page</span>
				<select
					aria-label="Results per page"
					value={String(data.filters.pageSize)}
					onchange={handlePageSizeChange}
					class="select w-20 py-1 text-xs"
				>
					{#each pageSizeOptions as size (size)}
						<option value={String(size)}>{size}</option>
					{/each}
				</select>
			</label>
		</div>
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
					<option value="">Default (Start date, newest first)</option>
					{#each AUTHORIZATION_SORT_COLUMNS as { key, label } (key)}
						<option value={key}>{label}</option>
					{/each}
				</select>
			</label>
			{#if data.filters.sort !== null}
				<button
					type="button"
					aria-label={`Sort direction: ${directionLabel}`}
					onclick={() =>
						changeSort(data.filters.sort, data.filters.dir === 'asc' ? 'desc' : 'asc')}
					class="btn preset-tonal btn-sm"
				>
					{directionLabel}
				</button>
			{/if}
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
					Try adjusting or clearing your search and filters.
				</p>
				{#if filtersActive}
					<div class="mt-4 flex flex-wrap justify-center gap-2">
						<button
							type="button"
							onclick={clearFilters}
							class="btn preset-filled-primary-500 btn-sm"
						>
							Clear filters
						</button>
					</div>
				{/if}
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
