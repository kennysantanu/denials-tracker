<script lang="ts">
	import { untrack } from 'svelte';
	import {
		KNOWLEDGE_SUGGEST_MAX_LIMIT,
		KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX,
		KNOWLEDGE_TAG_MAX_COUNT,
		KNOWLEDGE_TITLE_MAX_LENGTH,
		normalizeKnowledgeTag
	} from '$lib/knowledge/contracts.mjs';
	import { knowledgeLinkAutocomplete } from '$lib/components/ui/knowledgeLinkAutocomplete';
	import X from '@lucide/svelte/icons/x';

	export interface KnowledgeEditorFieldError {
		field: string;
		code: string;
		message?: string;
	}

	export interface KnowledgeEditorPreview {
		title: string;
		tags: string[];
		html: string;
		sectionCount?: number;
	}

	interface Props {
		mode: 'create' | 'edit';
		initialTitle?: string;
		initialBody?: string;
		initialTags?: string;
		expectedUpdatedAt?: string;
		cancelHref?: string;
		formError?: string | null;
		formCode?: string | null;
		fieldErrors?: KnowledgeEditorFieldError[];
		currentUpdatedAt?: string | null;
		canonicalPath?: string | null;
		ambiguousCommit?: boolean;
		preview?: KnowledgeEditorPreview | null;
		reloadHref?: string;
	}

	let {
		mode,
		initialTitle = '',
		initialBody = '',
		initialTags = '',
		expectedUpdatedAt = '',
		cancelHref = '/knowledge',
		formError = null,
		formCode = null,
		fieldErrors = [],
		currentUpdatedAt = null,
		canonicalPath = null,
		ambiguousCommit = false,
		preview = null,
		reloadHref
	}: Props = $props();

	let title = $state(untrack(() => initialTitle));
	let bodyMarkdown = $state(untrack(() => initialBody));
	let tagsInput = $state(untrack(() => initialTags));

	// Sync when server returns updated draft props (e.g. preview or validation failure)
	let lastSyncKey = $state(
		untrack(() => `${initialTitle}\u0000${initialBody}\u0000${initialTags}\u0000${expectedUpdatedAt}`)
	);
	$effect(() => {
		const nextKey = `${initialTitle}\u0000${initialBody}\u0000${initialTags}\u0000${expectedUpdatedAt}`;
		if (nextKey !== lastSyncKey) {
			lastSyncKey = nextKey;
			title = initialTitle;
			bodyMarkdown = initialBody;
			tagsInput = initialTags;
		}
	});

	let parsedTags = $derived.by(() => {
		const parts = tagsInput
			.split(/[,\n]+/)
			.map((p) => normalizeKnowledgeTag(p))
			.filter((t): t is string => t !== null);
		return [...new Set(parts)];
	});

	// Progressive tag autocomplete state
	let tagSuggestions = $state<string[]>([]);
	let activeTagSuggestion = $state(-1);
	let tagSuggestTimer: ReturnType<typeof setTimeout> | null = null;
	let tagSuggestAbort: AbortController | null = null;
	let tagSuggestSeq = 0;

	function currentTagFragment(raw: string): string {
		const lastComma = raw.lastIndexOf(',');
		return raw.slice(lastComma + 1).trim();
	}

	function closeTagSuggestions() {
		if (tagSuggestTimer !== null) {
			clearTimeout(tagSuggestTimer);
			tagSuggestTimer = null;
		}
		tagSuggestAbort?.abort();
		tagSuggestAbort = null;
		tagSuggestions = [];
		activeTagSuggestion = -1;
	}

	async function fetchTagSuggestions(prefix: string, seq: number) {
		tagSuggestAbort?.abort();
		const controller = new AbortController();
		tagSuggestAbort = controller;

		try {
			const res = await fetch('/api/v1/knowledge/suggestions', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					kind: 'tag',
					prefix: prefix.slice(0, KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX),
					limit: KNOWLEDGE_SUGGEST_MAX_LIMIT
				}),
				signal: controller.signal
			});
			if (!res.ok || seq !== tagSuggestSeq || controller.signal.aborted) {
				if (seq === tagSuggestSeq) {
					tagSuggestions = [];
					activeTagSuggestion = -1;
				}
				return;
			}
			const data = (await res.json()) as { suggestions?: Array<{ tag?: string }> };
			if (seq !== tagSuggestSeq || controller.signal.aborted) return;

			const existing = new Set(parsedTags);
			const next = (data.suggestions ?? [])
				.map((item) => (typeof item?.tag === 'string' ? item.tag : ''))
				.filter((tag) => tag.length > 0 && !existing.has(tag));
			tagSuggestions = next;
			activeTagSuggestion = next.length > 0 ? 0 : -1;
		} catch {
			if (!controller.signal.aborted && seq === tagSuggestSeq) {
				tagSuggestions = [];
				activeTagSuggestion = -1;
			}
		} finally {
			if (tagSuggestAbort === controller) {
				tagSuggestAbort = null;
			}
		}
	}

	function handleTagsInput() {
		const fragment = currentTagFragment(tagsInput);
		if (fragment.length === 0) {
			closeTagSuggestions();
			return;
		}
		const seq = ++tagSuggestSeq;
		if (tagSuggestTimer !== null) clearTimeout(tagSuggestTimer);
		tagSuggestTimer = setTimeout(() => {
			tagSuggestTimer = null;
			void fetchTagSuggestions(fragment, seq);
		}, 150);
	}

	function applyTagSuggestion(tag: string) {
		const lastComma = tagsInput.lastIndexOf(',');
		const before = lastComma >= 0 ? tagsInput.slice(0, lastComma + 1).trimEnd() + ' ' : '';
		const combined = `${before}${tag}`;
		const unique = [
			...new Set(
				combined
					.split(/[,\n]+/)
					.map((p) => p.trim())
					.filter(Boolean)
			)
		];
		tagsInput = unique.join(', ');
		closeTagSuggestions();
	}

	function removeTag(tagToRemove: string) {
		const remaining = tagsInput
			.split(/[,\n]+/)
			.map((p) => p.trim())
			.filter((p) => p.length > 0 && normalizeKnowledgeTag(p) !== tagToRemove);
		tagsInput = remaining.join(', ');
	}

	function handleTagsKeydown(event: KeyboardEvent) {
		if (tagSuggestions.length === 0) return;

		if (event.key === 'ArrowDown') {
			event.preventDefault();
			activeTagSuggestion = (activeTagSuggestion + 1) % tagSuggestions.length;
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			activeTagSuggestion =
				(activeTagSuggestion - 1 + tagSuggestions.length) % tagSuggestions.length;
		} else if (event.key === 'Enter' && activeTagSuggestion >= 0) {
			event.preventDefault();
			applyTagSuggestion(tagSuggestions[activeTagSuggestion]);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			closeTagSuggestions();
		}
	}

	$effect(() => {
		return () => {
			closeTagSuggestions();
		};
	});

	function errorsForField(field: string): KnowledgeEditorFieldError[] {
		return fieldErrors.filter((err) => err.field === field || err.field.startsWith(`${field}.`));
	}

	function formatFieldError(err: KnowledgeEditorFieldError): string {
		if (err.message) return err.message;
		switch (err.code) {
			case 'ssn':
				return 'Remove Social Security numbers before saving.';
			case 'labeled_patient_id':
				return 'Remove patient IDs or medical record numbers before saving.';
			case 'labeled_dob':
				return 'Remove patient dates of birth before saving.';
			case 'local_record_link':
				return 'Remove links to patient, denial, or authorization records before saving.';
			case 'title_reserved':
				return 'This title is already reserved.';
			default:
				return 'Check this field and try again.';
		}
	}

	let titleErrors = $derived(errorsForField('title'));
	let tagErrors = $derived(errorsForField('tags'));
	let bodyErrors = $derived(errorsForField('body_markdown'));
	let effectiveReloadHref = $derived(
		reloadHref ?? (canonicalPath ? `${canonicalPath}/edit` : cancelHref)
	);
</script>

<div class="space-y-6">
	<div
		class="rounded-base border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
		data-testid="kb-phi-notice"
	>
		<p class="font-medium">Operational knowledge only</p>
		<p class="mt-0.5 text-xs text-amber-900">
			Do not enter patient names, dates of birth, SSNs, patient IDs, or links to patient, denial, or
			authorization records.
		</p>
	</div>

	{#if formCode === 'version_conflict'}
		<div
			class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"
			role="alert"
			data-testid="kb-version-conflict"
		>
			<p class="font-semibold">This page changed since you loaded it.</p>
			<p class="mt-1">
				{formError ?? 'Reload and review the current page before submitting your changes.'}
			</p>
			{#if currentUpdatedAt}
				<p class="mt-1 text-xs text-amber-900">
					Latest saved version: <span class="font-mono">{currentUpdatedAt}</span>
				</p>
			{/if}
			<div class="mt-3 flex flex-wrap gap-2">
				<a href={effectiveReloadHref} class="btn preset-filled-primary-500 btn-sm">
					Reload latest version
				</a>
				{#if canonicalPath}
					<a href={canonicalPath} class="btn preset-tonal btn-sm">View current page</a>
				{/if}
			</div>
		</div>
	{:else if formError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
			data-testid="kb-form-error"
		>
			<p class="font-medium">{formError}</p>
			{#if ambiguousCommit}
				<p class="mt-1 text-xs">
					Check the Knowledge Base before resubmitting so you do not overwrite or duplicate a saved
					change.
				</p>
			{/if}
		</div>
	{/if}

	<form method="POST" action="?/save" class="space-y-5 card border border-surface-200 bg-white p-5 shadow-sm">
		{#if mode === 'edit'}
			<input type="hidden" name="expected_updated_at" value={expectedUpdatedAt} />
		{/if}

		<!-- Title -->
		<div class="space-y-1">
			<label for="kb-title" class="block text-sm font-medium text-surface-800">
				Title <span class="text-error-600">*</span>
			</label>
			<input
				id="kb-title"
				name="title"
				type="text"
				required
				maxlength={KNOWLEDGE_TITLE_MAX_LENGTH}
				bind:value={title}
				placeholder="e.g. Aetna Appeals"
				aria-invalid={titleErrors.length > 0 ? 'true' : undefined}
				class="input w-full text-sm"
			/>
			{#each titleErrors as err, idx (`title-${idx}-${err.code}`)}
				<p class="text-xs text-error-600" role="alert">{formatFieldError(err)}</p>
			{/each}
		</div>

		<!-- Tags -->
		<div class="relative space-y-1.5">
			<label for="kb-tags" class="block text-sm font-medium text-surface-800">
				Tags
				<span class="font-normal text-surface-500">
					(comma-separated, up to {KNOWLEDGE_TAG_MAX_COUNT})
				</span>
			</label>
			<input
				id="kb-tags"
				name="tags"
				type="text"
				role="combobox"
				aria-autocomplete="list"
				autocomplete="off"
				bind:value={tagsInput}
				oninput={handleTagsInput}
				onkeydown={handleTagsKeydown}
				onblur={() => setTimeout(closeTagSuggestions, 120)}
				placeholder="e.g. appeals, payer-rules, aetna"
				aria-invalid={tagErrors.length > 0 ? 'true' : undefined}
				aria-expanded={tagSuggestions.length > 0 ? 'true' : 'false'}
				aria-controls={tagSuggestions.length > 0 ? 'kb-tag-suggestions' : undefined}
				class="input w-full text-sm"
			/>
			{#if tagSuggestions.length > 0}
				<ul
					id="kb-tag-suggestions"
					role="listbox"
					aria-label="Tag suggestions"
					class="absolute z-30 mt-1 max-h-48 w-full overflow-y-auto rounded-md border border-surface-200 bg-white py-1 text-sm shadow-lg"
				>
					{#each tagSuggestions as tag, idx (tag)}
						<li
							role="option"
							aria-selected={idx === activeTagSuggestion}
							class="cursor-pointer px-3 py-1.5 {idx === activeTagSuggestion
								? 'bg-primary-50 font-medium text-primary-900'
								: 'text-surface-800 hover:bg-surface-100'}"
							onmousedown={(event) => {
								event.preventDefault();
								applyTagSuggestion(tag);
							}}
						>
							{tag}
						</li>
					{/each}
				</ul>
			{/if}

			{#if parsedTags.length > 0}
				<div class="flex flex-wrap gap-1.5 pt-1" aria-label="Selected tags">
					{#each parsedTags as tag (tag)}
						<span
							class="inline-flex items-center gap-1 rounded-full bg-surface-100 px-2.5 py-0.5 text-xs font-medium text-surface-700"
						>
							<span>{tag}</span>
							<button
								type="button"
								onclick={() => removeTag(tag)}
								aria-label="Remove tag {tag}"
								class="text-surface-400 hover:text-error-600"
							>
								<X class="h-3 w-3" aria-hidden="true" />
							</button>
						</span>
					{/each}
				</div>
			{/if}

			{#each tagErrors as err, idx (`tags-${idx}-${err.code}`)}
				<p class="text-xs text-error-600" role="alert">{formatFieldError(err)}</p>
			{/each}
		</div>

		<!-- Body -->
		<div class="space-y-1">
			<label for="kb-body" class="block text-sm font-medium text-surface-800">
				Body (Markdown) <span class="text-error-600">*</span>
			</label>
			<p class="text-xs text-surface-500">
				Use headings (<code class="font-mono">## Section</code>) for searchable sections and
				<code class="font-mono">[[Page Title]]</code> to link other Knowledge Base pages.
			</p>
			<textarea
				id="kb-body"
				name="body_markdown"
				rows="16"
				required
				bind:value={bodyMarkdown}
				use:knowledgeLinkAutocomplete
				placeholder="Write workflow steps, payer rules, or reference details…"
				aria-invalid={bodyErrors.length > 0 ? 'true' : undefined}
				class="textarea w-full font-mono text-sm"
			></textarea>
			{#each bodyErrors as err, idx (`body-${idx}-${err.code}`)}
				<p class="text-xs text-error-600" role="alert">{formatFieldError(err)}</p>
			{/each}
		</div>

		<!-- Actions: native form submits work with or without JavaScript -->
		<div class="flex flex-wrap items-center justify-between gap-3 border-t border-surface-200 pt-4">
			<a href={cancelHref} class="btn preset-tonal">Cancel</a>
			<div class="flex flex-wrap items-center gap-2">
				<button
					type="submit"
					formaction="?/preview"
					class="btn preset-outlined-surface-500"
				>
					Preview
				</button>
				<button type="submit" formaction="?/save" class="btn preset-filled-primary-500">
					{mode === 'create' ? 'Create page' : 'Save changes'}
				</button>
			</div>
		</div>
	</form>

	{#if preview}
		<section
			class="space-y-4 card border border-primary-200 bg-white p-6 shadow-sm"
			aria-label="Rendered preview"
			data-testid="kb-preview"
		>
			<div class="flex flex-wrap items-center justify-between gap-2 border-b border-surface-200 pb-3">
				<div>
					<p class="text-xs font-semibold tracking-wide text-primary-700 uppercase">Preview</p>
					<h2 class="mt-0.5 text-xl font-bold text-surface-900">{preview.title}</h2>
				</div>
				{#if preview.tags.length > 0}
					<div class="flex flex-wrap gap-1.5">
						{#each preview.tags as tag (tag)}
							<span
								class="rounded-full bg-surface-100 px-2.5 py-0.5 text-xs font-medium text-surface-700"
							>
								{tag}
							</span>
						{/each}
					</div>
				{/if}
			</div>

			<div class="prose prose-sm max-w-none text-surface-800 sm:prose">
				{@html preview.html}
			</div>
		</section>
	{/if}
</div>
