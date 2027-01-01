<script lang="ts">
	import {
		KNOWLEDGE_SUGGEST_MAX_LIMIT,
		KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX
	} from '$lib/knowledge/contracts.mjs';
	import { buildKnowledgeHref } from '$lib/knowledge/landingSearch';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';

	let { data } = $props();

	type TagEntry = (typeof data.tags)[number];

	let groups = $derived.by(() => {
		const byLetter: Record<string, TagEntry[]> = {};
		for (const entry of data.tags) {
			const first = entry.tag.charAt(0).toUpperCase();
			const letter = /\p{L}/u.test(first) ? first : '#';
			(byLetter[letter] ??= []).push(entry);
		}
		return Object.entries(byLetter)
			.map(([letter, entries]) => ({
				letter,
				entries: entries.toSorted((a, b) => a.tag.localeCompare(b.tag, 'en'))
			}))
			.sort((a, b) => a.letter.localeCompare(b.letter, 'en'));
	});
	let directoryHref = $derived(
		data.query ? `/knowledge/tags?q=${encodeURIComponent(data.query)}` : '/knowledge/tags'
	);
</script>

<svelte:head>
	<title>Tags — Knowledge Base | Denials Tracker</title>
</svelte:head>

<div class="isolate mx-auto w-full max-w-5xl space-y-6">
	<header class="space-y-2">
		<a
			href={buildKnowledgeHref({ q: data.query })}
			class="inline-flex items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" />
			<span>Back to Knowledge Base</span>
		</a>
		<h1 class="text-2xl font-bold tracking-tight text-surface-900">Tags</h1>
		<p class="text-sm text-surface-600">
			{#if data.query}
				Choose a tag to narrow your search for “{data.query}”.
			{:else}
				Browse active Knowledge Base pages by tag.
			{/if}
		</p>
	</header>

	<form method="GET" action="/knowledge/tags" class="max-w-md space-y-1">
		{#if data.query}
			<input type="hidden" name="q" value={data.query} />
		{/if}
		<label for="kb-tag-prefix" class="block text-sm font-medium text-surface-800">
			Find tags starting with
		</label>
		<div class="flex items-center gap-2">
			<input
				id="kb-tag-prefix"
				name="prefix"
				type="search"
				autocomplete="off"
				maxlength={KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX}
				value={data.prefix}
				aria-invalid={data.prefixError ? 'true' : undefined}
				aria-describedby={data.prefixError ? 'kb-tag-prefix-error' : undefined}
				class="input min-w-0 flex-1 bg-white text-sm"
			/>
			<button type="submit" class="btn preset-filled-primary-500 btn-sm">Find</button>
		</div>
		{#if data.prefixError}
			<p id="kb-tag-prefix-error" class="text-xs text-error-600" role="alert">{data.prefixError}</p>
		{/if}
	</form>

	{#if data.suggestions}
		<section class="space-y-3" aria-labelledby="kb-tag-suggestions-heading">
			<div class="flex flex-wrap items-baseline justify-between gap-2">
				<h2 id="kb-tag-suggestions-heading" class="text-base font-semibold text-surface-900">
					Suggestions for “{data.prefix}”
				</h2>
				<a href={directoryHref} class="text-sm font-medium text-primary-700 hover:underline">
					Show all tags
				</a>
			</div>
			{#if data.suggestions.length > 0}
				<ul class="flex flex-wrap gap-2">
					{#each data.suggestions as tag (tag)}
						<li>
							<a
								href={buildKnowledgeHref({ q: data.query, tag })}
								class="inline-block rounded-full border border-surface-200 bg-white px-3 py-1 text-sm font-medium break-words text-primary-700 hover:border-primary-300 hover:underline"
							>
								{tag}
							</a>
						</li>
					{/each}
				</ul>
				{#if data.suggestionLimitReached}
					<p class="text-sm text-surface-600">
						Showing the first {KNOWLEDGE_SUGGEST_MAX_LIMIT} suggestions. Type more of the tag to narrow
						them.
					</p>
				{/if}
			{:else if !data.prefixError}
				<p class="text-sm text-surface-600">No tags start with “{data.prefix}”.</p>
			{/if}
		</section>
	{:else if data.tags.length === 0}
		<div
			class="card border border-surface-200 bg-white px-6 py-10 text-center text-sm text-surface-600"
		>
			No tags are in use yet.
		</div>
	{:else}
		{#if data.directoryLimitReached}
			<p class="text-sm text-surface-600">
				Showing the first {data.tags.length} tags. Use the field above to find others.
			</p>
		{/if}
		{#each groups as group (group.letter)}
			<section aria-labelledby="kb-tags-{group.letter}">
				<h2
					id="kb-tags-{group.letter}"
					class="mb-2 border-b border-surface-200 pb-1 text-sm font-semibold text-surface-600"
				>
					{group.letter}
				</h2>
				<ul class="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
					{#each group.entries as entry (entry.tag)}
						<li>
							<a
								href={buildKnowledgeHref({ q: data.query, tag: entry.tag })}
								class="flex items-center justify-between gap-3 rounded-base px-3 py-2 text-sm hover:bg-surface-100"
							>
								<span class="min-w-0 font-medium break-words text-primary-700">{entry.tag}</span>
								<span class="shrink-0 text-xs text-surface-500 tabular-nums">
									{entry.page_count}
									{entry.page_count === 1 ? 'page' : 'pages'}
								</span>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/each}
	{/if}
</div>
