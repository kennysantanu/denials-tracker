<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import KnowledgeDiff from '$lib/components/knowledge/KnowledgeDiff.svelte';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Trash2 from '@lucide/svelte/icons/trash-2';

	interface ActionFailure {
		action?: string;
		error?: string;
		code?: string;
		ambiguousCommit?: boolean;
		current_title?: string | null;
		fields?: { field: string; code: string }[];
	}

	let { data, form } = $props();

	let failure = $derived((form as ActionFailure | null)?.error ? (form as ActionFailure) : null);
	let deleteFailure = $derived(failure?.action === 'delete' ? failure : null);
	let isDeleted = $derived(Boolean(data.page.deleted_at));
	let currentTitle = $derived(deleteFailure?.current_title ?? data.page.title);
	let titleMismatch = $derived(
		deleteFailure?.fields?.some((field) => field.field === 'confirm_title') ?? false
	);

	let enhanced = $state(false);
	let actionsOpen = $state(untrack(() => deleteFailure !== null));
	let dialogEl = $state<HTMLDialogElement>();
	let actionsSummary = $state<HTMLElement>();

	onMount(() => {
		enhanced = true;
	});

	// The confirmation is an inline form until scripting moves it into a dialog. A failed
	// attempt reloads the page, so the dialog opens again with the reason.
	$effect(() => {
		if (dialogEl && untrack(() => deleteFailure)) dialogEl.showModal();
	});

	function closeDialog() {
		actionsOpen = false;
		actionsSummary?.focus();
	}

	function closeActions(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !actionsOpen || dialogEl?.open) return;
		closeDialog();
	}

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

	const OPERATIONS = {
		create: { label: 'Created', style: 'bg-primary-100 text-primary-800' },
		import: { label: 'Imported', style: 'bg-primary-100 text-primary-800' },
		update: { label: 'Edited', style: 'bg-surface-100 text-surface-700' },
		restore: { label: 'Restored', style: 'bg-emerald-100 text-emerald-800' },
		delete: { label: 'Deleted', style: 'bg-red-100 text-red-800' }
	};
</script>

<svelte:head>
	<title>History: {data.page.title} — Knowledge Base | Denials Tracker</title>
</svelte:head>

<svelte:window onkeydown={closeActions} />

{#snippet failureMessage(item: ActionFailure)}
	<div
		class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
		role="alert"
		data-testid="kb-action-error"
	>
		<p class="font-medium">{item.error}</p>
		{#if item.code === 'version_conflict'}
			<p class="mt-1 text-xs">This page now shows the latest version.</p>
		{/if}
		{#if item.ambiguousCommit}
			<p class="mt-1 text-xs">Reload history and verify the latest revision before retrying.</p>
		{/if}
	</div>
{/snippet}

{#snippet deleteForm()}
	<form method="POST" action="?/delete" class="space-y-3 text-left">
		<input type="hidden" name="expected_updated_at" value={data.page.updated_at} />
		{#if deleteFailure}
			{@render failureMessage(deleteFailure)}
		{/if}
		<p class="text-sm text-surface-700">
			Deleting hides this page from readers, search, and the AI. An administrator can restore it
			from Deleted pages.
		</p>
		<div class="space-y-1">
			<label for="kb-confirm-title" class="block text-sm font-medium text-surface-800">
				Type the page title to confirm:
				<span class="block font-semibold break-words whitespace-pre-wrap text-surface-900"
					>{currentTitle}</span
				>
			</label>
			<input
				id="kb-confirm-title"
				name="confirm_title"
				type="text"
				required
				autocomplete="off"
				aria-invalid={titleMismatch ? 'true' : undefined}
				class="input w-full text-sm"
			/>
		</div>
		<div class="flex flex-wrap justify-end gap-2">
			{#if enhanced}
				<button type="button" class="btn preset-tonal btn-sm" onclick={() => dialogEl?.close()}>
					Cancel
				</button>
			{/if}
			<button type="submit" class="btn preset-filled-error-500 btn-sm">Delete this page</button>
		</div>
	</form>
{/snippet}

<div class="isolate mx-auto w-full max-w-5xl space-y-6">
	<header class="space-y-3">
		<a
			href={isDeleted ? '/knowledge/history' : data.page.path}
			class="inline-flex max-w-full items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
			<span class="min-w-0 break-words">
				Back to {isDeleted ? 'Deleted pages' : data.page.title}
			</span>
		</a>

		<div class="flex flex-wrap items-start justify-between gap-4">
			<div class="min-w-0 flex-1 space-y-1">
				<h1 class="text-2xl font-bold tracking-tight break-words text-surface-900">
					History: {data.page.title}
				</h1>
				<p class="text-sm text-surface-600">
					{isDeleted ? 'Deleted' : 'Last updated'}
					{formatTimestamp(data.page.deleted_at ?? data.page.updated_at)}
				</p>
			</div>

			{#if !isDeleted}
				<details class="relative" bind:open={actionsOpen}>
					<summary
						bind:this={actionsSummary}
						class="btn cursor-pointer list-none preset-tonal btn-sm [&::-webkit-details-marker]:hidden"
					>
						<Ellipsis class="h-4 w-4" aria-hidden="true" />
						<span>Actions</span>
					</summary>
					{#if enhanced}
						<div
							class="absolute right-0 z-20 mt-1 min-w-44 rounded-container border border-surface-200 bg-white py-1 shadow-lg"
						>
							<button
								type="button"
								class="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-error-700 hover:bg-surface-100"
								onclick={() => dialogEl?.showModal()}
							>
								<Trash2 class="h-4 w-4" aria-hidden="true" />
								<span>Delete page</span>
							</button>
						</div>
					{:else}
						<section
							class="absolute right-0 z-20 mt-1 w-[min(24rem,calc(100vw-2rem))] rounded-container border border-surface-200 bg-white p-4 shadow-lg"
							aria-label="Delete page"
						>
							{@render deleteForm()}
						</section>
					{/if}
				</details>
			{/if}
		</div>
	</header>

	{#if enhanced && !isDeleted}
		<dialog
			bind:this={dialogEl}
			onclose={closeDialog}
			aria-labelledby="kb-delete-heading"
			class="m-auto w-[min(28rem,calc(100vw-2rem))] space-y-3 rounded-container border border-surface-200 bg-white p-5 shadow-lg backdrop:bg-black/40"
		>
			<h2 id="kb-delete-heading" class="text-lg font-semibold text-surface-900">Delete page</h2>
			{@render deleteForm()}
		</dialog>
	{/if}

	{#if isDeleted}
		<div
			class="rounded-base border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
			role="status"
			data-testid="kb-deleted-banner"
		>
			<p class="font-semibold">This page is deleted.</p>
			<p class="mt-0.5 text-xs text-amber-900">
				View an earlier revision below, then restore it to bring the page back with its original
				section links.
			</p>
		</div>
	{/if}

	{#if failure && (!deleteFailure || isDeleted)}
		{@render failureMessage(failure)}
	{/if}

	{#if data.selectedRevisionError}
		<div
			class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"
			role="alert"
		>
			{data.selectedRevisionError}
		</div>
	{/if}

	{#if data.selectedRevision}
		{@const selected = data.selectedRevision}
		<section
			class="space-y-5 card border border-primary-200 bg-white p-4 sm:p-5"
			aria-labelledby="kb-selected-heading"
			data-testid="kb-selected-revision"
		>
			<div
				class="flex flex-wrap items-start justify-between gap-3 border-b border-surface-200 pb-3"
			>
				<div class="min-w-0">
					<h2 id="kb-selected-heading" class="text-lg font-bold text-surface-900">
						Revision {selected.revision_no}
						{#if selected.is_current}<span class="font-normal">(current)</span>{/if}
					</h2>
					<p class="text-sm break-words text-surface-600">
						{OPERATIONS[selected.operation].label}
						{formatTimestamp(selected.recorded_at)} by {selected.actor}
					</p>
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<a href="{data.page.path}/history" class="btn preset-tonal btn-sm">Close snapshot</a>
					{#if selected.can_restore}
						<form method="POST" action="?/restore">
							<input type="hidden" name="revision_id" value={selected.id} />
							<input type="hidden" name="expected_updated_at" value={data.page.updated_at} />
							<button type="submit" class="btn preset-filled-primary-500 btn-sm">
								<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
								<span>Restore this revision</span>
							</button>
						</form>
					{/if}
				</div>
			</div>

			{#if data.comparison}
				{@const comparison = data.comparison}
				<div class="space-y-3" data-testid="kb-comparison">
					<h3 class="text-base font-semibold text-surface-900">
						Compared with the {isDeleted ? 'deleted page' : 'current version'}
					</h3>
					<dl class="space-y-1 text-sm break-words text-surface-700">
						<div>
							<dt class="inline font-medium">Title:</dt>
							<dd class="inline">
								{#if comparison.title}
									“{comparison.title.selected}” in this revision, “{comparison.title.current}” now
								{:else}
									unchanged
								{/if}
							</dd>
						</div>
						<div>
							<dt class="inline font-medium">Tags:</dt>
							<dd class="inline">
								{#if comparison.tags.removed.length === 0 && comparison.tags.added.length === 0}
									unchanged
								{:else}
									{#if comparison.tags.removed.length > 0}
										only in this revision: {comparison.tags.removed.join(', ')}.
									{/if}
									{#if comparison.tags.added.length > 0}
										added since: {comparison.tags.added.join(', ')}.
									{/if}
								{/if}
							</dd>
						</div>
					</dl>
					{#if comparison.body}
						<KnowledgeDiff
							diff={comparison.body}
							removedLabel="This revision"
							addedLabel={isDeleted ? 'Deleted page' : 'Current version'}
						/>
					{:else if comparison.fullBodies}
						<p class="text-sm text-surface-700">
							These versions are too different to compare line by line. Both are shown in full.
						</p>
						<div class="grid gap-3 md:grid-cols-2">
							<label class="block min-w-0 text-sm font-medium">
								This revision
								<textarea
									readonly
									rows="16"
									class="mt-1 textarea w-full font-mono text-xs"
									value={comparison.fullBodies.selected}
								></textarea>
							</label>
							<label class="block min-w-0 text-sm font-medium">
								{isDeleted ? 'Deleted page' : 'Current version'}
								<textarea
									readonly
									rows="16"
									class="mt-1 textarea w-full font-mono text-xs"
									value={comparison.fullBodies.current}
								></textarea>
							</label>
						</div>
					{/if}
				</div>
			{/if}

			{#if data.selectedRevisionHtml}
				<div class="space-y-2">
					<h3 class="text-base font-semibold text-surface-900">Snapshot</h3>
					<p class="text-sm break-words text-surface-700">
						{selected.title}{selected.tags.length > 0 ? ` · ${selected.tags.join(', ')}` : ''}
					</p>
					<div
						class="prose prose-sm max-w-[72ch] break-words text-surface-800 [&_pre]:overflow-x-auto [&_table]:block [&_table]:overflow-x-auto"
					>
						<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by the server renderer -->
						{@html data.selectedRevisionHtml}
					</div>
				</div>
			{/if}
		</section>
	{/if}

	<section class="space-y-3" aria-labelledby="kb-revisions-heading">
		<h2 id="kb-revisions-heading" class="text-base font-semibold text-surface-900">Revisions</h2>

		{#if data.revisions.length === 0}
			<p class="text-sm text-surface-500">No revisions recorded.</p>
		{:else}
			<ol class="divide-y divide-surface-200 card border border-surface-200 bg-white">
				{#each data.revisions as rev (rev.id)}
					<li class="flex flex-wrap items-center justify-between gap-3 p-4">
						<div class="min-w-0 flex-1 basis-60 space-y-1">
							<p class="flex flex-wrap items-center gap-2 text-sm">
								<span class="font-semibold text-surface-900">Revision {rev.revision_no}</span>
								<span
									class="rounded-full px-2 py-0.5 text-xs font-medium {OPERATIONS[rev.operation]
										.style}"
								>
									{OPERATIONS[rev.operation].label}
								</span>
								{#if rev.is_current}
									<span
										class="rounded-full preset-tonal-primary px-2 py-0.5 text-xs font-medium text-primary-700"
									>
										Current
									</span>
								{/if}
							</p>
							<p class="text-sm break-words text-surface-700">{rev.summary}</p>
							<p class="text-xs break-words text-surface-500">
								{formatTimestamp(rev.recorded_at)} · {rev.actor}
							</p>
						</div>
						<a
							href="{data.page.path}/history?{data.cursor
								? `cursor=${encodeURIComponent(data.cursor)}&`
								: ''}revision={encodeURIComponent(rev.id)}"
							aria-current={data.selectedRevision?.id === rev.id ? 'true' : undefined}
							class="btn shrink-0 preset-tonal btn-sm"
						>
							View snapshot<span class="sr-only">, revision {rev.revision_no}</span>
						</a>
					</li>
				{/each}
			</ol>

			{#if data.cursor || data.next_cursor}
				<nav class="flex items-center justify-between pt-2" aria-label="Revision pagination">
					<div>
						{#if data.cursor}
							<a href="{data.page.path}/history" class="btn preset-tonal btn-sm">
								Newest revisions
							</a>
						{/if}
					</div>
					<div>
						{#if data.next_cursor}
							<a
								href="{data.page.path}/history?cursor={encodeURIComponent(data.next_cursor)}"
								class="btn preset-tonal btn-sm"
								rel="next"
							>
								Older revisions
							</a>
						{/if}
					</div>
				</nav>
			{/if}
		{/if}
	</section>
</div>
