<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import KnowledgeEditor, {
		type KnowledgeEditorFieldError,
		type KnowledgeEditorPreview
	} from '$lib/components/knowledge/KnowledgeEditor.svelte';

	let { data, form } = $props();

	let draft = $derived(
		(form as { draft?: { title?: string; body_markdown?: string; tags?: string } } | null)?.draft
	);
	let preview = $derived((form as { preview?: KnowledgeEditorPreview } | null)?.preview ?? null);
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
	let fieldErrors = $derived(
		Array.isArray((form as { fields?: unknown } | null)?.fields)
			? (form as { fields: KnowledgeEditorFieldError[] }).fields
			: []
	);
	let ambiguousCommit = $derived(
		(form as { ambiguousCommit?: boolean } | null)?.ambiguousCommit === true
	);
</script>

<svelte:head>
	<title>New Page — Knowledge Base | Denials Tracker</title>
</svelte:head>

<div class="isolate mx-auto w-full max-w-6xl space-y-5">
	<div class="space-y-2">
		<a
			href="/knowledge"
			class="inline-flex items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" />
			<span>Back to Knowledge Base</span>
		</a>
		<h1 class="text-2xl font-bold tracking-tight text-surface-900">New page</h1>
		<p class="text-sm text-surface-600">Create a clinic workflow, procedure, or reference page.</p>
	</div>

	{#if data.prefillError && !draft}
		<p
			class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"
			role="status"
		>
			{data.prefillError}
		</p>
	{/if}

	<KnowledgeEditor
		mode="create"
		saved={{ title: data.prefillTitle ?? '', body_markdown: '', tags: [] }}
		initialTitle={draft?.title ?? data.prefillTitle ?? ''}
		initialBody={draft?.body_markdown ?? ''}
		initialTags={draft?.tags ?? ''}
		cancelHref="/knowledge"
		{formError}
		{formCode}
		{fieldErrors}
		{ambiguousCommit}
		{preview}
	/>
</div>
