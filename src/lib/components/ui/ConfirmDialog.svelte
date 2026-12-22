<script lang="ts">
	const titleId = $props.id();

	let {
		open = false,
		title,
		message,
		confirmLabel = 'Delete',
		cancelLabel = 'Cancel',
		manageFocus = false,
		onconfirm,
		oncancel
	}: {
		open?: boolean;
		title: string;
		message: string;
		confirmLabel?: string;
		cancelLabel?: string;
		manageFocus?: boolean;
		onconfirm: () => void;
		oncancel: () => void;
	} = $props();

	function focusDialog(dialog: HTMLElement, enabled: boolean) {
		if (!enabled) return;
		const returnFocus = document.activeElement;
		const [cancelButton, confirmButton] = dialog.querySelectorAll('button');
		cancelButton.focus();

		function handleKeydown(event: KeyboardEvent) {
			if (event.key === 'Escape') {
				event.preventDefault();
				oncancel();
			} else if (event.key === 'Tab') {
				const boundary = event.shiftKey ? cancelButton : confirmButton;
				if (document.activeElement === boundary) {
					event.preventDefault();
					(event.shiftKey ? confirmButton : cancelButton).focus();
				}
			}
		}
		dialog.addEventListener('keydown', handleKeydown);

		return {
			destroy() {
				dialog.removeEventListener('keydown', handleKeydown);
				if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
			}
		};
	}
</script>

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-surface-950/40 p-4"
		role="presentation"
	>
		<div
			class="w-full max-w-md card border border-surface-200 bg-white p-6 shadow-xl"
			role="dialog"
			aria-modal="true"
			use:focusDialog={manageFocus}
			aria-labelledby={titleId}
		>
			<h2 id={titleId} class="text-lg font-semibold text-surface-900">
				{title}
			</h2>
			<p class="mt-2 text-sm text-surface-600">{message}</p>
			<div class="mt-6 flex justify-end gap-2">
				<button type="button" class="btn preset-tonal" onclick={oncancel}>
					{cancelLabel}
				</button>
				<button type="button" class="btn preset-filled-error-500" onclick={onconfirm}>
					{confirmLabel}
				</button>
			</div>
		</div>
	</div>
{/if}
