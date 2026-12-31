<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';

	let { data } = $props();
</script>

<svelte:head>
	<title>Tags — Knowledge Base | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-5xl space-y-6">
	<div class="space-y-2">
		<a
			href="/knowledge"
			class="inline-flex items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" />
			<span>Back to Knowledge Base</span>
		</a>
		<h1 class="text-2xl font-bold tracking-tight text-surface-900">Tags</h1>
		<p class="text-sm text-surface-600">
			Browse active Knowledge Base pages by tag.
		</p>
	</div>

	{#if data.tags.length === 0}
		<div
			class="card border border-surface-200 bg-white px-6 py-10 text-center text-sm text-surface-600"
		>
			No tags are in use yet.
		</div>
	{:else}
		<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
			{#each data.tags as entry (entry.tag)}
				<li>
					<a
						href="/knowledge?tag={encodeURIComponent(entry.tag)}"
						class="flex items-center justify-between gap-3 card border border-surface-200 bg-white px-4 py-3 shadow-sm transition-colors hover:border-primary-300 hover:bg-surface-50"
					>
						<span class="truncate text-sm font-semibold text-primary-700">{entry.tag}</span>
						<span
							class="shrink-0 rounded-full bg-surface-100 px-2.5 py-0.5 text-xs font-medium text-surface-700 tabular-nums"
						>
							{entry.page_count} {entry.page_count === 1 ? 'page' : 'pages'}
						</span>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</div>
