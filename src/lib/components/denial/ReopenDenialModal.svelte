<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { goto, invalidateAll } from '$app/navigation';
	import { toastSuccess } from '$lib/toast';
	import { parseReopenReason, REOPEN_REASON_MAX_LENGTH } from '$lib/denial/reopenReason';
	import Loader2 from '@lucide/svelte/icons/loader-2';
	import X from '@lucide/svelte/icons/x';

	interface Props {
		denial: { id: number };
		onclose: () => void;
		onsuccess?: (denialId: number) => void | Promise<void>;
	}

	let { denial, onclose, onsuccess }: Props = $props();

	let reason = $state('');
	let submitting = $state(false);
	let errorMessage = $state('');
	let reasonInput = $state<HTMLTextAreaElement | null>(null);
	let dialogEl = $state<HTMLDivElement | null>(null);
	let parsedReason = $derived(parseReopenReason(reason));

	const FOCUSABLE_SELECTOR =
		'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	function requestClose() {
		if (submitting) return;
		onclose();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			requestClose();
			return;
		}

		if (e.key === 'Tab' && dialogEl) {
			const focusable = Array.from(
				dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
			).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);

			if (focusable.length === 0) {
				e.preventDefault();
				dialogEl.focus();
				return;
			}

			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			const active = document.activeElement as HTMLElement | null;

			if (!active || !dialogEl.contains(active)) {
				e.preventDefault();
				(e.shiftKey ? last : first).focus();
				return;
			}

			if (e.shiftKey && active === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && active === last) {
				e.preventDefault();
				first.focus();
			}
		}
	}

	onMount(() => {
		reasonInput?.focus();
	});

	const handleEnhance: SubmitFunction = ({ cancel }) => {
		if (submitting) {
			cancel();
			return;
		}

		const parsed = parseReopenReason(reason);
		if (!parsed.ok) {
			errorMessage = parsed.error;
			reasonInput?.focus();
			cancel();
			return;
		}

		errorMessage = '';
		submitting = true;

		return async ({ result }) => {
			submitting = false;

			if (result.type === 'success') {
				toastSuccess('Denial reopened');
				if (onsuccess) {
					await onsuccess(denial.id);
				} else {
					onclose();
					await invalidateAll();
				}
			} else if (result.type === 'failure') {
				const payload = (result.data ?? {}) as { code?: string; error?: string };
				if (payload.code === 'already_open') {
					errorMessage = payload.error || 'This denial is already open';
					await invalidateAll();
				} else {
					errorMessage = payload.error || 'Could not reopen denial. Please try again.';
				}
			} else if (result.type === 'redirect') {
				await goto(result.location);
			} else if (result.type === 'error') {
				errorMessage = 'Something went wrong. Please try again.';
			}
		};
	};
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
	class="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
	onclick={(e) => {
		if (e.target === e.currentTarget) requestClose();
	}}
>
	<div
		bind:this={dialogEl}
		tabindex="-1"
		class="mx-4 w-full max-w-md rounded-lg bg-white shadow-xl"
		role="dialog"
		aria-modal="true"
		aria-labelledby="reopen-denial-modal-title"
	>
		<div class="flex items-center justify-between border-b border-surface-200 px-5 py-4">
			<h3 id="reopen-denial-modal-title" class="text-lg font-semibold">Reopen denial</h3>
			<button
				type="button"
				class="text-surface-400 hover:text-surface-700 disabled:cursor-not-allowed disabled:opacity-50"
				disabled={submitting}
				onclick={requestClose}
				aria-label="Close"
			>
				<X class="h-5 w-5" />
			</button>
		</div>

		<form method="POST" action="?/reopenDenial" novalidate use:enhance={handleEnhance}>
			<input type="hidden" name="id" value={denial.id} />

			<div class="space-y-4 px-5 py-4">
				<div>
					<label for="reopen_reason" class="mb-1 block text-sm font-medium text-surface-800">
						Reason <span class="text-error-500">*</span>
					</label>
					<textarea
						bind:this={reasonInput}
						id="reopen_reason"
						name="reason"
						rows="3"
						required
						maxlength={REOPEN_REASON_MAX_LENGTH}
						aria-invalid={errorMessage ? 'true' : undefined}
						bind:value={reason}
						class="textarea w-full"
					></textarea>
				</div>

				<p class="text-xs text-surface-600">
					This reopens the denial. The Paid label and paid amount stay as they are.
				</p>

				{#if errorMessage}
					<p
						role="alert"
						class="rounded-md border border-error-200 bg-error-50 px-3 py-2 text-sm text-error-700"
					>
						{errorMessage}
					</p>
				{/if}
			</div>

			<div class="flex items-center justify-end gap-2 border-t border-surface-200 px-5 py-3">
				<button
					type="button"
					class="btn hover:bg-surface-100 disabled:cursor-not-allowed disabled:opacity-50"
					disabled={submitting}
					onclick={requestClose}
				>
					Cancel
				</button>
				<button
					type="submit"
					class="btn inline-flex items-center gap-2 preset-filled-primary-500"
					disabled={submitting || !parsedReason.ok}
				>
					{#if submitting}
						<Loader2 class="h-4 w-4 animate-spin" aria-hidden="true" />
					{/if}
					Reopen denial
				</button>
			</div>
		</form>
	</div>
</div>
