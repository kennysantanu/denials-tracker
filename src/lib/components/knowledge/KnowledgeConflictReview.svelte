<script lang="ts">
	import { untrack } from 'svelte';
	import { KNOWLEDGE_TAG_MAX_COUNT } from '$lib/knowledge/contracts.mjs';
	import {
		planKnowledgeMerge,
		resolveMergedBody,
		type KnowledgeVersion,
		type MergeChoice
	} from '$lib/knowledge/merge';

	interface Props {
		/** Version the draft started from, or null when it is no longer known. */
		base: KnowledgeVersion | null;
		mine: KnowledgeVersion;
		latest: KnowledgeVersion;
		/** The draft was edited after `mine` was captured. */
		draftChanged?: boolean;
		/** Receives the combined version, or null to keep the draft as it now stands. */
		onaccept: (merged: KnowledgeVersion | null) => void;
		oncompareagain?: () => void;
	}

	let { base, mine, latest, draftChanged = false, onaccept, oncompareagain }: Props = $props();

	// One review covers one fixed pair of versions; a new pair mounts a new review.
	const plan = untrack(() => (base ? planKnowledgeMerge(base, mine, latest) : null));
	const chunks = plan?.body ?? null;
	const conflicts = (chunks ?? []).filter((chunk) => chunk.type === 'conflict');

	let titleChoice = $state<'mine' | 'latest' | null>(null);
	let selectedTags = $state<string[]>(plan && !plan.tooManyTags ? [...plan.tags] : []);
	let choices = $state<Record<number, MergeChoice['kind'] | undefined>>({});
	let manualText = $state<Record<number, string>>(
		Object.fromEntries(conflicts.map((chunk) => [chunk.id, chunk.mine.join('\n')]))
	);
	let reviewed = $state(false);

	let title = $derived.by(() => {
		if (!plan) return null;
		if (plan.title !== null) return plan.title;
		return titleChoice === 'mine' ? mine.title : titleChoice === 'latest' ? latest.title : null;
	});
	let body = $derived.by(() => {
		if (!chunks) return null;
		const resolved: Record<number, MergeChoice | undefined> = {};
		for (const { id } of conflicts) {
			const kind = choices[id];
			resolved[id] =
				kind === 'manual' ? { kind, text: manualText[id] ?? '' } : kind ? { kind } : undefined;
		}
		return resolveMergedBody(chunks, resolved);
	});
	let tagsReady = $derived(
		!plan?.tooManyTags ||
			(selectedTags.length > 0 && selectedTags.length <= KNOWLEDGE_TAG_MAX_COUNT)
	);
	let remaining = $derived(
		conflicts.filter((chunk) => !choices[chunk.id]).length +
			(title === null ? 1 : 0) +
			(tagsReady ? 0 : 1)
	);

	const options: { kind: MergeChoice['kind']; label: string }[] = [
		{ kind: 'mine', label: 'Use my text' },
		{ kind: 'latest', label: 'Use the latest text' },
		{ kind: 'both', label: 'Keep both, latest first' },
		{ kind: 'manual', label: 'Write it myself' }
	];

	function acceptMerge() {
		if (title === null || body === null || !tagsReady) return;
		onaccept({ title, body_markdown: body, tags: [...selectedTags] });
	}
</script>

{#snippet lines(label: string, text: string[])}
	<div class="min-w-0">
		<p class="text-xs font-semibold text-surface-600">{label}</p>
		<pre
			class="mt-1 max-h-60 overflow-auto rounded-base border border-surface-200 bg-surface-50 p-2 font-mono text-xs break-words whitespace-pre-wrap text-surface-900">{text.length >
			0
				? text.join('\n')
				: '(removed)'}</pre>
	</div>
{/snippet}

{#snippet fullVersion(id: string, label: string, version: KnowledgeVersion)}
	<div class="min-w-0 space-y-1">
		<h4 class="text-sm font-semibold text-surface-900">{label}</h4>
		<p class="text-xs break-words text-surface-700">Title: {version.title}</p>
		<p class="text-xs break-words text-surface-700">Tags: {version.tags.join(', ') || 'none'}</p>
		<label for={id} class="sr-only">{label} text</label>
		<textarea
			{id}
			readonly
			rows="12"
			class="textarea w-full bg-surface-50 font-mono text-xs"
			value={version.body_markdown}
		></textarea>
	</div>
{/snippet}

<section
	class="space-y-4 card border border-amber-300 bg-white p-4"
	aria-labelledby="kb-conflict-heading"
	data-testid="kb-conflict-review"
>
	<h3 id="kb-conflict-heading" class="text-base font-semibold text-surface-900">
		Combine your draft with the latest version
	</h3>

	{#if plan && chunks}
		<p class="text-sm text-surface-700">
			{#if remaining > 0}
				Changes that do not overlap are already combined. Choose what to keep for the rest.
			{:else if conflicts.length === 0 && plan.title !== null}
				Your changes and the latest changes do not overlap.
			{:else}
				Every choice is made.
			{/if}
		</p>

		{#if plan.title === null}
			<fieldset class="space-y-1">
				<legend class="text-sm font-semibold text-surface-900">Title</legend>
				<label class="flex items-start gap-2 text-sm">
					<input type="radio" class="mt-0.5 radio" value="mine" bind:group={titleChoice} />
					<span class="min-w-0 break-words">Mine: {mine.title}</span>
				</label>
				<label class="flex items-start gap-2 text-sm">
					<input type="radio" class="mt-0.5 radio" value="latest" bind:group={titleChoice} />
					<span class="min-w-0 break-words">Latest: {latest.title}</span>
				</label>
			</fieldset>
		{/if}

		{#if plan.tooManyTags}
			<fieldset class="space-y-1">
				<legend class="text-sm font-semibold text-surface-900">
					Tags: choose up to {KNOWLEDGE_TAG_MAX_COUNT} ({selectedTags.length} chosen)
				</legend>
				<div class="flex flex-wrap gap-x-4 gap-y-1">
					{#each plan.tags as tag (tag)}
						<label class="flex items-center gap-2 text-sm">
							<input type="checkbox" class="checkbox" value={tag} bind:group={selectedTags} />
							<span class="break-words">{tag}</span>
						</label>
					{/each}
				</div>
			</fieldset>
		{/if}

		{#each conflicts as chunk, index (chunk.id)}
			<fieldset class="space-y-3 rounded-base border border-surface-200 p-3">
				<legend class="px-1 text-sm font-semibold text-surface-900">
					Overlap {index + 1} of {conflicts.length}
				</legend>
				<div class="grid gap-3 md:grid-cols-2">
					{@render lines('My draft', chunk.mine)}
					{@render lines('Latest version', chunk.latest)}
				</div>
				<div class="flex flex-wrap gap-x-4 gap-y-1">
					{#each options as option (option.kind)}
						<label class="flex items-center gap-2 text-sm">
							<input
								type="radio"
								class="radio"
								name="kb-overlap-{chunk.id}"
								value={option.kind}
								bind:group={choices[chunk.id]}
							/>
							<span>{option.label}</span>
						</label>
					{/each}
				</div>
				{#if choices[chunk.id] === 'manual'}
					<label for="kb-overlap-text-{chunk.id}" class="block text-sm font-medium">
						Text for overlap {index + 1}
					</label>
					<textarea
						id="kb-overlap-text-{chunk.id}"
						rows="5"
						class="textarea w-full font-mono text-sm"
						bind:value={manualText[chunk.id]}
					></textarea>
				{/if}
			</fieldset>
		{/each}

		{#if draftChanged}
			<div class="flex flex-wrap items-center gap-3 rounded-base bg-amber-50 p-3 text-sm">
				<p>Your draft changed after this comparison.</p>
				<button type="button" class="btn preset-tonal btn-sm" onclick={() => oncompareagain?.()}>
					Compare again
				</button>
			</div>
		{/if}

		<div class="flex flex-wrap items-center gap-3">
			<button
				type="button"
				class="btn preset-filled-primary-500 btn-sm"
				disabled={remaining > 0 || draftChanged}
				onclick={acceptMerge}
			>
				Use combined version
			</button>
			<p class="text-sm text-surface-600" role="status">
				{remaining > 0
					? `${remaining} ${remaining === 1 ? 'choice' : 'choices'} left`
					: 'Nothing is saved until you save the page.'}
			</p>
		</div>
	{:else}
		<p class="text-sm text-surface-700">
			These versions cannot be combined automatically. Compare them, copy anything you need from the
			latest version into your draft below, then confirm.
		</p>
		<div class="grid gap-4 md:grid-cols-2">
			{@render fullVersion('kb-conflict-mine', 'My draft as submitted', mine)}
			{@render fullVersion('kb-conflict-latest', 'Latest version', latest)}
		</div>
		<label class="flex items-start gap-2 text-sm">
			<input type="checkbox" class="mt-0.5 checkbox" bind:checked={reviewed} />
			<span>
				I compared both versions. My draft below should replace the latest version when I save.
			</span>
		</label>
		<button
			type="button"
			class="btn preset-filled-primary-500 btn-sm"
			disabled={!reviewed}
			onclick={() => onaccept(null)}
		>
			Continue with my draft
		</button>
	{/if}
</section>
