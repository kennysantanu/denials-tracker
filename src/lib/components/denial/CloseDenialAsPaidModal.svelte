<script lang="ts">
	import type { Database } from '$lib/supabase';
	import { onMount, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { goto, invalidateAll } from '$app/navigation';
	import { toastSuccess } from '$lib/toast';
	import { formatDate } from '$lib/utils';
	import { knowledgeLinkAutocomplete } from '$lib/components/ui/knowledgeLinkAutocomplete';
	import Loader2 from '@lucide/svelte/icons/loader-2';
	import X from '@lucide/svelte/icons/x';

	type DenialSummary = Pick<
		Database['public']['Tables']['denials']['Row'],
		| 'id'
		| 'service_start_date'
		| 'service_end_date'
		| 'billed_amount'
		| 'paid_amount'
		| 'follow_up_date'
	>;

	interface Props {
		denial: DenialSummary;
		enableKnowledgeLinks?: boolean;
		onclose: () => void;
		onsuccess?: (denialId: number) => void | Promise<void>;
	}

	let { denial, enableKnowledgeLinks = true, onclose, onsuccess }: Props = $props();

	const MAX_PAID_AMOUNT = 999_999_999_999.99;

	function formatInitialAmount(value: number): string {
		const raw = String(value);
		return /^\d+(?:\.\d{1,2})?$/.test(raw) ? value.toFixed(2) : raw;
	}

	function getInitialPaidAmount(item: DenialSummary): string {
		if (item.paid_amount != null) {
			return item.paid_amount > 0 ? formatInitialAmount(item.paid_amount) : '';
		}
		if (item.billed_amount != null && item.billed_amount > 0) {
			return formatInitialAmount(item.billed_amount);
		}
		return '';
	}

	function validatePaidAmount(raw: string): string | null {
		const trimmed = raw.trim();
		if (!trimmed) {
			return 'Paid amount is required.';
		}
		if (/^-(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
			return 'Enter a paid amount greater than zero.';
		}
		if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
			return 'Enter a valid paid amount.';
		}
		const dotIndex = trimmed.indexOf('.');
		if (dotIndex !== -1 && trimmed.length - dotIndex - 1 > 2) {
			return 'Paid amount cannot have more than two decimal places.';
		}
		const value = Number(trimmed);
		if (!Number.isFinite(value) || value > MAX_PAID_AMOUNT) {
			return 'Enter a valid paid amount.';
		}
		if (value <= 0) {
			return 'Enter a paid amount greater than zero.';
		}
		return null;
	}

	let paidAmount = $state(untrack(() => getInitialPaidAmount(denial)));
	let note = $state('');
	let submitting = $state(false);
	let errorMessage = $state('');
	let amountInput = $state<HTMLInputElement | null>(null);
	let dialogEl = $state<HTMLDivElement | null>(null);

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

	let serviceDateSummary = $derived(
		denial.service_end_date
			? `${formatDate(denial.service_start_date)} – ${formatDate(denial.service_end_date)}`
			: formatDate(denial.service_start_date)
	);
	let billedDisplay = $derived(
		denial.billed_amount != null ? `$${denial.billed_amount.toFixed(2)}` : '—'
	);
	let formattedFollowUpDate = $derived(
		denial.follow_up_date ? formatDate(denial.follow_up_date) : ''
	);

	onMount(() => {
		amountInput?.focus();
	});

	const handleEnhance: SubmitFunction = ({ cancel }) => {
		if (submitting) {
			cancel();
			return;
		}

		const validationError = validatePaidAmount(paidAmount);
		if (validationError) {
			errorMessage = validationError;
			amountInput?.focus();
			cancel();
			return;
		}

		errorMessage = '';
		submitting = true;

		return async ({ result }) => {
			submitting = false;

			if (result.type === 'success') {
				toastSuccess('Denial closed as paid');
				if (onsuccess) {
					await onsuccess(denial.id);
				} else {
					onclose();
					await invalidateAll();
				}
			} else if (result.type === 'failure') {
				const payload = (result.data ?? {}) as { code?: string; error?: string };
				if (payload.code === 'already_closed') {
					errorMessage = payload.error || 'This denial is already closed';
					await invalidateAll();
				} else {
					errorMessage = payload.error || 'Could not close denial. Please try again.';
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
		aria-labelledby="close-denial-modal-title"
	>
		<!-- Header -->
		<div class="flex items-center justify-between border-b border-surface-200 px-5 py-4">
			<h3 id="close-denial-modal-title" class="text-lg font-semibold">Close as paid</h3>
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

		<!-- Form -->
		<form method="POST" action="?/closeDenialAsPaid" novalidate use:enhance={handleEnhance}>
			<input type="hidden" name="id" value={denial.id} />

			<!-- Body -->
			<div class="space-y-4 px-5 py-4">
				<p class="text-sm text-surface-500">
					{serviceDateSummary} · Billed {billedDisplay}
				</p>

				<div>
					<label for="close_paid_amount" class="mb-1 block text-sm font-medium text-surface-800">
						Amount paid <span class="text-error-500">*</span>
					</label>
					<div class="relative">
						<span
							class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-surface-400"
							>$</span
						>
						<input
							bind:this={amountInput}
							id="close_paid_amount"
							name="paid_amount"
							type="text"
							inputmode="decimal"
							required
							aria-invalid={errorMessage ? 'true' : undefined}
							placeholder="0.00"
							bind:value={paidAmount}
							class="input w-full pl-7"
						/>
					</div>
				</div>

				<div>
					<label for="close_paid_note" class="mb-1 block text-sm font-medium text-surface-800">
						Note
					</label>
					<textarea
						id="close_paid_note"
						name="note"
						rows="2"
						placeholder="EOB reference or reason"
						bind:value={note}
						use:knowledgeLinkAutocomplete={{ enabled: enableKnowledgeLinks }}
						class="textarea w-full"
					></textarea>
				</div>

				<p class="text-xs text-surface-600">
					{#if formattedFollowUpDate}
						This closes the denial, applies the paid label, and clears the follow-up date of {formattedFollowUpDate}.
					{:else}
						This closes the denial and applies the paid label.
					{/if}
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

			<!-- Footer -->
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
					disabled={submitting}
				>
					{#if submitting}
						<Loader2 class="h-4 w-4 animate-spin" aria-hidden="true" />
					{/if}
					Close denial
				</button>
			</div>
		</form>
	</div>
</div>
