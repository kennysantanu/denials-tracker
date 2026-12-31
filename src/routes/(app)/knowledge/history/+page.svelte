<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';

	let { data } = $props();

	function formatTimestamp(ts: string | null | undefined): string {
		if (!ts) return '—';
		const d = new Date(ts);
		if (Number.isNaN(d.getTime())) return ts;
		return d.toLocaleString('en-US', {
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit'
		});
	}
</script>

<svelte:head>
	<title>Deleted Pages — Knowledge Base | Denials Tracker</title>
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
		<h1 class="text-2xl font-bold tracking-tight text-surface-900">Deleted pages</h1>
		<p class="text-sm text-surface-600">
			Inspect deleted Knowledge Base pages and restore a live revision when needed.
		</p>
	</div>

	{#if data.pages.length === 0}
		<div
			class="card border border-surface-200 bg-white px-6 py-10 text-center text-sm text-surface-600"
		>
			No deleted Knowledge Base pages.
		</div>
	{:else}
		<ul class="divide-y divide-surface-200 card border border-surface-200 bg-white shadow-sm">
			{#each data.pages as item (item.id)}
				<li class="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-surface-50">
					<div class="min-w-0 flex-1 space-y-1">
						<a
							href="{item.path}/history"
							class="text-base font-semibold text-primary-700 hover:underline"
						>
							{item.title}
						</a>
						<p class="text-xs text-surface-500">
							Deleted {formatTimestamp(item.deleted_at)} · Slug
							<code class="font-mono">{item.slug}</code>
						</p>
					</div>

					<a href="{item.path}/history" class="btn preset-tonal btn-sm">Inspect &amp; restore</a>
				</li>
			{/each}
		</ul>

		{#if data.cursor || data.next_cursor}
			<nav class="flex items-center justify-between pt-2" aria-label="Deleted pages pagination">
				<div>
					{#if data.cursor}
						<a href="/knowledge/history" class="btn preset-tonal btn-sm">First page</a>
					{/if}
				</div>
				<div>
					{#if data.next_cursor}
						<a
							href="/knowledge/history?cursor={encodeURIComponent(data.next_cursor)}"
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
</div>
