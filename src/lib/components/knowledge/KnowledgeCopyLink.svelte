<script lang="ts">
	import { onMount } from 'svelte';
	import Check from '@lucide/svelte/icons/check';
	import LinkIcon from '@lucide/svelte/icons/link';

	interface Props {
		/** Canonical path, with a section anchor when copying a section. */
		path: string;
		/** Accessible name, and the visible text unless `iconOnly` is set. */
		label?: string;
		iconOnly?: boolean;
		class?: string;
	}

	let {
		path,
		label = 'Copy link',
		iconOnly = false,
		class: className = 'btn preset-tonal btn-sm'
	}: Props = $props();

	let enhanced = $state(false);
	let copied = $state(false);
	let manualUrl = $state<string | null>(null);
	let resetTimer: ReturnType<typeof setTimeout> | undefined;

	onMount(() => {
		enhanced = true;
		return () => clearTimeout(resetTimer);
	});

	async function copy() {
		const url = new URL(path, window.location.origin).href;
		clearTimeout(resetTimer);
		copied = false;

		// The Clipboard API is unavailable on plain HTTP, which is how the app is served
		// on the local network. Everything else falls back to copying by hand.
		if (window.isSecureContext && navigator.clipboard?.writeText) {
			try {
				await navigator.clipboard.writeText(url);
				copied = true;
				resetTimer = setTimeout(() => (copied = false), 2500);
				return;
			} catch {
				// Permission denied or the page lost focus.
			}
		}
		manualUrl = url;
	}

	function openDialog(dialog: HTMLDialogElement) {
		dialog.showModal();
		dialog.querySelector('input')?.select();
	}
</script>

{#snippet content()}
	{#if copied}
		<Check class="h-4 w-4" aria-hidden="true" />
	{:else}
		<LinkIcon class="h-4 w-4" aria-hidden="true" />
	{/if}
	{#if !iconOnly}<span>{copied ? 'Link copied' : label}</span>{/if}
{/snippet}

{#if enhanced}
	<button
		type="button"
		class={className}
		aria-label={iconOnly ? label : undefined}
		title={iconOnly ? label : undefined}
		onclick={copy}
	>
		{@render content()}
	</button>
	<span class="sr-only" role="status">{copied ? 'Link copied.' : ''}</span>
{:else}
	<!-- Works as an ordinary link until the page is interactive. -->
	<a href={path} class={className} aria-label={iconOnly ? label : undefined}>
		{@render content()}
	</a>
{/if}

{#if manualUrl}
	<dialog
		{@attach openDialog}
		onclose={() => (manualUrl = null)}
		aria-labelledby="kb-copy-heading"
		class="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-container border border-surface-200 bg-white p-5 text-left text-surface-900 shadow-lg backdrop:bg-black/40"
	>
		<form method="dialog" class="space-y-3">
			<h2 id="kb-copy-heading" class="text-base font-semibold">Copy this link</h2>
			<p id="kb-copy-help" class="text-sm text-surface-700">
				Your browser did not allow automatic copying. The address is selected: press Ctrl+C or ⌘C,
				or touch and hold it and choose Copy.
			</p>
			<input
				type="text"
				readonly
				value={manualUrl}
				aria-label="Link address"
				aria-describedby="kb-copy-help"
				onfocus={(event) => event.currentTarget.select()}
				class="input w-full font-mono text-xs"
			/>
			<div class="flex justify-end">
				<button type="submit" class="btn preset-tonal btn-sm">Close</button>
			</div>
		</form>
	</dialog>
{/if}
