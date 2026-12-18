<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import type { HTMLAnchorAttributes } from 'svelte/elements';
	import { Menu, Portal } from '@skeletonlabs/skeleton-svelte';
	import MoreVertical from '@lucide/svelte/icons/more-vertical';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Archive from '@lucide/svelte/icons/archive';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Eye from '@lucide/svelte/icons/eye';
	import { canDeleteAuthorization, canUpdateAuthorization } from '$lib/authorization/permissions';
	import type { AuthorizationDetailItem, AuthorizationListItem } from '$lib/authorization/types';
	import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
	import { toastError, toastSuccess } from '$lib/toast';

	type AuthorizationActionRecord = AuthorizationListItem &
		Partial<Pick<AuthorizationDetailItem, 'successor_id'>>;

	let {
		authorization,
		effectivePermissions = {},
		variant = 'menu',
		returnTo = '/authorizations',
		onEdit,
		onActionSuccess,
		onActionError
	}: {
		authorization: AuthorizationActionRecord;
		effectivePermissions?: Record<string, boolean>;
		variant?: 'row' | 'menu' | 'detail';
		returnTo?: string;
		onEdit?: () => void;
		onActionSuccess?: (msg: string) => void;
		onActionError?: (msg: string, code?: string) => void;
	} = $props();

	let triggerRef = $state<HTMLButtonElement>();
	let pendingAction = $state<'close' | 'reopen' | 'delete' | null>(null);
	let confirmMode = $state<'close' | 'reopen' | 'delete' | null>(null);

	let closeFormRef = $state<HTMLFormElement>();
	let reopenFormRef = $state<HTMLFormElement>();
	let deleteFormRef = $state<HTMLFormElement>();

	let hasUpdate = $derived(canUpdateAuthorization(effectivePermissions));
	let hasDelete = $derived(canDeleteAuthorization(effectivePermissions));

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

	function handleMenuSelect(value: string) {
		if (value === 'close' || value === 'reopen' || value === 'delete') {
			openConfirm(value);
		}
	}

	function openConfirm(mode: 'close' | 'reopen' | 'delete') {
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
	}

	function createEnhanceHandler(
		actionName: 'close' | 'reopen' | 'delete',
		fallbackSuccess: string
	) {
		return () => {
			if (pendingAction !== null) return;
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
		return {
			title: 'Delete authorization',
			message:
				'Delete this authorization from tracker views? This removes the record from active lists and detail views.',
			confirmLabel: 'Delete authorization'
		};
	});
</script>

<!-- Hidden enhanced mutation forms so both detail buttons and kebab menu items share one path -->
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
	<div class="flex flex-wrap items-center gap-2">
		{#if canEditOpen}
			<button
				type="button"
				onclick={() => onEdit?.()}
				disabled={pendingAction !== null}
				class="btn preset-filled-primary-500 btn-sm"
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
{:else}
	<div class="relative inline-flex justify-end">
		<Menu
			onSelect={(details) => handleMenuSelect(details.value)}
			positioning={{ placement: 'bottom-end' }}
		>
			<Menu.Trigger>
				{#snippet element(attributes)}
					<button
						{...attributes}
						bind:this={triggerRef}
						type="button"
						disabled={pendingAction !== null}
						class="btn p-1.5 hover:bg-surface-200-800"
						aria-label="Actions for {authorization.patient_last_name}, {authorization.patient_first_name}"
						title="Actions"
					>
						<MoreVertical class="h-4 w-4" aria-hidden="true" />
					</button>
				{/snippet}
			</Menu.Trigger>
			<Portal>
				<Menu.Positioner>
					<Menu.Content
						class="z-50 min-w-44 rounded-container border border-surface-200 bg-white py-1 shadow-lg outline-none"
					>
						<Menu.Item
							value="view"
							class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
						>
							{#snippet element(attributes)}
								<a {...attributes as unknown as HTMLAnchorAttributes} href={detailBaseHref}>
									<Eye class="h-4 w-4 shrink-0" aria-hidden="true" />
									<span>View</span>
								</a>
							{/snippet}
						</Menu.Item>
						{#if canEditOpen}
							<Menu.Item
								value="edit"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								{#snippet element(attributes)}
									<a
										{...attributes as unknown as HTMLAnchorAttributes}
										href={buildModeHref('edit')}
									>
										<Pencil class="h-4 w-4 shrink-0" aria-hidden="true" />
										<span>Edit</span>
									</a>
								{/snippet}
							</Menu.Item>
						{:else if canCorrectClosed}
							<Menu.Item
								value="correct"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								{#snippet element(attributes)}
									<a
										{...attributes as unknown as HTMLAnchorAttributes}
										href={buildModeHref('correct')}
									>
										<Pencil class="h-4 w-4 shrink-0" aria-hidden="true" />
										<span>Correct</span>
									</a>
								{/snippet}
							</Menu.Item>
						{/if}
						{#if canClose}
							<Menu.Item
								value="close"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								<Archive class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Close</span>
							</Menu.Item>
						{/if}
						{#if canReopen}
							<Menu.Item
								value="reopen"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-surface-700 hover:bg-surface-100"
							>
								<RotateCcw class="h-4 w-4 shrink-0" aria-hidden="true" />
								<span>Reopen</span>
							</Menu.Item>
						{/if}
						{#if canDelete}
							<Menu.Item
								value="delete"
								class="flex w-full cursor-pointer items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap text-red-600 hover:bg-surface-100"
							>
								<Trash2 class="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
								<span>Delete</span>
							</Menu.Item>
						{/if}
					</Menu.Content>
				</Menu.Positioner>
			</Portal>
		</Menu>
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
