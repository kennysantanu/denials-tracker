<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Trash2 from '@lucide/svelte/icons/trash-2';

	let { data, form } = $props();

	let isDeleted = $derived(Boolean(data.page.deleted_at));
	let formError = $derived(
		typeof (form as { error?: unknown } | null)?.error === 'string'
			? (form as { error: string }).error
			: null
	);
	let formCode = $derived(
		typeof (form as { code?: unknown } | null)?.code === 'string'
			? (form as { code: string }).code
			: null
	);
	let ambiguousCommit = $derived(
		(form as { ambiguousCommit?: boolean } | null)?.ambiguousCommit === true
	);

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

	function operationBadgeClass(op: string): string {
		switch (op) {
			case 'delete':
				return 'bg-red-100 text-red-800';
			case 'restore':
				return 'bg-emerald-100 text-emerald-800';
			case 'create':
			case 'import':
				return 'bg-primary-100 text-primary-800';
			default:
				return 'bg-surface-100 text-surface-700';
		}
	}
</script>

<svelte:head>
	<title>History: {data.page.title} — Knowledge Base | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-5xl space-y-6">
	<div class="space-y-3">
		<div class="flex flex-wrap items-center gap-3 text-sm">
			{#if isDeleted}
				<a
					href="/knowledge/history"
					class="inline-flex items-center gap-1.5 font-medium text-surface-600 hover:text-primary-700 hover:underline"
				>
					<ArrowLeft class="h-4 w-4" aria-hidden="true" />
					<span>Back to Deleted pages</span>
				</a>
			{:else}
				<a
					href={data.page.path}
					class="inline-flex items-center gap-1.5 font-medium text-surface-600 hover:text-primary-700 hover:underline"
				>
					<ArrowLeft class="h-4 w-4" aria-hidden="true" />
					<span>Back to {data.page.title}</span>
				</a>
			{/if}
		</div>

		<header class="flex flex-wrap items-start justify-between gap-4">
			<div class="space-y-1">
				<h1 class="text-2xl font-bold tracking-tight text-surface-900">
					History: {data.page.title}
				</h1>
				<p class="text-sm text-surface-600">
					Slug: <code class="font-mono text-xs">{data.page.slug}</code> · Last updated
					{formatTimestamp(data.page.updated_at)}
				</p>
			</div>

			{#if !isDeleted}
				<form method="POST" action="?/delete">
					<input type="hidden" name="expected_updated_at" value={data.page.updated_at} />
					<button
						type="submit"
						class="btn inline-flex items-center gap-1.5 preset-outlined-error-500 btn-sm text-error-700"
					>
						<Trash2 class="h-4 w-4" aria-hidden="true" />
						<span>Delete page</span>
					</button>
				</form>
			{/if}
		</header>
	</div>

	{#if isDeleted || data.statusNotice === 'deleted'}
		<div
			class="rounded-base border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
			role="status"
			data-testid="kb-deleted-banner"
		>
			<p class="font-semibold">This page is deleted.</p>
			<p class="mt-0.5 text-xs text-amber-900">
				Inspect any live revision below and select Restore to revive this page with its original
				section anchors.
			</p>
		</div>
	{/if}

	{#if formError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			<p class="font-medium">{formError}</p>
			{#if formCode === 'version_conflict'}
				<a
					href="{data.page.path}/history"
					class="mt-2 inline-block text-xs font-semibold underline"
				>
					Reload history
				</a>
			{/if}
			{#if ambiguousCommit}
				<p class="mt-1 text-xs">
					Reload history and verify the latest revision before retrying.
				</p>
			{/if}
		</div>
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
		<section
			class="space-y-4 card border border-primary-200 bg-white p-5 shadow-sm"
			aria-label="Selected revision snapshot"
			data-testid="kb-selected-revision"
		>
			<div class="flex flex-wrap items-start justify-between gap-3 border-b border-surface-200 pb-3">
				<div>
					<p class="text-xs font-semibold tracking-wide text-primary-700 uppercase">
						Revision #{data.selectedRevision.revision_no} ({data.selectedRevision.operation} ·
						{data.selectedRevision.source})
					</p>
					<h2 class="mt-0.5 text-lg font-bold text-surface-900">{data.selectedRevision.title}</h2>
					<p class="text-xs text-surface-500">
						Recorded {formatTimestamp(data.selectedRevision.recorded_at)} · Slug
						<code class="font-mono">{data.selectedRevision.slug}</code>
					</p>
				</div>

				<div class="flex items-center gap-2">
					{#if !data.selectedRevision.is_deleted}
						<form method="POST" action="?/restore">
							<input type="hidden" name="page_id" value={data.page.id} />
							<input type="hidden" name="revision_id" value={data.selectedRevision.id} />
							<input type="hidden" name="expected_updated_at" value={data.page.updated_at} />
							<button type="submit" class="btn inline-flex items-center gap-1.5 preset-filled-primary-500 btn-sm">
								<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
								<span>Restore this revision</span>
							</button>
						</form>
					{/if}
					<a href="{data.page.path}/history" class="btn preset-tonal btn-sm">Close snapshot</a>
				</div>
			</div>

			{#if data.selectedRevision.tags.length > 0}
				<div class="flex flex-wrap gap-1.5">
					{#each data.selectedRevision.tags as tag (tag)}
						<span class="rounded-full bg-surface-100 px-2.5 py-0.5 text-xs text-surface-700">
							{tag}
						</span>
					{/each}
				</div>
			{/if}

			{#if data.selectedRevisionHtml}
				<div class="prose prose-sm max-w-none text-surface-800">
					{@html data.selectedRevisionHtml}
				</div>
			{/if}
		</section>
	{/if}

	<section class="space-y-3" aria-label="Revision list">
		<h2 class="text-base font-semibold text-surface-900">Revisions</h2>

		{#if data.revisions.length === 0}
			<p class="text-sm text-surface-500">No revisions recorded.</p>
		{:else}
			<ul class="divide-y divide-surface-200 card border border-surface-200 bg-white shadow-sm">
				{#each data.revisions as rev (rev.id)}
					<li class="flex flex-wrap items-center justify-between gap-3 p-4">
						<div class="min-w-0 flex-1 space-y-1">
							<div class="flex flex-wrap items-center gap-2">
								<span class="font-mono text-xs font-semibold text-surface-600">
									#{rev.revision_no}
								</span>
								<span
									class="rounded-full px-2 py-0.5 text-xs font-medium {operationBadgeClass(
										rev.operation
									)}"
								>
									{rev.operation}
								</span>
								<span class="rounded-full bg-surface-100 px-2 py-0.5 text-xs text-surface-600">
									{rev.source}
								</span>
								<span class="truncate text-sm font-medium text-surface-900">{rev.title}</span>
							</div>
							<p class="text-xs text-surface-500">
								{formatTimestamp(rev.recorded_at)} · Slug <code class="font-mono">{rev.slug}</code>
								{#if rev.is_deleted}
									· Delete snapshot (not restorable)
								{/if}
							</p>
						</div>

						<div class="flex shrink-0 flex-wrap items-center gap-2">
							<a
								href="{data.page.path}/history?revision={encodeURIComponent(rev.id)}"
								class="btn preset-tonal btn-sm"
							>
								View snapshot
							</a>
							{#if !rev.is_deleted}
								<form method="POST" action="?/restore">
									<input type="hidden" name="page_id" value={data.page.id} />
									<input type="hidden" name="revision_id" value={rev.id} />
									<input type="hidden" name="expected_updated_at" value={data.page.updated_at} />
									<button
										type="submit"
										class="btn inline-flex items-center gap-1 preset-outlined-primary-500 btn-sm"
									>
										<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
										<span>Restore</span>
									</button>
								</form>
							{/if}
						</div>
					</li>
				{/each}
			</ul>

			{#if data.cursor || data.next_cursor}
				<nav class="flex items-center justify-between pt-2" aria-label="Revision pagination">
					<div>
						{#if data.cursor}
							<a href="{data.page.path}/history" class="btn preset-tonal btn-sm">Newest revisions</a>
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
