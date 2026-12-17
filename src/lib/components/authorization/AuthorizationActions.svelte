<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import MoreVertical from '@lucide/svelte/icons/more-vertical';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Archive from '@lucide/svelte/icons/archive';
	import CheckCircle2 from '@lucide/svelte/icons/check-circle-2';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Send from '@lucide/svelte/icons/send';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import Eye from '@lucide/svelte/icons/eye';
	import {
		canDeleteAuthorization,
		canReceiveRenewal,
		canUndoReceipt,
		canUpdateAuthorization
	} from '$lib/authorization/permissions';
	import type { AuthorizationDetailItem, AuthorizationListItem } from '$lib/authorization/types';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import { toastError, toastSuccess } from '$lib/toast';

	type AuthorizationActionRecord = AuthorizationListItem &
		Partial<
			Pick<
				AuthorizationDetailItem,
				| 'successor_id'
				| 'successor_updated_at'
				| 'successor_auth_number'
				| 'successor_is_closed'
				| 'successor_has_activity'
			>
		>;

	let {
		authorization,
		effectivePermissions = {},
		variant = 'menu',
		returnTo = '/authorizations',
		onEdit,
		onReceive,
		onActionSuccess,
		onActionError
	}: {
		authorization: AuthorizationActionRecord;
		effectivePermissions?: Record<string, boolean>;
		variant?: 'row' | 'menu' | 'detail';
		returnTo?: string;
		onEdit?: () => void;
		onReceive?: () => void;
		onActionSuccess?: (msg: string) => void;
		onActionError?: (msg: string, code?: string) => void;
	} = $props();

	let menuOpen = $state(false);
	let triggerRef = $state<HTMLButtonElement>();
	let menuRef = $state<HTMLDivElement>();
	let pendingAction = $state<
		'close' | 'reopen' | 'delete' | 'request' | 'undoRequest' | 'undoReceipt' | null
	>(null);
	let confirmMode = $state<'close' | 'reopen' | 'delete' | 'undoReceipt' | null>(null);

	let closeFormRef = $state<HTMLFormElement>();
	let reopenFormRef = $state<HTMLFormElement>();
	let deleteFormRef = $state<HTMLFormElement>();
	let requestFormRef = $state<HTMLFormElement>();
	let undoRequestFormRef = $state<HTMLFormElement>();
	let undoReceiptFormRef = $state<HTMLFormElement>();

	let hasUpdate = $derived(canUpdateAuthorization(effectivePermissions));
	let hasDelete = $derived(canDeleteAuthorization(effectivePermissions));
	let hasReceive = $derived(canReceiveRenewal(effectivePermissions));
	let hasUndoReceiptPerm = $derived(canUndoReceipt(effectivePermissions));

	let hasReceivedRenewal = $derived(authorization.renewal_received_at !== null);
	let hasLiveSuccessor = $derived(
		authorization.successor_id !== undefined && authorization.successor_id !== null
	);
	let isLinkedSuccessor = $derived(authorization.renewed_from_id !== null);

	let canEditOpen = $derived(hasUpdate && !authorization.is_closed);
	let canCorrectClosed = $derived(hasUpdate && authorization.is_closed);
	let canClose = $derived(hasUpdate && !authorization.is_closed);
	let canReopen = $derived(
		hasUpdate &&
			authorization.is_closed &&
			!hasReceivedRenewal &&
			!hasLiveSuccessor &&
			authorization.patient_is_active
	);
	let canDelete = $derived(
		hasDelete && !hasReceivedRenewal && !hasLiveSuccessor && !isLinkedSuccessor
	);
	let canRequestRenewal = $derived(
		hasUpdate &&
			!authorization.is_closed &&
			authorization.status !== 'pending_approval' &&
			authorization.progress === 'not_requested' &&
			authorization.patient_is_active
	);
	let canUndoRenewalRequest = $derived(
		hasUpdate &&
			!authorization.is_closed &&
			authorization.progress === 'requested' &&
			!hasLiveSuccessor
	);
	let canReceive = $derived(
		hasReceive &&
			!authorization.is_closed &&
			!hasReceivedRenewal &&
			!hasLiveSuccessor &&
			authorization.patient_is_active &&
			authorization.auth_number !== null &&
			authorization.qty !== null &&
			authorization.start_date !== null &&
			authorization.end_date !== null &&
			authorization.renew_on !== null
	);
	let canUndoReceiptAction = $derived(
		hasUndoReceiptPerm &&
			authorization.is_closed &&
			hasReceivedRenewal &&
			authorization.successor_id !== null &&
			authorization.successor_id !== undefined &&
			Boolean(authorization.successor_updated_at) &&
			!authorization.successor_is_closed &&
			!authorization.successor_has_activity
	);

	let detailBaseHref = $derived(
		`/authorizations/${authorization.id}${returnTo && returnTo !== '/authorizations' ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`
	);

	function buildModeHref(mode: 'edit' | 'correct'): string {
		const params = new URLSearchParams();
		params.set('mode', mode);
		if (returnTo && returnTo !== '/authorizations') {
			params.set('returnTo', returnTo);
		}
		return `/authorizations/${authorization.id}?${params.toString()}`;
	}

	async function toggleMenu() {
		menuOpen = !menuOpen;
		if (menuOpen) {
			await tick();
			menuRef?.focus();
		}
	}

	function closeMenu(restoreFocus = false) {
		menuOpen = false;
		if (restoreFocus) {
			triggerRef?.focus();
		}
	}

	function handleMenuKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			closeMenu(true);
		}
	}

	function openConfirm(mode: 'close' | 'reopen' | 'delete' | 'undoReceipt') {
		closeMenu(false);
		confirmMode = mode;
	}

	function cancelConfirm() {
		confirmMode = null;
		triggerRef?.focus();
	}

	function executeConfirm() {
		const mode = confirmMode;
		confirmMode = null;
		if (mode === 'close') closeFormRef?.requestSubmit();
		else if (mode === 'reopen') reopenFormRef?.requestSubmit();
		else if (mode === 'delete') deleteFormRef?.requestSubmit();
		else if (mode === 'undoReceipt') undoReceiptFormRef?.requestSubmit();
	}

	function createEnhanceHandler(
		actionName: 'close' | 'reopen' | 'delete' | 'request' | 'undoRequest' | 'undoReceipt',
		fallbackSuccess: string
	) {
		return ({ cancel }: { cancel: () => void }) => {
			if (pendingAction !== null) {
				cancel();
				return;
			}
			pendingAction = actionName;
			return async ({
				result,
				update
			}: {
				result: { type: string; data?: Record<string, unknown> };
				update: (options?: { reset?: boolean }) => Promise<void>;
			}) => {
				pendingAction = null;
				if (result.type === 'success') {
					const msg =
						typeof result.data?.message === 'string' ? result.data.message : fallbackSuccess;
					toastSuccess(msg);
					onActionSuccess?.(msg);
					await invalidateAll();
				} else if (result.type === 'redirect') {
					toastSuccess(fallbackSuccess);
					onActionSuccess?.(fallbackSuccess);
					await update();
				} else if (result.type === 'failure') {
					const msg =
						typeof result.data?.error === 'string'
							? result.data.error
							: 'Unable to complete action.';
					const code = typeof result.data?.code === 'string' ? result.data.code : undefined;
					toastError(msg);
					onActionError?.(msg, code);
					await update({ reset: false });
				} else {
					await update({ reset: false });
				}
			};
		};
	}

	let confirmDialogConfig = $derived.by(() => {
		if (confirmMode === 'close') {
			return {
				title: 'Close authorization',
				message:
					'Closing removes this authorization from the default open tracker. You can still view it under Closed records and reopen it later if no renewal has been received.',
				confirmLabel: 'Close authorization'
			};
		}
		if (confirmMode === 'reopen') {
			return {
				title: 'Reopen authorization',
				message:
					'Reopening returns this authorization to the open tracker and restores its prior renewal progress.',
				confirmLabel: 'Reopen authorization'
			};
		}
		if (confirmMode === 'undoReceipt') {
			const successorLabel = authorization.successor_auth_number
				? `Auth #${authorization.successor_auth_number}`
				: `Authorization #${authorization.successor_id} (Pending approval)`;
			const predecessorLabel = authorization.auth_number
				? `Auth #${authorization.auth_number}`
				: `Authorization #${authorization.id}`;
			return {
				title: 'Undo renewal receipt',
				message: `Remove ${successorLabel} from active records and reopen ${predecessorLabel} as Requested? The removed successor remains preserved in audit history, and you can record a corrected renewal afterward.`,
				confirmLabel: 'Undo receipt'
			};
		}
		return {
			title: 'Delete authorization',
			message:
				'Delete this authorization from tracker views? This removes the record from active lists and detail views.',
			confirmLabel: 'Delete authorization'
		};
	});
</script>

<!-- Hidden enhanced mutation forms so both inline buttons and menu items share one path -->
<form
	bind:this={closeFormRef}
	method="POST"
	action="?/close"
	class="hidden"
	use:enhance={createEnhanceHandler('close', 'Authorization closed.')}
>
	<input type="hidden" name="id" value={authorization.id} />
	<input type="hidden" name="expected_updated_at" value={authorization.updated_at} />
</form>

<form
	bind:this={reopenFormRef}
	method="POST"
	action="?/reopen"
	class="hidden"
	use:enhance={createEnhanceHandler('reopen', 'Authorization reopened.')}
>
	<input type="hidden" name="id" value={authorization.id} />
	<input type="hidden" name="expected_updated_at" value={authorization.updated_at} />
</form>

<form
	bind:this={deleteFormRef}
	method="POST"
	action="?/delete"
	class="hidden"
	use:enhance={createEnhanceHandler('delete', 'Authorization deleted.')}
>
	<input type="hidden" name="id" value={authorization.id} />
	<input type="hidden" name="expected_updated_at" value={authorization.updated_at} />
	{#if variant === 'detail' && returnTo}
		<input type="hidden" name="return_to" value={returnTo} />
	{/if}
</form>

{#if variant === 'detail'}
	<form
		bind:this={requestFormRef}
		method="POST"
		action="?/request"
		class="hidden"
		use:enhance={createEnhanceHandler('request', 'Renewal marked as requested.')}
	>
		<input type="hidden" name="id" value={authorization.id} />
		<input type="hidden" name="expected_updated_at" value={authorization.updated_at} />
	</form>

	<form
		bind:this={undoRequestFormRef}
		method="POST"
		action="?/undoRequest"
		class="hidden"
		use:enhance={createEnhanceHandler('undoRequest', 'Renewal request undone.')}
	>
		<input type="hidden" name="id" value={authorization.id} />
		<input type="hidden" name="expected_updated_at" value={authorization.updated_at} />
	</form>

	{#if authorization.successor_id !== null && authorization.successor_id !== undefined && authorization.successor_updated_at}
		<form
			bind:this={undoReceiptFormRef}
			method="POST"
			action="?/undoReceipt"
			class="hidden"
			use:enhance={createEnhanceHandler(
				'undoReceipt',
				'Renewal receipt undone. Predecessor reopened.'
			)}
		>
			<input type="hidden" name="id" value={authorization.id} />
			<input type="hidden" name="expected_updated_at" value={authorization.updated_at} />
			<input type="hidden" name="successor_id" value={authorization.successor_id} />
			<input
				type="hidden"
				name="successor_expected_updated_at"
				value={authorization.successor_updated_at}
			/>
			<input type="hidden" name="confirm_undo" value="true" />
		</form>
	{/if}
{/if}

{#if variant === 'detail'}
	<div class="flex flex-wrap items-center gap-2">
		{#if canRequestRenewal}
			<button
				type="button"
				onclick={() => requestFormRef?.requestSubmit()}
				disabled={pendingAction !== null}
				class="btn preset-tonal-primary btn-sm"
			>
				<Send class="h-4 w-4" aria-hidden="true" />
				<span>{pendingAction === 'request' ? 'Marking...' : 'Mark requested'}</span>
			</button>
		{/if}

		{#if canUndoRenewalRequest}
			<button
				type="button"
				onclick={() => undoRequestFormRef?.requestSubmit()}
				disabled={pendingAction !== null}
				class="btn preset-tonal btn-sm"
			>
				<RotateCcw class="h-4 w-4" aria-hidden="true" />
				<span>{pendingAction === 'undoRequest' ? 'Undoing...' : 'Undo requested'}</span>
			</button>
		{/if}

		{#if canReceive}
			<button
				type="button"
				onclick={() => onReceive?.()}
				disabled={pendingAction !== null}
				class="btn preset-filled-primary-500 btn-sm"
			>
				<CheckCircle2 class="h-4 w-4" aria-hidden="true" />
				<span>Receive renewal</span>
			</button>
		{/if}

		{#if canUndoReceiptAction}
			<button
				type="button"
				onclick={() => openConfirm('undoReceipt')}
				disabled={pendingAction !== null}
				class="btn preset-tonal-error btn-sm"
			>
				<Undo2 class="h-4 w-4" aria-hidden="true" />
				<span>{pendingAction === 'undoReceipt' ? 'Undoing receipt...' : 'Undo receipt'}</span>
			</button>
		{/if}

		{#if canEditOpen}
			<button
				type="button"
				onclick={() => onEdit?.()}
				disabled={pendingAction !== null}
				class="btn {canReceive ? 'preset-tonal-primary' : 'preset-filled-primary-500'} btn-sm"
			>
				<Pencil class="h-4 w-4" aria-hidden="true" />
				<span>Edit</span>
			</button>
		{/if}

		{#if canCorrectClosed}
			<button
				type="button"
				onclick={() => onEdit?.()}
				disabled={pendingAction !== null}
				class="btn preset-tonal-primary btn-sm"
			>
				<Pencil class="h-4 w-4" aria-hidden="true" />
				<span>Correct details</span>
			</button>
		{/if}

		{#if canClose}
			<button
				type="button"
				onclick={() => openConfirm('close')}
				disabled={pendingAction !== null}
				class="btn preset-tonal btn-sm"
			>
				<Archive class="h-4 w-4" aria-hidden="true" />
				<span>{pendingAction === 'close' ? 'Closing...' : 'Close'}</span>
			</button>
		{/if}

		{#if canReopen}
			<button
				type="button"
				onclick={() => openConfirm('reopen')}
				disabled={pendingAction !== null}
				class="btn preset-tonal btn-sm"
			>
				<RotateCcw class="h-4 w-4" aria-hidden="true" />
				<span>{pendingAction === 'reopen' ? 'Reopening...' : 'Reopen'}</span>
			</button>
		{/if}

		{#if canDelete}
			<button
				type="button"
				onclick={() => openConfirm('delete')}
				disabled={pendingAction !== null}
				class="btn preset-tonal-error btn-sm"
			>
				<Trash2 class="h-4 w-4" aria-hidden="true" />
				<span>{pendingAction === 'delete' ? 'Deleting...' : 'Delete'}</span>
			</button>
		{/if}
	</div>
{:else if variant === 'row'}
	<div class="flex items-center justify-end gap-1.5">
		<a href={detailBaseHref} class="btn preset-tonal btn-sm">View</a>
		{#if canEditOpen}
			<a href={buildModeHref('edit')} class="btn preset-tonal-primary btn-sm">Edit</a>
		{:else if canCorrectClosed}
			<a href={buildModeHref('correct')} class="btn preset-tonal-primary btn-sm">Correct</a>
		{/if}
		{#if canClose || canReopen || canDelete}
			<div class="relative">
				<button
					bind:this={triggerRef}
					type="button"
					onclick={toggleMenu}
					disabled={pendingAction !== null}
					class="btn p-1.5 hover:preset-tonal"
					aria-label="More actions for {authorization.patient_last_name}, {authorization.patient_first_name}"
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					title="More actions"
				>
					<MoreVertical class="h-4 w-4" aria-hidden="true" />
				</button>

				{#if menuOpen}
					<div
						role="presentation"
						class="fixed inset-0 z-30"
						onclick={() => closeMenu(false)}
					></div>
					<div
						bind:this={menuRef}
						role="menu"
						tabindex="-1"
						onkeydown={handleMenuKeydown}
						class="absolute right-0 z-40 mt-1 w-48 rounded-container border border-surface-200 bg-white py-1 shadow-lg outline-none"
					>
						{#if canClose}
							<button
								type="button"
								role="menuitem"
								onclick={() => openConfirm('close')}
								class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
							>
								<Archive class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Close</span>
							</button>
						{/if}
						{#if canReopen}
							<button
								type="button"
								role="menuitem"
								onclick={() => openConfirm('reopen')}
								class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
							>
								<RotateCcw class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Reopen</span>
							</button>
						{/if}
						{#if canDelete}
							<button
								type="button"
								role="menuitem"
								onclick={() => openConfirm('delete')}
								class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50"
							>
								<Trash2 class="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
								<span>Delete</span>
							</button>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	</div>
{:else}
	<!-- Accessible menu variant (mobile card) -->
	<div class="relative">
		<button
			bind:this={triggerRef}
			type="button"
			onclick={toggleMenu}
			disabled={pendingAction !== null}
			class="btn p-1.5 hover:preset-tonal"
			aria-label="Actions for {authorization.patient_last_name}, {authorization.patient_first_name}"
			aria-haspopup="menu"
			aria-expanded={menuOpen}
			title="Actions"
		>
			<MoreVertical class="h-4 w-4" aria-hidden="true" />
		</button>

		{#if menuOpen}
			<div role="presentation" class="fixed inset-0 z-30" onclick={() => closeMenu(false)}></div>
			<div
				bind:this={menuRef}
				role="menu"
				tabindex="-1"
				onkeydown={handleMenuKeydown}
				class="absolute right-0 z-40 mt-1 w-48 rounded-container border border-surface-200 bg-white py-1 shadow-lg outline-none"
			>
				<a
					href={detailBaseHref}
					role="menuitem"
					onclick={() => closeMenu(false)}
					class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
				>
					<Eye class="h-4 w-4 shrink-0" aria-hidden="true" />
					<span>View details</span>
				</a>
				{#if canEditOpen}
					<a
						href={buildModeHref('edit')}
						role="menuitem"
						onclick={() => closeMenu(false)}
						class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
					>
						<Pencil class="h-4 w-4 shrink-0" aria-hidden="true" />
						<span>Edit</span>
					</a>
				{:else if canCorrectClosed}
					<a
						href={buildModeHref('correct')}
						role="menuitem"
						onclick={() => closeMenu(false)}
						class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
					>
						<Pencil class="h-4 w-4 shrink-0" aria-hidden="true" />
						<span>Correct details</span>
					</a>
				{/if}
				{#if canClose}
					<button
						type="button"
						role="menuitem"
						onclick={() => openConfirm('close')}
						class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
					>
						<Archive class="h-4 w-4 shrink-0" aria-hidden="true" />
						<span>Close</span>
					</button>
				{/if}
				{#if canReopen}
					<button
						type="button"
						role="menuitem"
						onclick={() => openConfirm('reopen')}
						class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-surface-700 hover:bg-surface-50"
					>
						<RotateCcw class="h-4 w-4 shrink-0" aria-hidden="true" />
						<span>Reopen</span>
					</button>
				{/if}
				{#if canDelete}
					<button
						type="button"
						role="menuitem"
						onclick={() => openConfirm('delete')}
						class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50"
					>
						<Trash2 class="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
						<span>Delete</span>
					</button>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<ConfirmDialog
	open={confirmMode !== null}
	title={confirmDialogConfig.title}
	message={confirmDialogConfig.message}
	confirmLabel={confirmDialogConfig.confirmLabel}
	onconfirm={executeConfirm}
	oncancel={cancelConfirm}
/>
