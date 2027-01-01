<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import type { ActionResult, SubmitFunction } from '@sveltejs/kit';
	import { applyAction, enhance } from '$app/forms';
	import { beforeNavigate } from '$app/navigation';
	import {
		KNOWLEDGE_SUGGEST_MAX_LIMIT,
		KNOWLEDGE_SUGGEST_TAG_PREFIX_MAX,
		KNOWLEDGE_TAG_MAX_COUNT,
		KNOWLEDGE_TITLE_MAX_LENGTH,
		normalizeKnowledgeTag,
		normalizeLineEndings
	} from '$lib/knowledge/contracts.mjs';
	import type { KnowledgeVersion } from '$lib/knowledge/merge';
	import {
		applyTextEdit,
		indentText,
		insertCode,
		insertLink,
		insertPageLink,
		toggleInline,
		toggleLineStyle,
		unindentText,
		type TextEdit
	} from '$lib/knowledge/textEditing';
	import { knowledgeLinkAutocomplete } from '$lib/components/ui/knowledgeLinkAutocomplete';
	import KnowledgeConflictReview from './KnowledgeConflictReview.svelte';
	import Bold from '@lucide/svelte/icons/bold';
	import Code from '@lucide/svelte/icons/code';
	import FileText from '@lucide/svelte/icons/file-text';
	import Heading from '@lucide/svelte/icons/heading';
	import Italic from '@lucide/svelte/icons/italic';
	import Link from '@lucide/svelte/icons/link';
	import List from '@lucide/svelte/icons/list';
	import ListOrdered from '@lucide/svelte/icons/list-ordered';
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

	export interface KnowledgeEditorSaved extends KnowledgeVersion {
		updated_at?: string;
	}

	export interface KnowledgeEditorLatest extends KnowledgeVersion {
		path: string;
		updated_at: string;
	}

	interface Props {
		mode: 'create' | 'edit';
		initialTitle?: string;
		initialBody?: string;
		initialTags?: string;
		expectedUpdatedAt?: string;
		/** Page as loaded from the server, kept apart from a submitted draft. */
		saved?: KnowledgeEditorSaved | null;
		cancelHref?: string;
		formError?: string | null;
		formCode?: string | null;
		fieldErrors?: KnowledgeEditorFieldError[];
		currentUpdatedAt?: string | null;
		canonicalPath?: string | null;
		ambiguousCommit?: boolean;
		preview?: KnowledgeEditorPreview | null;
		latest?: KnowledgeEditorLatest | null;
		reloadHref?: string;
	}

	/** Result of the last submission, from a native page load or an enhanced one. */
	interface Outcome {
		error: string | null;
		code: string | null;
		fields: KnowledgeEditorFieldError[];
		ambiguousCommit: boolean;
		signIn: boolean;
	}

	/** A stale save that still has to be reviewed. Only accepting a review clears it. */
	interface Conflict {
		currentUpdatedAt: string | null;
		canonicalPath: string | null;
		latest: KnowledgeEditorLatest | null;
	}

	interface Baseline {
		version: KnowledgeVersion;
		/** False when the draft came from a version this session never loaded. */
		isMergeBase: boolean;
	}

	let {
		mode,
		initialTitle = '',
		initialBody = '',
		initialTags = '',
		expectedUpdatedAt = '',
		saved = null,
		cancelHref = '/knowledge',
		formError = null,
		formCode = null,
		fieldErrors = [],
		currentUpdatedAt = null,
		canonicalPath = null,
		ambiguousCommit = false,
		preview = null,
		latest = null,
		reloadHref
	}: Props = $props();

	const NO_OUTCOME: Outcome = {
		error: null,
		code: null,
		fields: [],
		ambiguousCommit: false,
		signIn: false
	};

	// Everything below belongs to this edit session. Later props (action data, reloaded
	// page data) never overwrite the draft or the version it started from.
	let title = $state(untrack(() => initialTitle));
	let bodyMarkdown = $state(untrack(() => initialBody));
	let tagsInput = $state(untrack(() => initialTags));
	let versionToken = $state(untrack(() => expectedUpdatedAt));
	let baseline = $state.raw<Baseline>(
		untrack(() => ({
			version: normalizeVersion(
				saved ?? {
					title: initialTitle,
					body_markdown: initialBody,
					tags: splitTags(initialTags)
				}
			),
			isMergeBase: saved !== null && saved.updated_at === expectedUpdatedAt
		}))
	);
	let outcome = $state.raw<Outcome>(
		untrack(() => ({
			error: formError,
			code: formCode,
			fields: fieldErrors,
			ambiguousCommit,
			signIn: false
		}))
	);
	let conflict = $state.raw<Conflict | null>(
		untrack(() =>
			formCode === 'version_conflict' ? { currentUpdatedAt, canonicalPath, latest } : null
		)
	);
	let shownPreview = $state.raw(untrack(() => preview));

	let draft = $derived(
		normalizeVersion({ title, body_markdown: bodyMarkdown, tags: splitTags(tagsInput) })
	);
	let previewedKey = $state(untrack(() => (preview ? versionKey(draft) : null)));
	let conflictDraft = $state.raw<KnowledgeVersion>(untrack(() => draft));
	/** Counts comparisons, because an unchanged draft can meet a newer saved version. */
	let conflictKey = $state(0);

	let enhanced = $state(false);
	let submitting = $state<'save' | 'preview' | null>(null);
	let notice = $state('');
	let activePane = $state<'edit' | 'preview'>('edit');
	let noticeOpen = $state(untrack(() => hasPhiErrors(formCode)));
	/** Set only while following the redirect of a confirmed save. */
	let leavingAfterSave = false;

	let formEl = $state<HTMLFormElement>();
	let bodyEl = $state<HTMLTextAreaElement>();
	let tagsEl = $state<HTMLInputElement>();
	let saveButton = $state<HTMLButtonElement>();
	let conflictEl = $state<HTMLElement>();
	let errorEl = $state<HTMLElement>();

	let dirty = $derived(versionKey(draft) !== versionKey(baseline.version));
	let previewStale = $derived(shownPreview !== null && previewedKey !== versionKey(draft));

	function hasPhiErrors(code: string | null): boolean {
		return code === 'phi_lint_failed';
	}

	function splitTags(raw: string): string[] {
		return raw
			.split(/[,\n]+/)
			.map((part) => part.trim())
			.filter(Boolean)
			.map((part) => normalizeKnowledgeTag(part) ?? part);
	}

	function normalizeVersion(version: KnowledgeVersion): KnowledgeVersion {
		return {
			title: version.title,
			body_markdown: normalizeLineEndings(version.body_markdown),
			// Saved tags are unique and sorted, so order alone is not a change.
			tags: [...new Set(version.tags)].sort()
		};
	}

	function versionKey(version: KnowledgeVersion): string {
		return JSON.stringify([version.title, version.body_markdown, version.tags]);
	}

	onMount(() => {
		enhanced = true;
		focusMessage();
	});

	// Covers in-app navigation, reload, and closing the tab.
	beforeNavigate((navigation) => {
		if (!dirty || leavingAfterSave) return;
		if (
			navigation.type === 'leave' ||
			!window.confirm('You have unsaved changes. Leave this page and discard them?')
		) {
			navigation.cancel();
		}
	});

	// ── Submission ──────────────────────────────────────────────────────────

	const text = (value: unknown) => (typeof value === 'string' ? value : null);

	function readOutcome(data: Record<string, unknown> | undefined): Outcome {
		return {
			error: text(data?.error) ?? 'The page could not be submitted. Your draft is unchanged.',
			code: text(data?.code),
			fields: Array.isArray(data?.fields) ? (data.fields as KnowledgeEditorFieldError[]) : [],
			ambiguousCommit: data?.ambiguousCommit === true,
			signIn: false
		};
	}

	function readConflict(data: Record<string, unknown> | undefined): Conflict {
		return {
			currentUpdatedAt: text(data?.current_updated_at),
			canonicalPath: text(data?.canonical_path),
			latest: (data?.latest as KnowledgeEditorLatest | null | undefined) ?? null
		};
	}

	/** Starts a new review, dropping every choice made in the previous one. */
	function compareDraft() {
		conflictDraft = draft;
		conflictKey += 1;
	}

	function focusMessage() {
		(outcome.code === 'version_conflict' ? conflictEl : errorEl)?.focus();
	}

	async function showFailure(next: Outcome) {
		outcome = next;
		if (hasPhiErrors(next.code)) noticeOpen = true;
		activePane = 'edit';
		await tick();
		focusMessage();
	}

	function describeRequestError(
		kind: 'save' | 'preview',
		result: Extract<ActionResult, { type: 'error' }>
	): Outcome {
		if (result.status === 403) {
			return {
				...NO_OUTCOME,
				error: 'You no longer have permission to edit this page. Your draft is still here.'
			};
		}
		if (kind === 'preview') {
			return {
				...NO_OUTCOME,
				error: 'The preview could not be loaded. Your draft is unchanged. Try again.'
			};
		}
		return {
			...NO_OUTCOME,
			error: 'The save could not be confirmed. Your draft is still here.',
			ambiguousCommit: true
		};
	}

	const submit: SubmitFunction = ({ action, cancel }) => {
		if (submitting) {
			cancel();
			return;
		}
		const kind = action.search === '?/preview' ? 'preview' : 'save';
		const submittedKey = versionKey(draft);
		const opener = document.activeElement;
		submitting = kind;
		notice = '';

		return async ({ result }) => {
			try {
				if (result.type === 'redirect') {
					if (kind === 'save' && result.location.startsWith('/knowledge/')) {
						leavingAfterSave = true;
						try {
							await applyAction(result);
						} finally {
							leavingAfterSave = false;
						}
					} else {
						await showFailure({
							...NO_OUTCOME,
							error: 'Your session has ended. Your draft is still here.',
							signIn: true
						});
					}
				} else if (result.type === 'success') {
					shownPreview = (result.data?.preview as KnowledgeEditorPreview | undefined) ?? null;
					previewedKey = submittedKey;
					outcome = NO_OUTCOME;
					activePane = 'preview';
					await applyAction(result);
					if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
					notice = 'Preview updated.';
				} else if (result.type === 'failure') {
					await applyAction(result);
					const next = readOutcome(result.data);
					if (next.code === 'version_conflict') {
						conflict = readConflict(result.data);
						compareDraft();
					}
					await showFailure(next);
				} else {
					await showFailure(describeRequestError(kind, result));
				}
			} finally {
				submitting = null;
			}
		};
	};

	function saveWithKeyboard(event: KeyboardEvent) {
		if (event.key.toLowerCase() !== 's' || event.altKey || event.shiftKey) return;
		if (!event.ctrlKey && !event.metaKey) return;
		event.preventDefault();
		if (!submitting && !event.repeat) formEl?.requestSubmit(saveButton);
	}

	async function acceptReview(merged: KnowledgeVersion | null) {
		const current = conflict?.latest;
		if (!current) return;
		if (merged) {
			title = merged.title;
			bodyMarkdown = merged.body_markdown;
			tagsInput = merged.tags.join(', ');
		}
		baseline = { version: normalizeVersion(current), isMergeBase: true };
		versionToken = current.updated_at;
		conflict = null;
		outcome = NO_OUTCOME;
		notice = 'Your draft now builds on the latest version. Save to publish it.';
		await tick();
		bodyEl?.focus();
	}

	// ── Formatting and indentation ──────────────────────────────────────────

	type EditCommand = (value: string, start: number, end: number) => TextEdit;

	const toolbar: { label: string; icon: typeof Bold; command: EditCommand }[] = [
		{ label: 'Heading', icon: Heading, command: (v, s, e) => toggleLineStyle(v, s, e, 'heading') },
		{ label: 'Bold', icon: Bold, command: (v, s, e) => toggleInline(v, s, e, '**', 'bold text') },
		{
			label: 'Italic',
			icon: Italic,
			command: (v, s, e) => toggleInline(v, s, e, '*', 'italic text')
		},
		{
			label: 'Bulleted list',
			icon: List,
			command: (v, s, e) => toggleLineStyle(v, s, e, 'bullet')
		},
		{
			label: 'Numbered list',
			icon: ListOrdered,
			command: (v, s, e) => toggleLineStyle(v, s, e, 'numbered')
		},
		{ label: 'Link', icon: Link, command: insertLink },
		{ label: 'Link to a Knowledge Base page', icon: FileText, command: insertPageLink },
		{ label: 'Code', icon: Code, command: insertCode }
	];

	function runCommand(command: EditCommand) {
		if (!bodyEl) return;
		applyTextEdit(bodyEl, command(bodyEl.value, bodyEl.selectionStart, bodyEl.selectionEnd));
	}

	/** Escape lets the next Tab leave the field instead of indenting. */
	let tabLeavesField = false;
	const clearTabExit = () => (tabLeavesField = false);

	function handleBodyKeydown(event: KeyboardEvent) {
		if (event.isComposing) return;
		if (event.key === 'Escape') {
			tabLeavesField = true;
			return;
		}
		if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
		if (tabLeavesField) {
			tabLeavesField = false;
			return;
		}
		event.preventDefault();
		runCommand(event.shiftKey ? unindentText : indentText);
	}

	const autocompleteOptions = {
		onUnhandledKeydown: handleBodyKeydown,
		onDismiss: clearTabExit
	};

	function switchPane(event: KeyboardEvent) {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		event.preventDefault();
		activePane = activePane === 'edit' ? 'preview' : 'edit';
		document.getElementById(`kb-tab-${activePane}`)?.focus();
	}

	// ── Tags ────────────────────────────────────────────────────────────────

	let tagParts = $derived([...new Set(splitTags(tagsInput))]);
	let parsedTags = $derived(tagParts.filter((tag) => normalizeKnowledgeTag(tag) !== null));
	let invalidTags = $derived(tagParts.filter((tag) => normalizeKnowledgeTag(tag) === null));

	let tagSuggestions = $state<string[]>([]);
	let activeTagSuggestion = $state(-1);
	let tagSuggestTimer: ReturnType<typeof setTimeout> | null = null;
	let tagSuggestAbort: AbortController | null = null;
	let tagSuggestSeq = 0;

	function closeTagSuggestions() {
		tagSuggestSeq++;
		if (tagSuggestTimer !== null) clearTimeout(tagSuggestTimer);
		tagSuggestTimer = null;
		tagSuggestAbort?.abort();
		tagSuggestAbort = null;
		tagSuggestions = [];
		activeTagSuggestion = -1;
	}

	async function fetchTagSuggestions(prefix: string, seq: number) {
		const controller = new AbortController();
		tagSuggestAbort = controller;
		let next: string[] = [];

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
			if (res.ok) {
				const data = (await res.json()) as { suggestions?: Array<{ tag?: string }> };
				next = (data.suggestions ?? [])
					.map((item) => (typeof item?.tag === 'string' ? item.tag : ''))
					.filter((tag) => tag.length > 0 && !parsedTags.includes(tag));
			}
		} catch {
			// Suggestions are optional; typing a tag always works.
		}
		if (seq !== tagSuggestSeq) return;
		tagSuggestAbort = null;
		tagSuggestions = next;
		activeTagSuggestion = next.length > 0 ? 0 : -1;
	}

	function handleTagsInput() {
		closeTagSuggestions();
		const fragment = tagsInput.slice(tagsInput.lastIndexOf(',') + 1).trim();
		if (!fragment) return;
		const seq = tagSuggestSeq;
		tagSuggestTimer = setTimeout(() => {
			tagSuggestTimer = null;
			void fetchTagSuggestions(fragment, seq);
		}, 150);
	}

	function applyTagSuggestion(tag: string) {
		const committed = tagsInput.slice(0, tagsInput.lastIndexOf(',') + 1);
		tagsInput = [...new Set([...splitTags(committed), tag])].join(', ');
		closeTagSuggestions();
	}

	function removeTag(tag: string) {
		tagsInput = tagParts.filter((part) => part !== tag).join(', ');
		tagsEl?.focus();
	}

	/** Moves a tag to the end of the field so it can be retyped. */
	async function editTag(tag: string) {
		tagsInput = [...tagParts.filter((part) => part !== tag), tag].join(', ');
		await tick();
		tagsEl?.focus();
		tagsEl?.setSelectionRange(tagsInput.length - tag.length, tagsInput.length);
	}

	function handleTagsKeydown(event: KeyboardEvent) {
		if (event.isComposing) return;
		const open = tagSuggestions.length > 0;

		if (event.key === 'Enter') {
			// Enter commits a tag; it never submits the form from this field.
			event.preventDefault();
			if (open) applyTagSuggestion(tagSuggestions[Math.max(activeTagSuggestion, 0)]);
			else {
				tagsInput = tagParts.length > 0 ? `${tagParts.join(', ')}, ` : '';
				closeTagSuggestions();
			}
		} else if (event.key === 'Escape') {
			if (open) event.preventDefault();
			closeTagSuggestions();
		} else if (open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
			event.preventDefault();
			const step = event.key === 'ArrowDown' ? 1 : -1;
			activeTagSuggestion =
				(activeTagSuggestion + step + tagSuggestions.length) % tagSuggestions.length;
		}
	}

	$effect(() => closeTagSuggestions);

	// ── Errors ──────────────────────────────────────────────────────────────

	function errorsFor(field: string, fallback?: string): KnowledgeEditorFieldError[] {
		return outcome.fields.filter(
			(err) => err.field === field || err.field.startsWith(`${field}.`) || err.field === fallback
		);
	}

	function formatFieldError(err: KnowledgeEditorFieldError): string {
		const index = /^tags\.(\d+)$/.exec(err.field)?.[1];
		const subject = index === undefined ? '' : `Tag ${Number(index) + 1}: `;
		if (err.message) return subject + err.message;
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
				return `${subject}Check this field and try again.`;
		}
	}

	let titleErrors = $derived(errorsFor('title'));
	let tagErrors = $derived(errorsFor('tags'));
	let bodyErrors = $derived(errorsFor('body_markdown', 'body'));
	let invalidFields = $derived(
		[
			{ id: 'kb-title', label: 'Title', errors: titleErrors },
			{ id: 'kb-tags', label: 'Tags', errors: tagErrors },
			{ id: 'kb-body', label: 'Body', errors: bodyErrors }
		].filter((field) => field.errors.length > 0)
	);
	let effectiveReloadHref = $derived(
		reloadHref ?? (conflict?.canonicalPath ? `${conflict.canonicalPath}/edit` : cancelHref)
	);

	function focusField(event: MouseEvent, id: string) {
		event.preventDefault();
		document.getElementById(id)?.focus();
	}
</script>

<svelte:window onkeydown={saveWithKeyboard} />

{#snippet errorList(id: string, errors: KnowledgeEditorFieldError[])}
	{#if errors.length > 0}
		<div {id} class="text-xs text-error-600">
			{#each errors as err, index (index)}
				<p>{formatFieldError(err)}</p>
			{/each}
		</div>
	{/if}
{/snippet}

<div class="space-y-5">
	<details
		class="rounded-base border border-amber-300 bg-amber-50 text-sm text-amber-950"
		data-testid="kb-phi-notice"
		bind:open={noticeOpen}
	>
		<summary class="cursor-pointer px-4 py-2 font-medium">Operational knowledge only</summary>
		<p class="px-4 pb-3 text-xs text-amber-900">
			Do not enter patient names, dates of birth, SSNs, patient IDs, or links to patient, denial, or
			authorization records.
		</p>
	</details>

	{#if conflict}
		<div
			bind:this={conflictEl}
			tabindex="-1"
			class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"
			role="alert"
			data-testid="kb-version-conflict"
		>
			<p class="font-semibold">This page changed since you loaded it.</p>
			<p class="mt-1">Nothing was saved, and your draft is still here.</p>
			{#if conflict.currentUpdatedAt && !conflict.latest}
				<p class="mt-1 text-xs text-amber-900">
					Latest saved version: <span class="font-mono">{conflict.currentUpdatedAt}</span>
				</p>
			{/if}
			<div class="mt-3 flex flex-wrap gap-2">
				{#if !conflict.latest}
					<a href={effectiveReloadHref} data-sveltekit-reload class="btn preset-tonal btn-sm">
						Reload latest version
					</a>
				{:else if !enhanced}
					<a
						href="{conflict.latest.path}/edit"
						target="_blank"
						class="btn preset-filled-primary-500 btn-sm"
					>
						Edit the latest version in a new tab
					</a>
				{/if}
				{#if conflict.canonicalPath}
					<a href={conflict.canonicalPath} target="_blank" class="btn preset-tonal btn-sm">
						View current page
					</a>
				{/if}
			</div>
		</div>

		{#if conflict.latest && enhanced}
			{#key conflictKey}
				<KnowledgeConflictReview
					base={baseline.isMergeBase ? baseline.version : null}
					mine={conflictDraft}
					latest={conflict.latest}
					draftChanged={versionKey(conflictDraft) !== versionKey(draft)}
					onaccept={acceptReview}
					oncompareagain={compareDraft}
				/>
			{/key}
		{:else if conflict.latest}
			<!-- Without scripting: copy anything needed into the fresh editor by hand. -->
			<section class="space-y-2 card border border-surface-200 bg-white p-4 text-sm">
				<h2 class="font-semibold text-surface-900">Latest saved version</h2>
				<p class="break-words">Title: {conflict.latest.title}</p>
				<p class="break-words">Tags: {conflict.latest.tags.join(', ') || 'none'}</p>
				<label for="kb-latest-body" class="block">Latest saved text</label>
				<textarea
					id="kb-latest-body"
					readonly
					rows="10"
					class="textarea w-full bg-surface-50 font-mono text-sm"
					value={conflict.latest.body_markdown}
				></textarea>
				<p>Your submitted draft is in the form below.</p>
			</section>
		{/if}
	{/if}

	{#if outcome.error && outcome.code !== 'version_conflict'}
		<div
			bind:this={errorEl}
			tabindex="-1"
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
			data-testid="kb-form-error"
		>
			<p class="font-medium">{outcome.error}</p>
			{#if outcome.ambiguousCommit}
				<p class="mt-1 text-xs">
					Check the Knowledge Base before resubmitting so you do not overwrite or duplicate a saved
					change.
				</p>
			{/if}
			{#if outcome.signIn}
				<p class="mt-1 text-xs">
					<a href="/signin" target="_blank" class="font-semibold underline">
						Sign in from a new tab
					</a>, then try again here.
				</p>
			{/if}
			{#if invalidFields.length > 0}
				<ul class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
					{#each invalidFields as field (field.id)}
						<li>
							<a
								href="#{field.id}"
								class="font-semibold underline"
								onclick={(event) => focusField(event, field.id)}
							>
								Go to {field.label.toLowerCase()}
							</a>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}

	<form
		method="POST"
		action="?/save"
		bind:this={formEl}
		use:enhance={submit}
		aria-busy={submitting !== null}
		class="space-y-5 card border border-surface-200 bg-white p-4 sm:p-5"
	>
		{#if mode === 'edit'}
			<input type="hidden" name="expected_updated_at" value={versionToken} />
		{/if}

		<div class="space-y-1">
			<label for="kb-title" class="block text-sm font-medium text-surface-800">
				Title <span class="text-error-600" aria-hidden="true">*</span>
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
				aria-describedby={titleErrors.length > 0 ? 'kb-title-error' : undefined}
				class="input w-full text-sm"
			/>
			{@render errorList('kb-title-error', titleErrors)}
		</div>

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
				bind:this={tagsEl}
				bind:value={tagsInput}
				oninput={handleTagsInput}
				onkeydown={handleTagsKeydown}
				onblur={closeTagSuggestions}
				placeholder="e.g. appeals, payer-rules, aetna"
				aria-invalid={tagErrors.length > 0 ? 'true' : undefined}
				aria-describedby={tagErrors.length > 0 ? 'kb-tags-error' : undefined}
				aria-expanded={tagSuggestions.length > 0}
				aria-controls="kb-tag-suggestions"
				aria-activedescendant={activeTagSuggestion >= 0
					? `kb-tag-option-${activeTagSuggestion}`
					: undefined}
				class="input w-full text-sm"
			/>
			{#if tagSuggestions.length > 0}
				<ul
					id="kb-tag-suggestions"
					role="listbox"
					aria-label="Tag suggestions"
					class="absolute z-30 mt-1 max-h-48 w-full overflow-y-auto rounded-md border border-surface-200 bg-white py-1 text-sm shadow-lg"
				>
					{#each tagSuggestions as tag, index (tag)}
						<li
							id="kb-tag-option-{index}"
							role="option"
							aria-selected={index === activeTagSuggestion}
							class="cursor-pointer px-3 py-1.5 {index === activeTagSuggestion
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
				<ul class="flex flex-wrap gap-1.5 pt-1" aria-label="Selected tags">
					{#each parsedTags as tag (tag)}
						<li
							class="inline-flex max-w-full items-center gap-1 rounded-full bg-surface-100 px-2.5 py-0.5 text-xs font-medium text-surface-700"
						>
							<button
								type="button"
								onclick={() => editTag(tag)}
								aria-label="Edit tag {tag}"
								class="min-w-0 break-words hover:underline"
							>
								{tag}
							</button>
							<button
								type="button"
								onclick={() => removeTag(tag)}
								aria-label="Remove tag {tag}"
								class="-mr-1 rounded-full p-1 text-surface-500 hover:text-error-600"
							>
								<X class="h-3 w-3" aria-hidden="true" />
							</button>
						</li>
					{/each}
				</ul>
			{/if}
			{#if invalidTags.length > 0}
				<p class="text-xs text-amber-800">
					Not usable as {invalidTags.length === 1 ? 'a tag' : 'tags'}: {invalidTags.join(', ')}
				</p>
			{/if}
			{@render errorList('kb-tags-error', tagErrors)}
		</div>

		{#if enhanced}
			<div
				role="tablist"
				aria-label="Editor view"
				class="flex gap-1 border-b border-surface-200 lg:hidden"
			>
				{#each [{ id: 'edit', label: 'Edit' }, { id: 'preview', label: 'Preview' }] as const as pane (pane.id)}
					<button
						type="button"
						role="tab"
						id="kb-tab-{pane.id}"
						aria-selected={activePane === pane.id}
						aria-controls="kb-pane-{pane.id}"
						tabindex={activePane === pane.id ? 0 : -1}
						onclick={() => (activePane = pane.id)}
						onkeydown={switchPane}
						class="border-b-2 px-4 py-2 text-sm font-medium {activePane === pane.id
							? 'border-primary-500 text-primary-700'
							: 'border-transparent text-surface-600'}"
					>
						{pane.label}
					</button>
				{/each}
			</div>
		{/if}

		<div class="grid gap-5 lg:grid-cols-2">
			<div
				id="kb-pane-edit"
				role={enhanced ? 'tabpanel' : undefined}
				aria-labelledby={enhanced ? 'kb-tab-edit' : undefined}
				class={['min-w-0 space-y-1', enhanced && activePane !== 'edit' && 'max-lg:hidden']}
			>
				<label for="kb-body" class="block text-sm font-medium text-surface-800">
					Body (Markdown) <span class="text-error-600" aria-hidden="true">*</span>
				</label>
				<p class="text-xs text-surface-600">
					Use headings (<code class="font-mono">## Section</code>) for searchable sections and
					<code class="font-mono">[[Page Title]]</code> to link other Knowledge Base pages.
				</p>
				{#if enhanced}
					<div role="group" aria-label="Formatting" class="flex flex-wrap gap-1 py-1">
						{#each toolbar as item (item.label)}
							{@const Icon = item.icon}
							<button
								type="button"
								aria-label={item.label}
								title={item.label}
								aria-controls="kb-body"
								class="rounded-base border border-surface-200 p-2 text-surface-700 hover:bg-surface-100"
								onclick={() => runCommand(item.command)}
							>
								<Icon class="h-4 w-4" aria-hidden="true" />
							</button>
						{/each}
					</div>
				{/if}
				<textarea
					id="kb-body"
					name="body_markdown"
					rows="20"
					required
					bind:this={bodyEl}
					bind:value={bodyMarkdown}
					use:knowledgeLinkAutocomplete={autocompleteOptions}
					oninput={clearTabExit}
					onblur={clearTabExit}
					placeholder="Write workflow steps, payer rules, or reference details…"
					aria-invalid={bodyErrors.length > 0 ? 'true' : undefined}
					aria-describedby={[bodyErrors.length > 0 && 'kb-body-error', enhanced && 'kb-body-keys']
						.filter(Boolean)
						.join(' ') || undefined}
					class="textarea w-full font-mono text-sm"
				></textarea>
				{@render errorList('kb-body-error', bodyErrors)}
				{#if enhanced}
					<p id="kb-body-keys" class="text-xs text-surface-500">
						Tab indents. Press Escape, then Tab, to leave the field. Ctrl+S or ⌘S saves.
					</p>
				{/if}
			</div>

			<section
				id="kb-pane-preview"
				role={enhanced ? 'tabpanel' : undefined}
				aria-label="Rendered preview"
				class={['min-w-0 space-y-3', enhanced && activePane !== 'preview' && 'max-lg:hidden']}
			>
				{#if previewStale}
					<p
						class="rounded-base bg-amber-50 px-3 py-2 text-sm text-amber-950"
						data-testid="kb-preview-stale"
					>
						The draft changed after this preview. Refresh it to see the latest text.
					</p>
				{/if}
				{#if shownPreview}
					<div
						class="space-y-4 rounded-base border border-surface-200 p-4"
						data-testid="kb-preview"
					>
						<div class="border-b border-surface-200 pb-3">
							<h2 class="text-xl font-bold break-words text-surface-900">{shownPreview.title}</h2>
							{#if shownPreview.tags.length > 0}
								<p class="mt-1 text-xs break-words text-surface-600">
									Tags: {shownPreview.tags.join(', ')}
								</p>
							{/if}
						</div>
						<div
							class="prose prose-sm max-w-none break-words text-surface-800 [&_pre]:overflow-x-auto [&_table]:block [&_table]:overflow-x-auto"
						>
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by the server renderer -->
							{@html shownPreview.html}
						</div>
					</div>
				{:else if enhanced}
					<p
						class="rounded-base border border-dashed border-surface-300 px-4 py-10 text-center text-sm text-surface-600"
					>
						Nothing rendered yet. Use the button below to see how the page will look.
					</p>
				{/if}
			</section>
		</div>

		<!-- Both submits also work as plain form posts. -->
		<div class="flex flex-wrap items-center justify-between gap-3 border-t border-surface-200 pt-4">
			<a href={cancelHref} class="btn preset-tonal">Cancel</a>
			<div class="flex flex-wrap items-center justify-end gap-2">
				<p class="text-sm text-surface-600" role="status" data-testid="kb-editor-status">
					{#if submitting}
						{submitting === 'save' ? 'Saving…' : 'Loading preview…'}
					{:else}
						{notice}
						{#if enhanced && dirty}
							<span class="font-medium text-amber-800">Unsaved changes</span>
						{/if}
					{/if}
				</p>
				<button
					type="submit"
					formaction="?/preview"
					aria-disabled={submitting !== null}
					class="btn preset-outlined-surface-500"
				>
					{shownPreview && enhanced ? 'Refresh preview' : 'Preview'}
				</button>
				<button
					type="submit"
					formaction="?/save"
					bind:this={saveButton}
					aria-disabled={submitting !== null}
					class="btn preset-filled-primary-500"
				>
					{mode === 'create' ? 'Create page' : 'Save changes'}
				</button>
			</div>
		</div>
	</form>
</div>
