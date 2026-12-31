<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import {
		REQUEST_METHODS,
		type AuthorizationDetailItem,
		type FacilityRow,
		type RenewalStatus
	} from '$lib/authorization/types';
	import { authorizationFieldsSchema } from '$lib/schemas/authorization';
	import { toastError, toastSuccess } from '$lib/toast';
	import { formatDate } from '$lib/utils';
	import { knowledgeLinkAutocomplete } from '$lib/components/ui/knowledgeLinkAutocomplete';
	import type { AuthorizationFormErrors } from './AuthorizationForm.svelte';
	import RenewalStatusBadge from './RenewalStatusBadge.svelte';

	export type ReceiveRenewalErrors = Omit<AuthorizationFormErrors, 'patient_id' | 'new_patient'>;
	export type ReceiveRenewalValues = Partial<
		Record<keyof ReceiveRenewalErrors, string | number | null>
	>;

	let {
		authorization,
		facilities,
		insurances,
		facilitiesLoadFailed = false,
		insurancesLoadFailed = false,
		enableKnowledgeLinks = true,
		action = '?/receive',
		initialValues,
		errors: externalErrors = {},
		formError: externalFormError = null,
		formErrorCode = null,
		onCancel,
		onSuccess,
		onRefresh
	}: {
		authorization: AuthorizationDetailItem;
		facilities: FacilityRow[];
		insurances: { id: number; name: string }[];
		facilitiesLoadFailed?: boolean;
		insurancesLoadFailed?: boolean;
		enableKnowledgeLinks?: boolean;
		action?: string;
		initialValues?: ReceiveRenewalValues;
		errors?: ReceiveRenewalErrors;
		formError?: string | null;
		formErrorCode?: string | null;
		onCancel?: () => void;
		onSuccess?: (message: string) => void | Promise<void>;
		onRefresh?: () => void | Promise<void>;
	} = $props();

	function formValues(source: AuthorizationDetailItem, submitted?: ReceiveRenewalValues) {
		if (submitted) {
			return {
				facility_id: String(submitted.facility_id ?? ''),
				insurance_id: String(submitted.insurance_id ?? ''),
				auth_number: String(submitted.auth_number ?? ''),
				member_id: String(submitted.member_id ?? ''),
				qty: String(submitted.qty ?? ''),
				start_date: String(submitted.start_date ?? ''),
				end_date: String(submitted.end_date ?? ''),
				renew_on: String(submitted.renew_on ?? ''),
				request_method: String(submitted.request_method ?? ''),
				notes: String(submitted.notes ?? '')
			};
		}

		return {
			facility_id: String(source.facility_id),
			insurance_id: String(source.insurance_id),
			auth_number: source.auth_number ?? '',
			member_id: source.member_id ?? '',
			qty: source.qty === null ? '' : String(source.qty),
			start_date: '',
			end_date: '',
			renew_on: '',
			request_method: source.request_method ?? '',
			notes: source.notes ?? ''
		};
	}

	let values = $state(untrack(() => formValues(authorization, initialValues)));
	let submitting = $state(false);
	let refreshing = $state(false);
	let localErrors = $state<ReceiveRenewalErrors>({});
	let localFormError = $state<string | null>(null);
	let localFormConflict = $state(false);
	let initializedKey = $state(untrack(() => `${authorization.id}:${authorization.updated_at}`));

	function isConflictCode(code: string | null | undefined): boolean {
		return code === 'stale_record' || code === 'already_received';
	}

	$effect(() => {
		const key = `${authorization.id}:${authorization.updated_at}`;
		if (initializedKey === key) return;
		initializedKey = key;
		values = formValues(authorization);
		localErrors = {};
		localFormError = null;
		localFormConflict = false;
	});

	let mergedErrors = $derived<ReceiveRenewalErrors>({
		...externalErrors,
		...localErrors
	});
	let activeFormError = $derived(localFormError ?? externalFormError);
	let activeFormConflict = $derived(localFormConflict || isConflictCode(formErrorCode));

	let effectiveFacilities = $derived.by(() => {
		if (!facilities.some((f) => f.id === authorization.facility_id)) {
			return [
				{
					id: authorization.facility_id,
					name: authorization.facility_name,
					created_at: '',
					updated_at: ''
				},
				...facilities
			];
		}
		return facilities;
	});

	let effectiveInsurances = $derived.by(() => {
		if (!insurances.some((ins) => ins.id === authorization.insurance_id)) {
			return [
				{ id: authorization.insurance_id, name: authorization.insurance_name },
				...insurances
			];
		}
		return insurances;
	});

	let renewalStatus = $derived<RenewalStatus>(
		authorization.renewal_received_at
			? 'renewed'
			: authorization.renewal_requested_at
				? 'requested'
				: 'not_requested'
	);

	function formatValidity(start: string | null, end: string | null): string {
		if (!start && !end) return 'Not set';
		return `${start ? formatDate(start) : '—'} – ${end ? formatDate(end) : '—'}`;
	}

	async function handleRefresh() {
		if (refreshing || submitting) return;
		refreshing = true;
		localErrors = {};
		localFormError = null;
		localFormConflict = false;
		try {
			if (onRefresh) {
				await onRefresh();
			} else {
				await invalidateAll();
			}
		} finally {
			refreshing = false;
		}
	}
</script>

<section
	class="space-y-5 card border border-primary-200 bg-white p-5 shadow-sm"
	aria-labelledby="receive-renewal-heading"
	data-testid="receive-renewal-form"
>
	<div class="flex flex-wrap items-start justify-between gap-3 border-b border-surface-200 pb-4">
		<div>
			<h2 id="receive-renewal-heading" class="text-lg font-semibold text-surface-900">
				Received approval
			</h2>
			<p class="mt-1 text-sm text-surface-600">
				Saving creates a new authorization and marks the current authorization Renewed.
			</p>
		</div>
		{#if onCancel}
			<button
				type="button"
				onclick={onCancel}
				disabled={submitting}
				class="btn preset-tonal btn-sm"
			>
				Close form
			</button>
		{/if}
	</div>

	{#if activeFormError}
		<div
			class="flex flex-wrap items-center justify-between gap-3 rounded-base border-l-4 border-error-500 bg-error-50 p-3 text-sm text-error-700"
			role="alert"
			data-testid="receive-form-error"
		>
			<span>{activeFormError}</span>
			{#if activeFormConflict}
				<button
					type="button"
					onclick={handleRefresh}
					disabled={refreshing || submitting}
					class="btn preset-tonal-error btn-sm"
					data-testid="receive-form-refresh"
				>
					{refreshing ? 'Refreshing...' : 'Refresh record'}
				</button>
			{/if}
		</div>
	{/if}

	{#if facilitiesLoadFailed || insurancesLoadFailed}
		<div
			class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-3 text-xs text-amber-950"
			role="alert"
		>
			Unable to load the full dropdown list right now. You can keep the current selection or refresh
			before changing it.
		</div>
	{/if}

	<div class="grid gap-6 lg:grid-cols-12">
		<!-- Current approval summary -->
		<aside
			class="space-y-3 rounded-container border border-surface-200 bg-surface-50 p-4 lg:col-span-4"
			aria-label="Current approval being renewed"
			data-testid="receive-current-summary"
		>
			<div class="space-y-1.5">
				<p class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
					Current approval
				</p>
				<p class="text-base font-semibold text-surface-900">
					{authorization.patient_last_name}, {authorization.patient_first_name}
				</p>
				<RenewalStatusBadge status={renewalStatus} />
			</div>

			<dl class="space-y-2 border-t border-surface-200 pt-3 text-xs">
				<div>
					<dt class="text-surface-500">Authorization #</dt>
					<dd class="font-mono font-semibold break-all text-surface-900">
						{authorization.auth_number ?? '—'}
					</dd>
				</div>
				<div>
					<dt class="text-surface-500">Facility</dt>
					<dd class="font-medium break-words text-surface-900">{authorization.facility_name}</dd>
				</div>
				<div>
					<dt class="text-surface-500">Insurance</dt>
					<dd class="font-medium break-words text-surface-900">{authorization.insurance_name}</dd>
				</div>
				<div class="grid grid-cols-2 gap-2">
					<div>
						<dt class="text-surface-500">Member ID</dt>
						<dd class="font-mono break-all text-surface-900">{authorization.member_id ?? '—'}</dd>
					</div>
					<div>
						<dt class="text-surface-500">Approved qty</dt>
						<dd class="font-medium text-surface-900 tabular-nums">{authorization.qty ?? '—'}</dd>
					</div>
				</div>
				<div>
					<dt class="text-surface-500">Validity dates</dt>
					<dd class="font-medium text-surface-900">
						{formatValidity(authorization.start_date, authorization.end_date)}
					</dd>
				</div>
				<div class="grid grid-cols-2 gap-2">
					<div>
						<dt class="text-surface-500">Renew on</dt>
						<dd
							class="font-medium {authorization.is_overdue ? 'text-red-700' : 'text-surface-900'}"
						>
							{authorization.renew_on ? formatDate(authorization.renew_on) : '—'}
						</dd>
					</div>
					<div>
						<dt class="text-surface-500">Method</dt>
						<dd class="font-medium text-surface-900">{authorization.request_method ?? '—'}</dd>
					</div>
				</div>
			</dl>
		</aside>

		<!-- New authorization form -->
		<form
			method="POST"
			{action}
			novalidate
			use:enhance={({ cancel }) => {
				if (submitting) {
					cancel();
					return;
				}
				localErrors = {};
				localFormError = null;
				localFormConflict = false;
				const validation = authorizationFieldsSchema.safeParse(values);
				if (!validation.success) {
					localErrors = validation.error.flatten().fieldErrors;
					cancel();
					return;
				}
				submitting = true;

				return async ({ result, update }) => {
					try {
						if (result.type === 'success') {
							const msg =
								typeof result.data?.message === 'string'
									? result.data.message
									: 'Approval recorded and new authorization created.';
							toastSuccess(msg);
							if (onSuccess) {
								await onSuccess(msg);
							} else {
								await update({ reset: false });
							}
						} else if (result.type === 'failure') {
							const dataObj = result.data as Record<string, unknown> | undefined;
							const sf = dataObj?.receiveForm as { errors?: ReceiveRenewalErrors } | undefined;
							localErrors = sf?.errors ?? {};
							const msg =
								typeof dataObj?.error === 'string'
									? dataObj.error
									: 'Please review the highlighted renewal fields.';
							const code = typeof dataObj?.code === 'string' ? dataObj.code : null;
							localFormError = msg;
							localFormConflict = isConflictCode(code);
							toastError(msg);
							await update({ reset: false, invalidateAll: false });
						} else {
							localFormError = 'An unexpected error occurred while receiving the renewal.';
							localFormConflict = false;
							toastError(localFormError);
							await update({ reset: false, invalidateAll: false });
						}
					} finally {
						submitting = false;
					}
				};
			}}
			class="space-y-4 lg:col-span-8"
		>
			<input type="hidden" name="id" value={authorization.id} />
			<input type="hidden" name="expected_updated_at" value={authorization.updated_at} />

			<div class="rounded-base border border-surface-200 bg-surface-50 px-3.5 py-2.5 text-xs">
				<span class="font-medium text-surface-600">Patient:</span>
				<span class="ml-1.5 font-semibold text-surface-900">
					{authorization.patient_last_name}, {authorization.patient_first_name}
				</span>
			</div>

			<div class="grid gap-4 sm:grid-cols-2">
				<label class="label">
					<span class="label-text text-xs font-medium">
						Facility <span class="text-error-600">*</span>
					</span>
					<select
						name="facility_id"
						bind:value={values.facility_id}
						class="select text-sm"
						aria-invalid={mergedErrors.facility_id?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.facility_id?.[0] ? 'receive-facility-error' : undefined}
					>
						<option value="">Select facility</option>
						{#each effectiveFacilities as facility (facility.id)}
							<option value={String(facility.id)}>{facility.name}</option>
						{/each}
					</select>
					{#if mergedErrors.facility_id?.[0]}
						<span id="receive-facility-error" class="text-xs text-error-600">
							{mergedErrors.facility_id[0]}
						</span>
					{/if}
				</label>

				<label class="label">
					<span class="label-text text-xs font-medium">
						Insurance <span class="text-error-600">*</span>
					</span>
					<select
						name="insurance_id"
						bind:value={values.insurance_id}
						class="select text-sm"
						aria-invalid={mergedErrors.insurance_id?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.insurance_id?.[0]
							? 'receive-insurance-error'
							: undefined}
					>
						<option value="">Select insurance</option>
						{#each effectiveInsurances as insurance (insurance.id)}
							<option value={String(insurance.id)}>{insurance.name}</option>
						{/each}
					</select>
					{#if mergedErrors.insurance_id?.[0]}
						<span id="receive-insurance-error" class="text-xs text-error-600">
							{mergedErrors.insurance_id[0]}
						</span>
					{/if}
				</label>
			</div>

			<div class="grid gap-4 sm:grid-cols-2">
				<label class="label">
					<span class="label-text text-xs font-medium">New authorization number</span>
					<input
						name="auth_number"
						type="text"
						bind:value={values.auth_number}
						placeholder="Leave blank if unavailable"
						class="input text-sm"
						aria-invalid={mergedErrors.auth_number?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.auth_number?.[0]
							? 'receive-auth-number-error'
							: undefined}
					/>
					{#if mergedErrors.auth_number?.[0]}
						<span id="receive-auth-number-error" class="text-xs text-error-600">
							{mergedErrors.auth_number[0]}
						</span>
					{/if}
				</label>

				<label class="label">
					<span class="label-text text-xs font-medium">Approved quantity</span>
					<input
						name="qty"
						type="text"
						inputmode="numeric"
						bind:value={values.qty}
						placeholder="Whole number (e.g., 36)"
						class="input text-sm"
						aria-invalid={mergedErrors.qty?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.qty?.[0] ? 'receive-qty-error' : undefined}
					/>
					{#if mergedErrors.qty?.[0]}
						<span id="receive-qty-error" class="text-xs text-error-600">{mergedErrors.qty[0]}</span>
					{/if}
				</label>
			</div>

			<div class="grid gap-4 sm:grid-cols-3">
				<label class="label">
					<span class="label-text text-xs font-medium">Start date</span>
					<input
						name="start_date"
						type="date"
						bind:value={values.start_date}
						class="input text-sm"
						aria-invalid={mergedErrors.start_date?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.start_date?.[0] ? 'receive-start-date-error' : undefined}
					/>
					{#if mergedErrors.start_date?.[0]}
						<span id="receive-start-date-error" class="text-xs text-error-600">
							{mergedErrors.start_date[0]}
						</span>
					{/if}
				</label>

				<label class="label">
					<span class="label-text text-xs font-medium">End date</span>
					<input
						name="end_date"
						type="date"
						bind:value={values.end_date}
						class="input text-sm"
						aria-invalid={mergedErrors.end_date?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.end_date?.[0] ? 'receive-end-date-error' : undefined}
					/>
					{#if mergedErrors.end_date?.[0]}
						<span id="receive-end-date-error" class="text-xs text-error-600">
							{mergedErrors.end_date[0]}
						</span>
					{/if}
				</label>

				<label class="label">
					<span class="label-text text-xs font-medium">Next renewal date</span>
					<input
						name="renew_on"
						type="date"
						bind:value={values.renew_on}
						class="input text-sm"
						aria-invalid={mergedErrors.renew_on?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.renew_on?.[0] ? 'receive-renew-on-error' : undefined}
					/>
					{#if mergedErrors.renew_on?.[0]}
						<span id="receive-renew-on-error" class="text-xs text-error-600">
							{mergedErrors.renew_on[0]}
						</span>
					{/if}
				</label>
			</div>

			<div class="grid gap-4 sm:grid-cols-2">
				<label class="label">
					<span class="label-text text-xs font-medium">Member ID</span>
					<input
						name="member_id"
						type="text"
						bind:value={values.member_id}
						class="input text-sm"
						aria-invalid={mergedErrors.member_id?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.member_id?.[0] ? 'receive-member-id-error' : undefined}
					/>
					{#if mergedErrors.member_id?.[0]}
						<span id="receive-member-id-error" class="text-xs text-error-600">
							{mergedErrors.member_id[0]}
						</span>
					{/if}
				</label>

				<label class="label">
					<span class="label-text text-xs font-medium">Request method</span>
					<select
						name="request_method"
						bind:value={values.request_method}
						class="select text-sm"
						aria-invalid={mergedErrors.request_method?.[0] ? 'true' : undefined}
						aria-describedby={mergedErrors.request_method?.[0]
							? 'receive-request-method-error'
							: undefined}
					>
						<option value="">Not specified</option>
						{#each REQUEST_METHODS as method (method)}
							<option value={method}>{method}</option>
						{/each}
					</select>
					{#if mergedErrors.request_method?.[0]}
						<span id="receive-request-method-error" class="text-xs text-error-600">
							{mergedErrors.request_method[0]}
						</span>
					{/if}
				</label>
			</div>

			<label class="label">
				<span class="label-text text-xs font-medium">Notes</span>
				<textarea
					name="notes"
					rows="3"
					bind:value={values.notes}
					class="textarea text-sm"
					use:knowledgeLinkAutocomplete={{ enabled: enableKnowledgeLinks }}
					aria-invalid={mergedErrors.notes?.[0] ? 'true' : undefined}
					aria-describedby={mergedErrors.notes?.[0] ? 'receive-notes-error' : undefined}
				></textarea>
				{#if mergedErrors.notes?.[0]}
					<span id="receive-notes-error" class="text-xs text-error-600">
						{mergedErrors.notes[0]}
					</span>
				{/if}
			</label>

			<div class="flex flex-wrap items-center justify-end gap-2 pt-2">
				{#if onCancel}
					<button type="button" onclick={onCancel} disabled={submitting} class="btn preset-tonal">
						Cancel
					</button>
				{/if}
				<button type="submit" disabled={submitting} class="btn preset-filled-primary-500">
					{submitting ? 'Saving...' : 'Save approval'}
				</button>
			</div>
		</form>
	</div>
</section>
