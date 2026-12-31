<script lang="ts">
	import { page } from '$app/state';
	import { formatDate } from '$lib/utils';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import History from '@lucide/svelte/icons/history';
	import Pencil from '@lucide/svelte/icons/pencil';

	let { data } = $props();

	let effectivePermissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canWrite = $derived(
		effectivePermissions['knowledge.write'] === true ||
			effectivePermissions['break_glass.admin'] === true
	);

	let headingSections = $derived(
		data.page.sections.filter((sec: (typeof data.page.sections)[number]) => sec.heading !== null)
	);
</script>

<svelte:head>
	<title>{data.page.title} — Knowledge Base | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-5xl space-y-6">
	<div class="space-y-3">
		<a
			href="/knowledge"
			class="inline-flex items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" />
			<span>Back to Knowledge Base</span>
		</a>

		<header class="flex flex-wrap items-start justify-between gap-4">
			<div class="min-w-0 flex-1 space-y-2">
				<h1 class="text-2xl font-bold tracking-tight break-words text-surface-900">
					{data.page.title}
				</h1>

				<div class="flex flex-wrap items-center gap-2 text-xs text-surface-500">
					<span>Updated {formatDate(data.page.updated_at)}</span>
					{#if data.page.tags.length > 0}
						<span aria-hidden="true">·</span>
						<div class="flex flex-wrap gap-1.5">
							{#each data.page.tags as tag (tag)}
								<a
									href="/knowledge?tag={encodeURIComponent(tag)}"
									class="rounded-full bg-surface-100 px-2.5 py-0.5 font-medium text-surface-700 hover:bg-surface-200"
								>
									{tag}
								</a>
							{/each}
						</div>
					{/if}
				</div>
			</div>

			<div class="flex shrink-0 flex-wrap items-center gap-2">
				{#if canWrite}
					<a href="{data.page.path}/edit" class="btn preset-filled-primary-500 btn-sm">
						<Pencil class="h-4 w-4" aria-hidden="true" />
						<span>Edit</span>
					</a>
				{/if}
				{#if data.canManage}
					<a href="{data.page.path}/history" class="btn preset-tonal btn-sm">
						<History class="h-4 w-4" aria-hidden="true" />
						<span>History</span>
					</a>
				{/if}
			</div>
		</header>
	</div>

	{#if headingSections.length > 1}
		<nav
			class="card border border-surface-200 bg-surface-50 p-4"
			aria-label="Page sections"
		>
			<p class="mb-2 text-xs font-semibold tracking-wide text-surface-500 uppercase">Sections</p>
			<ul class="flex flex-wrap gap-x-4 gap-y-1 text-sm">
				{#each headingSections as section (section.id)}
					<li>
						<a href="#kb-{section.id}" class="text-primary-700 hover:underline">
							{section.heading}
						</a>
					</li>
				{/each}
			</ul>
		</nav>
	{/if}

	<article
		class="prose prose-sm max-w-none card border border-surface-200 bg-white p-6 text-surface-800 shadow-sm sm:prose"
	>
		{@html data.renderedHtml}
	</article>
</div>
