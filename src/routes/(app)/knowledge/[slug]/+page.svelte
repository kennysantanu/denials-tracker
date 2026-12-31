<script lang="ts">
	import KnowledgeCopyLink from '$lib/components/knowledge/KnowledgeCopyLink.svelte';
	import KnowledgeToc from '$lib/components/knowledge/KnowledgeToc.svelte';
	import { formatDate } from '$lib/utils';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import History from '@lucide/svelte/icons/history';
	import Pencil from '@lucide/svelte/icons/pencil';

	let { data } = $props();

	let headingSections = $derived(
		data.page.sections.flatMap(({ id, heading }) => (heading === null ? [] : [{ id, heading }]))
	);
	// Anchored to a tag, because page text may quote the class but always escapes "<".
	const MISSING_LINK = /<a [^>]*class="knowledge-link knowledge-link-missing"/;
	let hasMissingLinks = $derived(data.canWrite && MISSING_LINK.test(data.renderedHtml));
</script>

<svelte:head>
	<title>{data.page.title} — Knowledge Base | Denials Tracker</title>
</svelte:head>

<div class="isolate mx-auto w-full max-w-6xl space-y-6 pb-20 md:pb-0">
	<header class="space-y-3">
		<a
			href="/knowledge"
			class="inline-flex items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" />
			<span>Back to Knowledge Base</span>
		</a>

		<div class="flex flex-wrap items-start justify-between gap-4">
			<h1 class="min-w-0 flex-1 text-2xl font-bold tracking-tight break-words text-surface-900">
				{data.page.title}
			</h1>
			<div class="hidden shrink-0 items-center gap-2 md:flex">
				<KnowledgeCopyLink path={data.page.path} />
				{#if data.canManage}
					<a href="{data.page.path}/history" class="btn preset-tonal btn-sm">
						<History class="h-4 w-4" aria-hidden="true" />
						<span>History</span>
					</a>
				{/if}
				{#if data.canWrite}
					<a href="{data.page.path}/edit" class="btn preset-filled-primary-500 btn-sm">
						<Pencil class="h-4 w-4" aria-hidden="true" />
						<span>Edit</span>
					</a>
				{/if}
			</div>
		</div>

		<dl
			class="flex flex-wrap gap-x-5 gap-y-1 text-sm text-surface-600"
			data-testid="kb-attribution"
		>
			<div class="flex gap-1.5">
				<dt>Author</dt>
				<dd class="font-medium break-words text-surface-800">
					{data.attribution.author ?? 'Unknown author'}
				</dd>
			</div>
			<div class="flex gap-1.5">
				<dt>Updated</dt>
				<dd class="font-medium text-surface-800">{formatDate(data.page.updated_at)}</dd>
			</div>
			{#if data.attribution.editorDiffers}
				<div class="flex gap-1.5">
					<dt>Last edited by</dt>
					<dd class="font-medium break-words text-surface-800">
						{data.attribution.editor ?? 'Unknown editor'}
					</dd>
				</div>
			{/if}
		</dl>

		{#if data.page.tags.length > 0}
			<ul class="flex flex-wrap gap-1.5" aria-label="Tags">
				{#each data.page.tags as tag (tag)}
					<li>
						<a
							href="/knowledge?tag={encodeURIComponent(tag)}"
							class="inline-block rounded-full border border-surface-200 bg-white px-2.5 py-0.5 text-xs font-medium break-words text-primary-700 hover:border-primary-300 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500"
						>
							{tag}
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	</header>

	<div
		class={[
			'grid gap-6',
			headingSections.length > 0 && 'lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-8'
		]}
	>
		{#if headingSections.length > 0}
			{#key data.page.id}
				<KnowledgeToc sections={headingSections} path={data.page.path} />
			{/key}
		{/if}

		<div class="min-w-0">
			<article
				class="mx-auto prose prose-sm max-w-[72ch] card border border-surface-200 bg-white p-5 break-words text-surface-800 sm:prose sm:max-w-[72ch] sm:p-6 [&_a]:scroll-mb-24 [&_a.knowledge-link-missing]:text-error-700 [&_a.knowledge-link-missing]:decoration-dashed [&_pre]:overflow-x-auto [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto"
			>
				<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by the server renderer -->
				{@html data.renderedHtml}
			</article>
			{#if hasMissingLinks}
				<p class="mx-auto mt-2 max-w-[72ch] text-xs text-surface-600">
					Links with a dashed underline point to pages that do not exist yet. Follow one to create
					the page.
				</p>
			{/if}
		</div>
	</div>

	<!-- Mobile actions. The page root reserves the space this bar covers. -->
	<div
		class="fixed inset-x-0 bottom-0 z-10 flex items-center justify-around gap-2 border-t border-surface-200 bg-white px-4 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:hidden"
		role="group"
		aria-label="Page actions"
		data-testid="kb-mobile-actions"
	>
		<KnowledgeCopyLink path={data.page.path} />
		{#if data.canManage}
			<a href="{data.page.path}/history" class="btn preset-tonal btn-sm">
				<History class="h-4 w-4" aria-hidden="true" />
				<span>History</span>
			</a>
		{/if}
		{#if data.canWrite}
			<a href="{data.page.path}/edit" class="btn preset-filled-primary-500 btn-sm">
				<Pencil class="h-4 w-4" aria-hidden="true" />
				<span>Edit</span>
			</a>
		{/if}
	</div>
</div>
