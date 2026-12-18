<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import type { FacilityRow } from '$lib/authorization/types';
	import { toastError, toastSuccess } from '$lib/toast';

	let { data } = $props();

	let showAddForm = $state(false);
	let newName = $state('');
	let createError = $state<string | null>(null);
	let submittingCreate = $state(false);

	let editingId = $state<number | null>(null);
	let editName = $state('');
	let editExpectedUpdatedAt = $state('');
	let renameError = $state<string | null>(null);
	let renameConflict = $state(false);
	let submittingRename = $state(false);

	let actionError = $state<string | null>(null);

	let permissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canManage = $derived(
		permissions['break_glass.admin'] === true ||
			(permissions['admin.read'] === true && permissions['facility.manage'] === true)
	);

	function toggleAddForm() {
		showAddForm = !showAddForm;
		createError = null;
		actionError = null;
		if (!showAddForm) {
			newName = '';
		}
	}

	function startRename(facility: FacilityRow) {
		editingId = facility.id;
		editName = facility.name;
		editExpectedUpdatedAt = facility.updated_at;
		renameError = null;
		renameConflict = false;
		actionError = null;
	}

	function cancelRename() {
		editingId = null;
		editName = '';
		editExpectedUpdatedAt = '';
		renameError = null;
		renameConflict = false;
	}

	async function refreshList() {
		actionError = null;
		renameError = null;
		renameConflict = false;
		editingId = null;
		await invalidateAll();
	}

	function extractFailureMessage(
		dataObj: Record<string, unknown> | undefined,
		formKey: 'createForm' | 'renameForm',
		fallback: string
	): string {
		const superForm = dataObj?.[formKey] as
			| { errors?: Record<string, string[] | undefined> }
			| undefined;
		const fieldError = superForm?.errors?.name?.[0];
		if (typeof fieldError === 'string' && fieldError.length > 0) return fieldError;
		if (typeof dataObj?.error === 'string' && dataObj.error.length > 0) return dataObj.error;
		return fallback;
	}
</script>

<svelte:head>
	<title>Manage Facilities | Denials Tracker</title>
</svelte:head>

<div class="space-y-6">
	<header class="flex flex-wrap items-end justify-between gap-3">
		<div>
			<h2 class="text-xl font-semibold text-surface-900">Facilities</h2>
			<p class="text-sm text-surface-500">
				Dialysis facilities selectable on authorizations. Renaming a facility updates the displayed
				facility name across all linked authorizations.
			</p>
		</div>
		{#if canManage}
			<button
				type="button"
				onclick={toggleAddForm}
				class="btn btn-sm {showAddForm ? 'preset-tonal' : 'preset-filled-primary-500'}"
			>
				{showAddForm ? 'Cancel' : 'Add facility'}
			</button>
		{/if}
	</header>

	{#if data.loadError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			{data.loadError}
		</div>
	{/if}

	{#if actionError}
		<div
			class="flex flex-wrap items-center justify-between gap-3 rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			<span>{actionError}</span>
			{#if renameConflict}
				<button type="button" onclick={refreshList} class="btn preset-tonal-error btn-sm">
					Refresh list
				</button>
			{/if}
		</div>
	{/if}

	{#if showAddForm && canManage}
		<form
			method="POST"
			action="?/createFacility"
			novalidate
			use:enhance={() => {
				submittingCreate = true;
				createError = null;
				actionError = null;
				return async ({ result, update }) => {
					submittingCreate = false;
					if (result.type === 'success') {
						toastSuccess('Facility created successfully');
						newName = '';
						createError = null;
						actionError = null;
						showAddForm = false;
						await update();
					} else if (result.type === 'failure') {
						const msg = extractFailureMessage(
							result.data as Record<string, unknown> | undefined,
							'createForm',
							'Failed to create facility.'
						);
						createError = msg;
						actionError = msg;
						toastError(msg);
						await update({ reset: false });
					} else {
						await update({ reset: false });
					}
				};
			}}
			class="card border border-surface-200 bg-surface-50 p-4"
		>
			<div class="space-y-2">
				<label class="label">
					<span class="label-text">Facility name</span>
					<input
						id="facility_name"
						name="name"
						type="text"
						bind:value={newName}
						placeholder="e.g., Northside Dialysis Center"
						class="input"
						aria-invalid={createError ? 'true' : undefined}
						aria-describedby={createError ? 'create-facility-error' : undefined}
					/>
				</label>
				{#if createError}
					<p id="create-facility-error" class="text-xs text-error-600">{createError}</p>
				{/if}
			</div>
			<div class="mt-4 flex justify-end gap-2">
				<button
					type="button"
					class="btn preset-tonal btn-sm"
					onclick={toggleAddForm}
					disabled={submittingCreate}
				>
					Cancel
				</button>
				<button
					type="submit"
					class="btn preset-filled-primary-500 btn-sm"
					disabled={submittingCreate}
				>
					{submittingCreate ? 'Creating...' : 'Create facility'}
				</button>
			</div>
		</form>
	{/if}

	<div class="card border border-surface-200 bg-white p-0 shadow-sm">
		<div class="table-wrap">
			<table class="table caption-bottom">
				<thead>
					<tr>
						<th>Facility name</th>
						<th class="w-36 text-right">Actions</th>
					</tr>
				</thead>
				<tbody>
					{#each data.facilities as facility (facility.id)}
						{#if editingId === facility.id && canManage}
							<tr>
								<td colspan="2">
									<form
										method="POST"
										action="?/renameFacility"
										novalidate
										use:enhance={() => {
											submittingRename = true;
											renameError = null;
											renameConflict = false;
											actionError = null;
											return async ({ result, update }) => {
												submittingRename = false;
												if (result.type === 'success') {
													toastSuccess('Facility renamed successfully');
													editingId = null;
													editName = '';
													editExpectedUpdatedAt = '';
													renameError = null;
													renameConflict = false;
													actionError = null;
													await update();
												} else if (result.type === 'failure') {
													const dataObj = result.data as Record<string, unknown> | undefined;
													const msg = extractFailureMessage(
														dataObj,
														'renameForm',
														'Failed to rename facility.'
													);
													renameError = msg;
													renameConflict = dataObj?.code === 'stale_record';
													actionError = msg;
													toastError(msg);
													await update({ reset: false });
												} else {
													await update({ reset: false });
												}
											};
										}}
										class="space-y-3 py-1"
									>
										<input type="hidden" name="id" value={facility.id} />
										<input type="hidden" name="expected_updated_at" value={editExpectedUpdatedAt} />
										<div class="flex flex-col gap-3 sm:flex-row sm:items-end">
											<label class="label flex-1">
												<span class="label-text">New facility name</span>
												<input
													name="name"
													type="text"
													bind:value={editName}
													class="input"
													aria-label="Facility name"
													aria-invalid={renameError ? 'true' : undefined}
													aria-describedby={renameError
														? `rename-facility-error-${facility.id}`
														: `rename-facility-help-${facility.id}`}
												/>
											</label>
											<div class="flex justify-end gap-2 sm:shrink-0">
												<button
													type="button"
													onclick={cancelRename}
													class="btn preset-tonal btn-sm"
													disabled={submittingRename}
												>
													Cancel
												</button>
												<button
													type="submit"
													class="btn preset-filled-primary-500 btn-sm"
													disabled={submittingRename}
												>
													{submittingRename ? 'Saving...' : 'Save'}
												</button>
											</div>
										</div>
										<p id="rename-facility-help-{facility.id}" class="text-xs text-surface-500">
											Renaming changes the displayed facility name across all linked authorizations.
										</p>
										{#if renameError}
											<p id="rename-facility-error-{facility.id}" class="text-xs text-error-600">
												{renameError}
											</p>
										{/if}
									</form>
								</td>
							</tr>
						{:else}
							<tr>
								<td class="font-medium text-surface-900">{facility.name}</td>
								<td>
									<div class="flex justify-end gap-2">
										{#if canManage}
											<button
												type="button"
												onclick={() => startRename(facility)}
												class="btn preset-tonal-primary btn-sm"
											>
												Rename
											</button>
										{/if}
									</div>
								</td>
							</tr>
						{/if}
					{:else}
						<tr>
							<td colspan="2">
								<div
									class="rounded-container border-2 border-dashed border-surface-200 p-8 text-center"
								>
									<p class="text-sm text-surface-500">No facilities yet.</p>
								</div>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>
</div>
