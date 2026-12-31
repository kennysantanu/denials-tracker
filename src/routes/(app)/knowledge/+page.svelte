<script lang="ts">
	import { page } from '$app/state';
	import { formatDate } from '$lib/utils';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import Tag from '@lucide/svelte/icons/tag';
	import Archive from '@lucide/svelte/icons/archive';

	let { data } = $props();

	let effectivePermissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canWrite = $derived(
		effectivePermissions['knowledge.write'] === true ||
			effectivePermissions['break_glass.admin'] === true
	);

	function buildKnowledgeHref(overrides: {
		q?: string | null;
		tag?: string | null;
		cursor?: string | null;
	}): string {
		const params = new URLSearchParams();
		const q = overrides.q !== undefined ? overrides.q : data.query;
		const tag = overrides.tag !== undefined ? overrides.tag : data.activeTag;
		const cursor = overrides.cursor !== undefined ? overrides.cursor : null;
		if (q) params.set('q', q);
		if (tag) params.set('tag', tag);
		if (cursor) params.set('cursor', cursor);
		const qs = params.toString();
		return qs ? `/knowledge?${qs}` : '/knowledge';
	}

	function snippet(markdown: string): string {
		const compact = markdown.replace(/\s+/g, ' ').trim();
		return compact.length > 240 ? `${compact.slice(0, 237)}…` : compact;
	}
</script>

<svelte:head>
	<title>Knowledge Base | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-5xl space-y-6">
	<header class="flex flex-wrap items-start justify-between gap-4">
		<div class="space-y-1">
			<h1 class="text-2xl font-bold tracking-tight text-surface-900">Knowledge Base</h1>
			<p class="text-sm text-surface-600">
				Clinic workflows, procedures, and reference — searchable by you and the AI.
			</p>
		</div>

		<div class="flex flex-wrap items-center gap-2">
			<a href="/knowledge/tags" class="btn preset-tonal btn-sm">
				<Tag class="h-4 w-4" aria-hidden="true" />
				<span>Tags</span>
			</a>
			{#if data.canManage}
				<a href="/knowledge/history" class="btn preset-tonal btn-sm">
					<Archive class="h-4 w-4" aria-hidden="true" />
					<span>Deleted pages</span>
				</a>
			{/if}
			{#if canWrite}
				<a href="/knowledge/new" class="btn preset-filled-primary-500 btn-sm">
					<Plus class="h-4 w-4" aria-hidden="true" />
					<span>New page</span>
				</a>
			{/if}
		</div>
	</header>

	<!-- Search and filter form (works natively without JS) -->
	<form
		method="GET"
		action="/knowledge"
		class="space-y-3 card border border-surface-200 bg-white p-4 shadow-sm"
		role="search"
		aria-label="Search Knowledge Base"
	>
		{#if data.activeTag}
			<input type="hidden" name="tag" value={data.activeTag} />
		{/if}
		<div class="flex flex-col gap-2 sm:flex-row">
			<label for="kb-search-input" class="sr-only">Search Knowledge Base</label>
			<div class="relative flex-1">
				<Search
					class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-surface-400"
					aria-hidden="true"
				/>
				<input
					id="kb-search-input"
					name="q"
					type="search"
					value={data.query}
					placeholder="Search workflows, payer rules, or codes (e.g. CO-197)…"
					class="input w-full pl-9 text-sm"
				/>
			</div>
			<div class="flex items-center gap-2">
				<button type="submit" class="btn preset-filled-primary-500">Search</button>
				{#if data.query || data.activeTag || data.cursor}
					<a href="/knowledge" class="btn preset-tonal">Clear</a>
				{/if}
			</div>
		</div>

		{#if data.tags.length > 0}
			<div class="flex flex-wrap items-center gap-1.5 pt-1">
				<span class="text-xs font-medium text-surface-500">Filter by tag:</span>
				{#each data.tags as entry (entry.tag)}
					{@const isSelected = data.activeTag === entry.tag}
					<a
						href={buildKnowledgeHref({
							tag: isSelected ? null : entry.tag,
							cursor: null
						})}
						aria-current={isSelected ? 'true' : undefined}
						class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors {isSelected
							? 'bg-primary-600 text-white'
							: 'bg-surface-100 text-surface-700 hover:bg-surface-200'}"
					>
						<span>{entry.tag}</span>
						<span class="opacity-75">({entry.page_count})</span>
					</a>
				{/each}
			</div>
		{/if}
	</form>

	{#if data.queryError}
		<div
			class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"
			role="alert"
		>
			{data.queryError}
		</div>
	{/if}

	{#if data.mode === 'search'}
		<section class="space-y-3" aria-label="Search results">
			<p class="text-sm text-surface-600">
				{#if data.sectionCount === 0}
					No matching sections found for <span class="font-semibold text-surface-900"
						>"{data.query}"</span
					>{#if data.activeTag} tagged <span class="font-semibold">{data.activeTag}</span>{/if}.
				{:else}
					<span class="font-semibold text-surface-900">{data.sectionCount}</span>
					{data.sectionCount === 1 ? 'matching section' : 'matching sections'} for
					<span class="font-semibold text-surface-900">"{data.query}"</span>{#if data.activeTag}
						in tag <span class="font-semibold">{data.activeTag}</span>{/if}.
				{/if}
			</p>

			{#if data.sections.length > 0}
				<div class="space-y-3">
					{#each data.sections as section (section.citation_id)}
						<article
							class="card border border-surface-200 bg-white p-4 shadow-sm transition-colors hover:border-primary-300"
						>
							<div class="flex flex-wrap items-baseline justify-between gap-2">
								<h2 class="text-base font-semibold text-primary-700">
									<a href={section.path} class="hover:underline">
										{section.title}
										{#if section.heading}
											<span class="font-normal text-surface-500"> → {section.heading}</span>
										{/if}
									</a>
								</h2>
								<span class="text-xs text-surface-500">Updated {formatDate(section.updated)}</span>
							</div>
							<p class="mt-2 text-sm text-surface-700">{snippet(section.content)}</p>
							{#if section.tags.length > 0}
								<div class="mt-2 flex flex-wrap gap-1.5">
									{#each section.tags as tag (tag)}
										<a
											href={buildKnowledgeHref({ tag, cursor: null })}
											class="rounded-full bg-surface-100 px-2 py-0.5 text-xs text-surface-700 hover:bg-surface-200"
										>
											{tag}
										</a>
									{/each}
								</div>
							{/if}
						</article>
					{/each}
				</div>
			{/if}
		</section>
	{:else}
		<section class="space-y-3" aria-label="Knowledge Base pages">
			{#if data.activeTag}
				<div class="flex flex-wrap items-center justify-between gap-2 text-sm text-surface-600">
					<p>
						Showing pages tagged <span class="font-semibold text-surface-900">{data.activeTag}</span>
					</p>
					<a href="/knowledge" class="text-xs font-medium text-primary-600 hover:underline">
						Show all pages
					</a>
				</div>
			{/if}

			{#if data.pages.length === 0}
				<div
					class="card border border-surface-200 bg-white px-6 py-10 text-center text-sm text-surface-600"
				>
					<p class="font-medium text-surface-800">
						{data.activeTag ? 'No Knowledge Base pages have this tag.' : 'No Knowledge Base pages yet.'}
					</p>
					{#if canWrite && !data.activeTag}
						<a href="/knowledge/new" class="mt-3 btn preset-filled-primary-500 btn-sm">
							Create the first page
						</a>
					{/if}
				</div>
			{:else}
				<ul class="divide-y divide-surface-200 card border border-surface-200 bg-white shadow-sm">
					{#each data.pages as item (item.id)}
						<li class="p-4 transition-colors hover:bg-surface-50">
							<div class="flex flex-wrap items-baseline justify-between gap-2">
								<a
									href={item.path}
									class="text-base font-semibold text-primary-700 hover:underline"
								>
									{item.title}
								</a>
								<span class="text-xs text-surface-500">Updated {formatDate(item.updated_at)}</span>
							</div>
							{#if item.tags.length > 0}
								<div class="mt-2 flex flex-wrap gap-1.5">
									{#each item.tags as tag (tag)}
										<a
											href={buildKnowledgeHref({ q: null, tag, cursor: null })}
											class="rounded-full bg-surface-100 px-2.5 py-0.5 text-xs font-medium text-surface-700 hover:bg-surface-200"
										>
											{tag}
										</a>
									{/each}
								</div>
							{/if}
						</li>
					{/each}
				</ul>

				{#if data.cursor || data.next_cursor}
					<nav
						class="flex items-center justify-between pt-2"
						aria-label="Knowledge Base pagination"
					>
						<div>
							{#if data.cursor}
								<a
									href={buildKnowledgeHref({ cursor: null })}
									class="btn preset-tonal btn-sm"
								>
									First page
								</a>
							{/if}
						</div>
						<div>
							{#if data.next_cursor}
								<a
									href={buildKnowledgeHref({ cursor: data.next_cursor })}
									class="btn preset-tonal btn-sm"
									rel="next"
								>
									Next page
								</a>
							{/if}
						</div>
					</nav>
				{/if}
			{/if}
		</section>
	{/if}
</div>
