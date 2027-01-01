<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import KnowledgeEditor, {
		type KnowledgeEditorFieldError,
		type KnowledgeEditorLatest,
		type KnowledgeEditorPreview
	} from '$lib/components/knowledge/KnowledgeEditor.svelte';

	let { data, form } = $props();

	let draft = $derived(
		(
			form as {
				draft?: {
					title?: string;
					body_markdown?: string;
					tags?: string;
					expected_updated_at?: string;
				};
			} | null
		)?.draft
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
	let currentUpdatedAt = $derived(
		typeof (form as { current_updated_at?: unknown } | null)?.current_updated_at === 'string'
			? (form as { current_updated_at: string }).current_updated_at
			: null
	);
	let canonicalPath = $derived(
		typeof (form as { canonical_path?: unknown } | null)?.canonical_path === 'string'
			? (form as { canonical_path: string }).canonical_path
			: null
	);
	let ambiguousCommit = $derived(
		(form as { ambiguousCommit?: boolean } | null)?.ambiguousCommit === true
	);

	let latest = $derived((form as { latest?: KnowledgeEditorLatest | null } | null)?.latest ?? null);

	let initialTitle = $derived(draft?.title ?? data.page.title);
	let initialBody = $derived(draft?.body_markdown ?? data.page.body_markdown);
	let initialTags = $derived(draft?.tags ?? data.page.tags.join(', '));
	let expectedUpdatedAt = $derived(draft?.expected_updated_at ?? data.page.updated_at);
</script>

<svelte:head>
	<title>Edit {data.page.title} — Knowledge Base | Denials Tracker</title>
</svelte:head>

<div class="isolate mx-auto w-full max-w-6xl space-y-5">
	<div class="space-y-2">
		<a
			href={data.page.path}
			class="inline-flex items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" />
			<span>Back to {data.page.title}</span>
		</a>
		<h1 class="text-2xl font-bold tracking-tight text-surface-900">Edit page</h1>
		<p class="text-sm text-surface-600">
			Saving creates a new revision and updates search indexing immediately.
		</p>
	</div>

	{#key data.page.id}
		<KnowledgeEditor
			mode="edit"
			{initialTitle}
			{initialBody}
			{initialTags}
			{expectedUpdatedAt}
			saved={data.page}
			cancelHref={data.page.path}
			reloadHref="{canonicalPath ?? data.page.path}/edit"
			{formError}
			{formCode}
			{fieldErrors}
			{currentUpdatedAt}
			{canonicalPath}
			{ambiguousCommit}
			{preview}
			{latest}
		/>
	{/key}
</div>
