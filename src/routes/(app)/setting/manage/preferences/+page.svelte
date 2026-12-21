<script lang="ts">
	import { enhance } from '$app/forms';
	import type { DefaultViewRenewalKind } from '$lib/authorization/defaultView';
	import {
		AUTHORIZATION_SORT_COLUMNS,
		AUTHORIZATION_STATUSES,
		AUTHORIZATION_STATUS_LABELS,
		RENEWAL_PROGRESSES,
		RENEWAL_PROGRESS_LABELS,
		type AuthorizationSortDirection,
		type AuthorizationSortKey,
		type AuthorizationStatus,
		type ClosedFilter,
		type RenewalProgress
	} from '$lib/authorization/types';
	import { toastSuccess, toastError } from '$lib/toast';

	const STANDARD_PAGE_SIZES = [25, 50, 100] as const;

	let { data } = $props();
	let actionError = $state<string | null>(null);

	let userValues = $derived(
		new Map(data.userPreferences.map((up) => [up.preference_id, up.user_value]))
	);

	let authDefault = $derived(data.authorizationDefaultView);
	let effectiveView = $derived(authDefault?.effectiveView ?? null);

	let facilityId = $derived(
		effectiveView?.facilityId !== null && effectiveView?.facilityId !== undefined
			? String(effectiveView.facilityId)
			: ''
	);
	let insuranceId = $derived(
		effectiveView?.insuranceId !== null && effectiveView?.insuranceId !== undefined
			? String(effectiveView.insuranceId)
			: ''
	);
	let closed = $derived<ClosedFilter>(effectiveView?.closed ?? 'all');
	let status = $derived<AuthorizationStatus | ''>(effectiveView?.status ?? '');
	let progress = $derived<RenewalProgress | ''>(effectiveView?.progress ?? '');
	let renewalWindowKind = $derived<DefaultViewRenewalKind>(
		effectiveView?.renewalWindow.kind ?? 'none'
	);
	let renewFrom = $derived(
		effectiveView?.renewalWindow.kind === 'custom' ? (effectiveView.renewalWindow.from ?? '') : ''
	);
	let renewTo = $derived(
		effectiveView?.renewalWindow.kind === 'custom'
			? (effectiveView.renewalWindow.through ?? '')
			: ''
	);
	let sortKey = $derived<AuthorizationSortKey | ''>(effectiveView?.sort?.key ?? '');
	let sortDir = $derived<AuthorizationSortDirection>(effectiveView?.sort?.dir ?? 'asc');
	let pageSize = $derived(String(effectiveView?.pageSize ?? 25));

	let missingFacilityId = $derived(
		authDefault &&
			effectiveView?.facilityId !== null &&
			effectiveView?.facilityId !== undefined &&
			!authDefault.facilities.some((f) => f.id === effectiveView.facilityId)
			? effectiveView.facilityId
			: null
	);

	let missingInsuranceId = $derived(
		authDefault &&
			effectiveView?.insuranceId !== null &&
			effectiveView?.insuranceId !== undefined &&
			!authDefault.insurances.some((i) => i.id === effectiveView.insuranceId)
			? effectiveView.insuranceId
			: null
	);

	let pageSizeOptions = $derived.by(() => {
		const savedSize = effectiveView?.pageSize ?? 25;
		if (STANDARD_PAGE_SIZES.includes(savedSize as (typeof STANDARD_PAGE_SIZES)[number])) {
			return [...STANDARD_PAGE_SIZES];
		}
		return [...STANDARD_PAGE_SIZES, savedSize].sort((a, b) => a - b);
	});

	let sourceSummary = $derived.by(() => {
		if (!authDefault) return '';
		if (!authDefault.available) {
			return 'Default view settings are currently unavailable.';
		}
		if (authDefault.hasPersonalOverride && authDefault.personalInvalid) {
			return 'Your saved personal default could not be read and is currently falling back to the inherited default. Save new settings to replace it or remove it.';
		}
		if (authDefault.effectiveSource === 'personal') {
			return 'Using your personal default.';
		}
		if (authDefault.effectiveSource === 'system') {
			return 'Inheriting the system default.';
		}
		return 'Inheriting the built-in default (All records, Start date newest first, 25 per page).';
	});

	function handleWindowChange() {
		if (renewalWindowKind === 'overdue') {
			closed = 'open';
		} else if (renewalWindowKind !== 'custom') {
			renewFrom = '';
			renewTo = '';
		}
	}

	function handleEnhance(successMessage: string, fallbackError: string) {
		return () =>
			async ({
				result,
				update
			}: {
				result: { type: string; data?: Record<string, unknown> };
				update: (options?: { reset?: boolean }) => Promise<void>;
			}) => {
				if (result.type === 'success') {
					toastSuccess(successMessage);
					actionError = null;
					await update({ reset: false });
				} else if (result.type === 'failure') {
					const message =
						typeof result.data?.error === 'string' ? result.data.error : fallbackError;
					actionError = message;
					toastError(message);
				} else {
					await update({ reset: false });
				}
			};
	}
</script>

<svelte:head>
	<title>Preferences | Denials Tracker</title>
</svelte:head>

<div class="space-y-6">
	<header>
		<h2 class="text-xl font-semibold text-surface-900">Preferences</h2>
		<p class="text-sm text-surface-500">
			Personal overrides for system preferences. Leave blank to inherit the system default.
		</p>
	</header>

	{#if actionError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			{actionError}
		</div>
	{/if}

	{#if authDefault}
		<section
			class="space-y-4 card border border-surface-200 bg-white p-5 shadow-sm"
			data-testid="authorizations-default-view-card"
		>
			<div class="flex flex-wrap items-start justify-between gap-2">
				<div>
					<h3 class="text-base font-semibold text-surface-900">Authorizations default view</h3>
					<p class="text-xs text-surface-500" data-testid="authorizations-default-view-source">
						{sourceSummary}
					</p>
				</div>
				<span
					class="badge {authDefault.effectiveSource === 'personal'
						? 'preset-tonal-primary'
						: 'preset-tonal'}"
				>
					{authDefault.effectiveSource === 'personal' ? 'Personal override' : 'Inherited'}
				</span>
			</div>

			{#if !authDefault.available}
				<div
					class="rounded-base border-l-4 border-warning-500 bg-warning-50 p-3 text-xs text-surface-800"
					role="alert"
				>
					Default view settings are currently unavailable. Saving is temporarily disabled.
				</div>
			{/if}

			{#if authDefault.optionsLoadError}
				<div
					class="rounded-base border-l-4 border-warning-500 bg-warning-50 p-3 text-xs text-surface-800"
					role="alert"
				>
					{authDefault.optionsLoadError}
				</div>
			{/if}

			<form
				method="POST"
				action="?/saveAuthorizationsDefaultView"
				use:enhance={handleEnhance(
					'Authorizations default view saved',
					'Failed to save default view'
				)}
				class="space-y-4"
			>
				<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
					<label class="label">
						<span class="label-text text-xs font-medium text-surface-600">Facility</span>
						<select
							name="facilityId"
							bind:value={facilityId}
							disabled={!authDefault.available}
							class="select text-sm"
						>
							<option value="">All facilities</option>
							{#if missingFacilityId !== null}
								<option value={String(missingFacilityId)}>
									Unavailable facility (#{missingFacilityId})
								</option>
							{/if}
							{#each authDefault.facilities as facility (facility.id)}
								<option value={String(facility.id)}>{facility.name}</option>
							{/each}
						</select>
						{#if missingFacilityId !== null && facilityId === String(missingFacilityId)}
							<span class="text-xs text-warning-700">
								This saved facility is no longer available. Select another option or remove your
								default.
							</span>
						{/if}
					</label>

					<label class="label">
						<span class="label-text text-xs font-medium text-surface-600">Insurance</span>
						<select
							name="insuranceId"
							bind:value={insuranceId}
							disabled={!authDefault.available}
							class="select text-sm"
						>
							<option value="">All insurances</option>
							{#if missingInsuranceId !== null}
								<option value={String(missingInsuranceId)}>
									Unavailable insurance (#{missingInsuranceId})
								</option>
							{/if}
							{#each authDefault.insurances as insurance (insurance.id)}
								<option value={String(insurance.id)}>{insurance.name}</option>
							{/each}
						</select>
						{#if missingInsuranceId !== null && insuranceId === String(missingInsuranceId)}
							<span class="text-xs text-warning-700">
								This saved insurance is no longer available. Select another option or remove your
								default.
							</span>
						{/if}
					</label>

					<label class="label">
						<span class="label-text text-xs font-medium text-surface-600">Records</span>
						{#if renewalWindowKind === 'overdue'}
							<input type="hidden" name="closed" value="open" />
						{/if}
						<select
							name="closed"
							bind:value={closed}
							disabled={!authDefault.available || renewalWindowKind === 'overdue'}
							class="select text-sm"
						>
							<option value="all">All records</option>
							<option value="open">Open only</option>
							<option value="closed">Closed only</option>
						</select>
						{#if renewalWindowKind === 'overdue'}
							<span class="text-xs text-surface-500">Overdue always shows open records.</span>
						{/if}
					</label>

					<label class="label">
						<span class="label-text text-xs font-medium text-surface-600">Status</span>
						<select
							name="status"
							bind:value={status}
							disabled={!authDefault.available}
							class="select text-sm"
						>
							<option value="">All statuses</option>
							{#each AUTHORIZATION_STATUSES as st (st)}
								<option value={st}>{AUTHORIZATION_STATUS_LABELS[st]}</option>
							{/each}
						</select>
					</label>

					<label class="label">
						<span class="label-text text-xs font-medium text-surface-600">Renewal progress</span>
						<select
							name="progress"
							bind:value={progress}
							disabled={!authDefault.available}
							class="select text-sm"
						>
							<option value="">All progress</option>
							{#each RENEWAL_PROGRESSES as prog (prog)}
								<option value={prog}>{RENEWAL_PROGRESS_LABELS[prog]}</option>
							{/each}
						</select>
					</label>

					<label class="label">
						<span class="label-text text-xs font-medium text-surface-600">Renewal window</span>
						<select
							name="renewalWindowKind"
							bind:value={renewalWindowKind}
							onchange={handleWindowChange}
							disabled={!authDefault.available}
							class="select text-sm"
						>
							<option value="none">All dates</option>
							<option value="overdue">Overdue</option>
							<option value="this_month">This month</option>
							<option value="next_30_days">Next 30 days</option>
							<option value="custom">Custom range</option>
						</select>
					</label>
				</div>

				{#if renewalWindowKind === 'custom'}
					<div
						class="grid grid-cols-1 gap-3 rounded-base border border-surface-200 bg-surface-50 p-3 sm:grid-cols-2"
					>
						<label class="label">
							<span class="label-text text-xs font-medium text-surface-600"
								>Renew from (inclusive)</span
							>
							<input
								name="renewFrom"
								type="date"
								bind:value={renewFrom}
								disabled={!authDefault.available}
								class="input bg-white text-sm"
							/>
						</label>
						<label class="label">
							<span class="label-text text-xs font-medium text-surface-600"
								>Renew through (inclusive)</span
							>
							<input
								name="renewTo"
								type="date"
								bind:value={renewTo}
								disabled={!authDefault.available}
								class="input bg-white text-sm"
							/>
						</label>
					</div>
				{/if}

				<div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
					<label class="label">
						<span class="label-text text-xs font-medium text-surface-600">Sort by</span>
						<select
							name="sortKey"
							bind:value={sortKey}
							disabled={!authDefault.available}
							class="select text-sm"
						>
							<option value="">Default (Start date, newest first)</option>
							{#each AUTHORIZATION_SORT_COLUMNS as { key, label } (key)}
								<option value={key}>{label}</option>
							{/each}
						</select>
					</label>

					{#if sortKey !== ''}
						<label class="label">
							<span class="label-text text-xs font-medium text-surface-600">Sort direction</span>
							<select
								name="sortDir"
								bind:value={sortDir}
								disabled={!authDefault.available}
								class="select text-sm"
							>
								<option value="asc">Ascending</option>
								<option value="desc">Descending</option>
							</select>
						</label>
					{/if}

					<label class="label">
						<span class="label-text text-xs font-medium text-surface-600">Results per page</span>
						<select
							name="pageSize"
							bind:value={pageSize}
							disabled={!authDefault.available}
							class="select text-sm"
						>
							{#each pageSizeOptions as size (size)}
								<option value={String(size)}>{size}</option>
							{/each}
						</select>
					</label>
				</div>

				<div class="flex flex-wrap items-center gap-2 pt-1">
					<button
						type="submit"
						disabled={!authDefault.available}
						class="btn preset-filled-primary-500 btn-sm"
					>
						Save
					</button>
				</div>
			</form>

			{#if authDefault.hasPersonalOverride}
				<form
					method="POST"
					action="?/removeAuthorizationsDefaultView"
					use:enhance={handleEnhance('Personal default removed', 'Failed to remove default view')}
				>
					<button type="submit" disabled={!authDefault.available} class="btn preset-tonal btn-sm">
						Remove my default
					</button>
				</form>
			{/if}
		</section>
	{/if}

	{#if data.systemPreferences.length === 0 && !authDefault}
		<div class="rounded-container border-2 border-dashed border-surface-200 p-8 text-center">
			<p class="text-sm text-surface-500">No preferences available.</p>
		</div>
	{:else if data.systemPreferences.length > 0}
		<div class="space-y-3">
			{#each data.systemPreferences as pref (pref.id)}
				<form
					method="POST"
					action="?/setPreference"
					use:enhance={handleEnhance('Preference saved', 'Failed to save preference')}
					class="card border border-surface-200 bg-white p-4 shadow-sm"
				>
					<input type="hidden" name="preference_id" value={pref.id} />
					<div class="flex flex-col gap-3 sm:flex-row sm:items-end">
						<label class="label flex-1" for="pref-{pref.id}">
							<span class="label-text">{pref.name}</span>
							<input
								id="pref-{pref.id}"
								name="value"
								type="text"
								value={userValues.get(pref.id) ?? pref.value ?? ''}
								class="input"
							/>
							<span class="text-xs text-surface-500">
								Type: <code>{pref.data_type ?? 'string'}</code> · System default:
								<code>{pref.value ?? '—'}</code>
							</span>
						</label>
						<button type="submit" class="btn preset-filled-primary-500 btn-sm"> Save </button>
					</div>
				</form>
			{/each}
		</div>
	{/if}
</div>
