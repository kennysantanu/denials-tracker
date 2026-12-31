<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { afterNavigate, beforeNavigate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { KNOWLEDGE_QUERY_MAX_LENGTH } from '$lib/knowledge/contracts.mjs';
	import {
		buildKnowledgeHref,
		createLandingSearch,
		toLandingState
	} from '$lib/knowledge/landingSearch';
	import { KNOWLEDGE_LANDING_SEARCH_LIMIT } from '$lib/knowledge/presentation';
	import { formatDate } from '$lib/utils';
	import Archive from '@lucide/svelte/icons/archive';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import X from '@lucide/svelte/icons/x';

	const ROW_TAG_LIMIT = 3;

	let { data } = $props();

	let effectivePermissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canWrite = $derived(
		effectivePermissions['knowledge.write'] === true ||
			effectivePermissions['break_glass.admin'] === true
	);

	// Results start from the page load and are then replaced in place while typing.
	let view = $state.raw(untrack(() => toLandingState(data)));
	let query = $state(untrack(() => data.query));
	let searchInput = $state<HTMLInputElement>();

	const search = createLandingSearch(
		untrack(() => data),
		{
			onChange: (next) => (view = next),
			onUrl: (url) => replaceState(url, page.state)
		}
	);

	beforeNavigate(() => search.cancel());
	afterNavigate(({ type }) => {
		if (type === 'enter' && query.trim() !== data.query) {
			// Text typed before the page became interactive.
			search.input(query);
			return;
		}
		search.sync(data);
		// Back and Forward reload the entry's original URL, while the address bar keeps
		// the one written during typing. The address bar is what the reader sees.
		const params = new URL(window.location.href).searchParams;
		const shownQuery = params.get('q')?.trim() ?? '';
		query = shownQuery;
		if (shownQuery !== data.query) search.run(shownQuery);
	});
	onDestroy(() => search.cancel());

	let statusText = $derived.by(() => {
		if (view.pending) return 'Searching…';
		if (view.queryError || view.mode !== 'search') return '';
		if (view.sectionCount === 0) return 'No matching sections found.';
		return `${view.sectionCount} matching ${view.sectionCount === 1 ? 'section' : 'sections'} shown`;
	});
	let limitReached = $derived(view.sectionCount >= KNOWLEDGE_LANDING_SEARCH_LIMIT);
	let tagsHref = $derived(
		view.query ? `/knowledge/tags?q=${encodeURIComponent(view.query)}` : '/knowledge/tags'
	);

	function isEditable(target: EventTarget | null): boolean {
		return (
			target instanceof HTMLElement &&
			(target.isContentEditable || target.closest('input, textarea, select, dialog[open]') !== null)
		);
	}

	function focusSearch(event: KeyboardEvent) {
		if (event.key !== '/' || event.defaultPrevented || event.isComposing) return;
		if (event.ctrlKey || event.metaKey || event.altKey || isEditable(event.target)) return;
		event.preventDefault();
		searchInput?.focus();
		searchInput?.select();
	}
</script>

<svelte:head>
	<title>Knowledge Base | Denials Tracker</title>
</svelte:head>

<svelte:window onkeydown={focusSearch} />

{#snippet recentLinks()}
	<ul>
		{#each view.recent as item (item.id)}
			<li>
				<a
					href={item.path}
					class="flex flex-col rounded-base px-3 py-2 text-sm text-surface-700 hover:bg-surface-100"
				>
					<span class="font-medium break-words">{item.title}</span>
					<span class="text-xs text-surface-500">Updated {formatDate(item.updated_at)}</span>
				</a>
			</li>
		{/each}
	</ul>
{/snippet}

{#snippet tagLinks()}
	{#if data.tags.length > 0}
		<ul>
			{#each data.tags as entry (entry.tag)}
				{@const isActive = view.activeTag === entry.tag}
				<li>
					<a
						href={buildKnowledgeHref({ q: view.query, tag: isActive ? null : entry.tag })}
						aria-current={isActive ? 'true' : undefined}
						class="flex items-center justify-between gap-2 rounded-base px-3 py-1.5 text-sm {isActive
							? 'preset-tonal-primary font-semibold text-primary-700'
							: 'text-surface-700 hover:bg-surface-100'}"
					>
						<span class="min-w-0 break-words">{entry.tag}</span>
						<span class="shrink-0 text-xs text-surface-500 tabular-nums">{entry.page_count}</span>
					</a>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="px-3 py-1.5 text-sm text-surface-500">No tags yet.</p>
	{/if}
	<a
		href={tagsHref}
		class="mt-1 block rounded-base px-3 py-1.5 text-sm font-medium text-primary-700 hover:underline"
	>
		Browse all tags
	</a>
{/snippet}

{#snippet deletedLink()}
	<a
		href="/knowledge/history"
		class="flex items-center gap-2 rounded-base px-3 py-2 text-sm text-surface-700 hover:bg-surface-100"
	>
		<Archive class="h-4 w-4" aria-hidden="true" />
		<span>Deleted pages</span>
	</a>
{/snippet}

<div class="isolate mx-auto w-full max-w-6xl space-y-4">
	<header class="flex flex-wrap items-start justify-between gap-4">
		<div class="min-w-0 space-y-1">
			<h1 class="text-2xl font-bold tracking-tight text-surface-900">Knowledge Base</h1>
			<p class="text-sm text-surface-600">
				Clinic workflows, procedures, and reference — searchable by you and the AI.
			</p>
		</div>
		{#if canWrite}
			<a href="/knowledge/new" class="btn preset-filled-primary-500 btn-sm">
				<Plus class="h-4 w-4" aria-hidden="true" />
				<span>New page</span>
			</a>
		{/if}
	</header>

	<!-- Offsets cancel the scrolling main region's padding, which bounds sticky content. -->
	<div class="sticky -top-4 z-10 -mx-4 bg-surface-50 px-4 py-3 lg:-top-8 lg:-mx-8 lg:px-8">
		<!-- Submits as an ordinary GET without JavaScript. -->
		<form method="GET" action="/knowledge" role="search" aria-label="Search Knowledge Base">
			{#if view.activeTag}
				<input type="hidden" name="tag" value={view.activeTag} />
			{/if}
			<div class="flex items-center gap-2">
				<label for="kb-search-input" class="sr-only">Search Knowledge Base</label>
				<div class="relative min-w-0 flex-1">
					<Search
						class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-surface-400"
						aria-hidden="true"
					/>
					<input
						id="kb-search-input"
						name="q"
						type="search"
						autocomplete="off"
						maxlength={KNOWLEDGE_QUERY_MAX_LENGTH}
						bind:this={searchInput}
						bind:value={query}
						oninput={(event) => search.input(event.currentTarget.value)}
						aria-keyshortcuts="/"
						placeholder="Search workflows, payer rules, or codes (e.g. CO-197)…"
						class="input w-full bg-white pl-9 text-sm"
					/>
				</div>
				<button type="submit" class="btn shrink-0 preset-filled-primary-500 btn-sm">Search</button>
			</div>
		</form>
		{#if view.activeTag}
			<p class="mt-2 flex flex-wrap items-center gap-2 text-sm text-surface-600">
				<span>Tag:</span>
				<a
					href={buildKnowledgeHref({ q: view.query })}
					aria-label="Remove tag filter {view.activeTag}"
					data-testid="kb-active-tag"
					class="inline-flex max-w-full items-center gap-1 rounded-full preset-tonal-primary px-2.5 py-0.5 text-xs font-medium text-primary-700 hover:underline"
				>
					<span class="min-w-0 break-words">{view.activeTag}</span>
					<X class="h-3 w-3 shrink-0" aria-hidden="true" />
				</a>
			</p>
		{/if}
	</div>

	<div class="grid gap-6 md:grid-cols-[240px_minmax(0,1fr)]">
		<!-- Desktop rail -->
		<aside class="hidden space-y-5 md:block" aria-label="Browse Knowledge Base">
			{#if view.recent.length > 0}
				<section aria-labelledby="kb-rail-recent">
					<h2
						id="kb-rail-recent"
						class="mb-1 px-2 text-xs font-semibold tracking-wide text-surface-500 uppercase"
					>
						Recent
					</h2>
					{@render recentLinks()}
				</section>
			{/if}
			<section aria-labelledby="kb-rail-tags">
				<h2
					id="kb-rail-tags"
					class="mb-1 px-2 text-xs font-semibold tracking-wide text-surface-500 uppercase"
				>
					Browse tags
				</h2>
				{@render tagLinks()}
			</section>
			{#if data.canManage}
				<div class="border-t border-surface-200 pt-3">{@render deletedLink()}</div>
			{/if}
		</aside>

		<!-- Mobile browse controls -->
		<div class="space-y-2 md:hidden">
			{#if view.recent.length > 0}
				<details class="card border border-surface-200 bg-white">
					<summary class="cursor-pointer px-4 py-2.5 text-sm font-medium text-surface-800">
						Recent
					</summary>
					<div class="border-t border-surface-200 p-2">{@render recentLinks()}</div>
				</details>
			{/if}
			<details class="card border border-surface-200 bg-white">
				<summary class="cursor-pointer px-4 py-2.5 text-sm font-medium text-surface-800">
					Browse tags
				</summary>
				<div class="border-t border-surface-200 p-2">{@render tagLinks()}</div>
			</details>
			{#if data.canManage}
				{@render deletedLink()}
			{/if}
		</div>

		<div class="min-w-0 space-y-3" aria-busy={view.pending}>
			<div class="text-sm text-surface-600" role="status" data-testid="kb-search-status">
				{statusText}
				{#if view.mode === 'search' && !view.pending && limitReached}
					<span class="text-surface-500">
						Only the first {KNOWLEDGE_LANDING_SEARCH_LIMIT} are listed. Add words or a tag to narrow the
						search.
					</span>
				{/if}
			</div>

			{#if view.queryError}
				<div
					class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"
					role="alert"
				>
					<p>{view.queryError}</p>
					{#if view.canRetry}
						<button
							type="button"
							class="mt-2 btn preset-tonal btn-sm"
							onclick={() => search.retry()}
						>
							Try again
						</button>
					{/if}
				</div>
			{:else if view.mode === 'search'}
				<section aria-label="Search results">
					{#if view.sections.length > 0}
						<ul class="divide-y divide-surface-200 card border border-surface-200 bg-white">
							{#each view.sections as section (section.citation_id)}
								<li class="p-4 hover:bg-surface-50">
									<div class="sm:flex sm:items-baseline sm:justify-between sm:gap-4">
										<h2 class="min-w-0 text-base font-semibold break-words">
											<a href={section.path} class="text-primary-700 hover:underline">
												{section.title}
												{#if section.heading}
													<span class="font-normal text-surface-600">→ {section.heading}</span>
												{/if}
											</a>
										</h2>
										<p class="shrink-0 text-xs text-surface-500">
											Updated {formatDate(section.updated)}
										</p>
									</div>
									{#if section.excerpt}
										<p class="mt-1 line-clamp-2 text-sm break-words text-surface-700">
											{section.excerpt}
										</p>
									{/if}
								</li>
							{/each}
						</ul>
					{:else if !view.pending}
						<div
							class="card border border-surface-200 bg-white px-6 py-10 text-center text-sm text-surface-600"
						>
							<p class="font-medium text-surface-800">
								Nothing matches “{view.query}”{view.activeTag ? ` tagged ${view.activeTag}` : ''}.
							</p>
							<p class="mt-1">
								Try fewer or different words{view.activeTag ? ', or remove the tag filter' : ''}.
							</p>
						</div>
					{/if}
				</section>
			{:else}
				<section class="space-y-3" aria-label="Knowledge Base pages">
					{#if view.pages.length > 0}
						<ul class="divide-y divide-surface-200 card border border-surface-200 bg-white">
							{#each view.pages as item (item.id)}
								<li class="p-4 hover:bg-surface-50">
									<div class="sm:flex sm:items-baseline sm:justify-between sm:gap-4">
										<h2 class="min-w-0 text-base font-semibold break-words">
											<a href={item.path} class="text-primary-700 hover:underline">{item.title}</a>
										</h2>
										<p class="shrink-0 text-xs text-surface-500">
											Updated {formatDate(item.updated_at)}
										</p>
									</div>
									{#if item.excerpt}
										<p class="mt-1 line-clamp-2 text-sm break-words text-surface-700">
											{item.excerpt}
										</p>
									{/if}
									{#if item.tags.length > 0}
										<ul class="mt-2 flex flex-wrap items-center gap-1.5" aria-label="Tags">
											{#each item.tags.slice(0, ROW_TAG_LIMIT) as tag (tag)}
												<li>
													<a
														href={buildKnowledgeHref({ tag })}
														class="rounded-full bg-surface-100 px-2.5 py-0.5 text-xs font-medium break-words text-surface-700 hover:bg-surface-200 hover:underline"
													>
														{tag}
													</a>
												</li>
											{/each}
											{#if item.tags.length > ROW_TAG_LIMIT}
												<li class="text-xs text-surface-500">
													+{item.tags.length - ROW_TAG_LIMIT} more
												</li>
											{/if}
										</ul>
									{/if}
								</li>
							{/each}
						</ul>

						{#if view.cursor || view.next_cursor}
							<nav
								class="flex items-center justify-between pt-2"
								aria-label="Knowledge Base pagination"
							>
								<div>
									{#if view.cursor}
										<a
											href={buildKnowledgeHref({ tag: view.activeTag })}
											class="btn preset-tonal btn-sm"
										>
											First page
										</a>
									{/if}
								</div>
								<div>
									{#if view.next_cursor}
										<a
											href={buildKnowledgeHref({ tag: view.activeTag, cursor: view.next_cursor })}
											class="btn preset-tonal btn-sm"
											rel="next"
										>
											Next page
										</a>
									{/if}
								</div>
							</nav>
						{/if}
					{:else if !view.pending}
						<div
							class="card border border-surface-200 bg-white px-6 py-10 text-center text-sm text-surface-600"
						>
							<p class="font-medium text-surface-800">
								{view.activeTag
									? 'No Knowledge Base pages have this tag.'
									: 'No Knowledge Base pages yet.'}
							</p>
							<div class="mt-3 flex flex-wrap justify-center gap-2">
								{#if canWrite && !view.activeTag}
									<a href="/knowledge/new" class="btn preset-filled-primary-500 btn-sm">
										Create the first page
									</a>
								{/if}
								{#if data.canManage}
									<a href="/knowledge/history" class="btn preset-tonal btn-sm">
										View deleted pages
									</a>
								{/if}
							</div>
						</div>
					{/if}
				</section>
			{/if}
		</div>
	</div>
</div>
