<script lang="ts">
	import { enhance } from '$app/forms';
	import { untrack } from 'svelte';
	import { REQUEST_METHODS, type FacilityRow, type RequestMethod } from '$lib/authorization/types';
	import type { PatientOption } from '$lib/server/db/patients';
	import { toastError, toastSuccess } from '$lib/toast';
	import { knowledgeLinkAutocomplete } from '$lib/components/ui/knowledgeLinkAutocomplete';
	import PatientPicker, { type PatientPickerSearchResponse } from './PatientPicker.svelte';

	export interface AuthorizationFormValues {
		patient_mode?: 'existing' | 'new';
		selected_patient?: PatientOption | null;
		new_patient?: {
			first_name: string;
			last_name: string;
			date_of_birth: string;
		};
		facility_id: string;
		insurance_id: string;
		auth_number: string;
		member_id: string;
		qty: string;
		start_date: string;
		end_date: string;
		renew_on: string;
		request_method: RequestMethod | '';
		notes: string;
	}

	export interface AuthorizationFormErrors {
		patient_id?: string[];
		new_patient?:
			| string[]
			| {
					first_name?: string[];
					last_name?: string[];
					date_of_birth?: string[];
			  };
		facility_id?: string[];
		insurance_id?: string[];
		auth_number?: string[];
		member_id?: string[];
		qty?: string[];
		start_date?: string[];
		end_date?: string[];
		renew_on?: string[];
		request_method?: string[];
		notes?: string[];
	}

	let {
		mode,
		action,
		facilities,
		insurances,
		facilitiesLoadFailed = false,
		insurancesLoadFailed = false,
		currentFacilityOption,
		currentInsuranceOption,
		canCreatePatient = false,
		canManageFacilities = false,
		enableKnowledgeLinks = true,
		authorizationId,
		expectedUpdatedAt,
		patientSummary,
		initialValues,
		errors: externalErrors = {},
		formError: externalFormError = null,
		cancelHref = '/authorizations',
		onCancel,
		onSuccess,
		onPatientSearch
	}: {
		mode: 'create' | 'edit';
		action: string;
		facilities: FacilityRow[];
		insurances: { id: number; name: string }[];
		facilitiesLoadFailed?: boolean;
		insurancesLoadFailed?: boolean;
		currentFacilityOption?: { id: number; name: string };
		currentInsuranceOption?: { id: number; name: string };
		canCreatePatient?: boolean;
		canManageFacilities?: boolean;
		enableKnowledgeLinks?: boolean;
		authorizationId?: number;
		expectedUpdatedAt?: string;
		patientSummary?: {
			id: number;
			first_name: string;
			last_name: string;
			is_active: boolean;
		};
		initialValues?: Partial<AuthorizationFormValues>;
		errors?: AuthorizationFormErrors;
		formError?: string | null;
		cancelHref?: string;
		onCancel?: () => void;
		onSuccess?: (message: string) => void;
		onPatientSearch?: (query: {
			first_name: string;
			last_name: string;
			date_of_birth: string;
		}) => Promise<PatientPickerSearchResponse>;
	} = $props();

	let patientMode = $state<'existing' | 'new'>('existing');
	let selectedPatient = $state<PatientOption | null>(null);
	let newPatient = $state({
		first_name: '',
		last_name: '',
		date_of_birth: ''
	});

	let facilityId = $state(untrack(() => initialValues?.facility_id ?? ''));
	let insuranceId = $state(untrack(() => initialValues?.insurance_id ?? ''));
	let authNumber = $state(untrack(() => initialValues?.auth_number ?? ''));
	let memberId = $state(untrack(() => initialValues?.member_id ?? ''));
	let qty = $state(untrack(() => initialValues?.qty ?? ''));
	let startDate = $state(untrack(() => initialValues?.start_date ?? ''));
	let endDate = $state(untrack(() => initialValues?.end_date ?? ''));
	let renewOn = $state(untrack(() => initialValues?.renew_on ?? ''));
	let requestMethod = $state<RequestMethod | ''>(
		untrack(() => initialValues?.request_method ?? '')
	);
	let notes = $state(untrack(() => initialValues?.notes ?? ''));

	let submitting = $state(false);
	let localErrors = $state<AuthorizationFormErrors>({});
	let localFormError = $state<string | null>(null);
	let initializedKey = $state<string | null>(null);

	$effect(() => {
		const key = `${mode}:${authorizationId ?? 'new'}:${expectedUpdatedAt ?? ''}`;
		if (initializedKey === key) return;
		initializedKey = key;

		patientMode = initialValues?.patient_mode ?? 'existing';
		selectedPatient = initialValues?.selected_patient ?? null;
		newPatient = {
			first_name: initialValues?.new_patient?.first_name ?? '',
			last_name: initialValues?.new_patient?.last_name ?? '',
			date_of_birth: initialValues?.new_patient?.date_of_birth ?? ''
		};
		facilityId = initialValues?.facility_id ?? '';
		insuranceId = initialValues?.insurance_id ?? '';
		authNumber = initialValues?.auth_number ?? '';
		memberId = initialValues?.member_id ?? '';
		qty = initialValues?.qty ?? '';
		startDate = initialValues?.start_date ?? '';
		endDate = initialValues?.end_date ?? '';
		renewOn = initialValues?.renew_on ?? '';
		requestMethod = initialValues?.request_method ?? '';
		notes = initialValues?.notes ?? '';
	});

	let mergedErrors = $derived<AuthorizationFormErrors>({
		...externalErrors,
		...localErrors
	});

	let activeFormError = $derived(localFormError ?? externalFormError);

	let pickerErrors = $derived.by(() => {
		const np = mergedErrors.new_patient;
		const nested = np && !Array.isArray(np) ? np : {};
		return {
			patient_id: mergedErrors.patient_id,
			new_patient: Array.isArray(np) ? np : undefined,
			first_name: nested.first_name,
			last_name: nested.last_name,
			date_of_birth: nested.date_of_birth
		};
	});

	let facilitiesEmpty = $derived(!facilitiesLoadFailed && facilities.length === 0);
	let effectiveFacilities = $derived.by(() => {
		if (
			currentFacilityOption &&
			!facilities.some((facility) => facility.id === currentFacilityOption.id)
		) {
			return [
				{
					id: currentFacilityOption.id,
					name: currentFacilityOption.name,
					created_at: '',
					updated_at: ''
				},
				...facilities
			];
		}
		return facilities;
	});
	let effectiveInsurances = $derived.by(() => {
		if (
			currentInsuranceOption &&
			!insurances.some((insurance) => insurance.id === currentInsuranceOption.id)
		) {
			return [currentInsuranceOption, ...insurances];
		}
		return insurances;
	});
	let submitLabel = $derived(
		submitting
			? mode === 'create'
				? 'Creating...'
				: 'Saving...'
			: mode === 'create'
				? 'Create authorization'
				: 'Save changes'
	);

	function extractServerErrors(data: Record<string, unknown> | undefined): AuthorizationFormErrors {
		const formKey = mode === 'create' ? 'form' : 'editForm';
		const sf = data?.[formKey] as { errors?: AuthorizationFormErrors } | undefined;
		return sf?.errors ?? {};
	}
</script>

<form
	method="POST"
	{action}
	novalidate
	use:enhance={({ cancel }) => {
		if (submitting) {
			cancel();
			return;
		}
		submitting = true;
		localErrors = {};
		localFormError = null;

		return async ({ result, update }) => {
			submitting = false;
			if (result.type === 'redirect') {
				toastSuccess('Authorization created.');
				await update();
			} else if (result.type === 'success') {
				const dataObj = result.data as Record<string, unknown> | undefined;
				const sf = dataObj?.editForm as { message?: string } | undefined;
				const msg =
					typeof sf?.message === 'string' ? sf.message : 'Authorization saved successfully.';
				toastSuccess(msg);
				onSuccess?.(msg);
				await update({ reset: false });
			} else if (result.type === 'failure') {
				const dataObj = result.data as Record<string, unknown> | undefined;
				localErrors = extractServerErrors(dataObj);
				const msg =
					typeof dataObj?.error === 'string'
						? dataObj.error
						: 'Please review the highlighted fields.';
				localFormError = msg;
				toastError(msg);
				await update({ reset: false });
			} else {
				localFormError = 'An unexpected error occurred while saving the authorization.';
				toastError(localFormError);
				await update({ reset: false });
			}
		};
	}}
	class="space-y-6"
>
	{#if mode === 'edit' && authorizationId !== undefined && expectedUpdatedAt}
		<input type="hidden" name="id" value={authorizationId} />
		<input type="hidden" name="expected_updated_at" value={expectedUpdatedAt} />
	{/if}

	<div
		class="rounded-base border border-surface-200 bg-surface-50 px-4 py-3 text-xs text-surface-600"
	>
		Only <strong>Patient</strong>, <strong>Facility</strong>, and <strong>Insurance</strong> are required
		to save. Enter both validity dates together, or leave both blank.
	</div>

	{#if activeFormError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			{activeFormError}
		</div>
	{/if}

	<!-- Section 1: Patient -->
	<section class="card border border-surface-200 bg-white p-5 shadow-sm">
		{#if mode === 'create'}
			<PatientPicker
				bind:mode={patientMode}
				bind:selectedPatient
				bind:newPatient
				{canCreatePatient}
				errors={pickerErrors}
				onSearch={onPatientSearch}
			/>
		{:else if patientSummary}
			<div class="space-y-1">
				<h3 class="text-sm font-semibold text-surface-900">Patient</h3>
				<div class="flex flex-wrap items-center gap-2">
					<p class="text-sm font-medium text-surface-800">
						{patientSummary.last_name}, {patientSummary.first_name}
					</p>
					{#if !patientSummary.is_active}
						<span
							class="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900"
						>
							Archived patient
						</span>
					{/if}
				</div>
				<p class="text-xs text-surface-500">
					Patient assignment is locked after creation to preserve approval history.
				</p>
			</div>
		{/if}
	</section>

	<!-- Section 2: Facility, insurance and member ID -->
	<section class="space-y-4 card border border-surface-200 bg-white p-5 shadow-sm">
		<h3 class="text-sm font-semibold text-surface-900">Facility, insurance, and member ID</h3>

		{#if facilitiesLoadFailed || insurancesLoadFailed}
			<div
				class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-3 text-sm text-amber-950"
				role="alert"
				data-testid="options-load-error-notice"
			>
				Unable to load the full {facilitiesLoadFailed && insurancesLoadFailed
					? 'facility and insurance'
					: facilitiesLoadFailed
						? 'facility'
						: 'insurance'} list right now. Refresh the page to pick a different option.
			</div>
		{:else if facilitiesEmpty}
			<div
				class="rounded-base border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
				role="status"
				data-testid="empty-facilities-notice"
			>
				<p class="font-medium">No dialysis facilities are configured yet.</p>
				<p class="mt-1 text-xs text-amber-900">
					Every authorization requires a managed facility before it can be saved.
					{#if canManageFacilities}
						<a
							href="/setting/admin/facilities"
							class="ml-1 font-semibold underline hover:text-amber-950"
						>
							Add a facility in Settings
						</a>
					{:else}
						Ask an administrator to add dialysis facilities in Settings.
					{/if}
				</p>
			</div>
		{/if}

		<div class="grid gap-4 md:grid-cols-3">
			<label class="label">
				<span class="label-text text-xs font-medium"
					>Facility <span class="text-error-600">*</span></span
				>
				<select
					name="facility_id"
					bind:value={facilityId}
					disabled={facilitiesEmpty}
					class="select text-sm"
					aria-invalid={mergedErrors.facility_id?.[0] ? 'true' : undefined}
				>
					<option value="">Select facility</option>
					{#each effectiveFacilities as facility (facility.id)}
						<option value={String(facility.id)}>{facility.name}</option>
					{/each}
				</select>
				{#if mergedErrors.facility_id?.[0]}
					<span class="text-xs text-error-600">{mergedErrors.facility_id[0]}</span>
				{/if}
			</label>

			<label class="label">
				<span class="label-text text-xs font-medium"
					>Insurance <span class="text-error-600">*</span></span
				>
				<select
					name="insurance_id"
					bind:value={insuranceId}
					class="select text-sm"
					aria-invalid={mergedErrors.insurance_id?.[0] ? 'true' : undefined}
				>
					<option value="">Select insurance</option>
					{#each effectiveInsurances as insurance (insurance.id)}
						<option value={String(insurance.id)}>{insurance.name}</option>
					{/each}
				</select>
				{#if mergedErrors.insurance_id?.[0]}
					<span class="text-xs text-error-600">{mergedErrors.insurance_id[0]}</span>
				{/if}
			</label>

			<label class="label">
				<span class="label-text text-xs font-medium">Member ID</span>
				<input
					name="member_id"
					type="text"
					bind:value={memberId}
					placeholder="Payer lookup ID (optional)"
					class="input text-sm"
					aria-invalid={mergedErrors.member_id?.[0] ? 'true' : undefined}
				/>
				{#if mergedErrors.member_id?.[0]}
					<span class="text-xs text-error-600">{mergedErrors.member_id[0]}</span>
				{/if}
			</label>
		</div>
	</section>

	<!-- Section 3: Authorization number and approved quantity -->
	<section class="space-y-4 card border border-surface-200 bg-white p-5 shadow-sm">
		<h3 class="text-sm font-semibold text-surface-900">
			Authorization number and approved quantity
		</h3>
		<div class="grid gap-4 md:grid-cols-2">
			<label class="label">
				<span class="label-text text-xs font-medium">Authorization number</span>
				<input
					name="auth_number"
					type="text"
					bind:value={authNumber}
					placeholder="Leave blank if unavailable"
					class="input text-sm"
					aria-invalid={mergedErrors.auth_number?.[0] ? 'true' : undefined}
				/>
				<span class="text-xs text-surface-500"> Preserves leading zeros and punctuation. </span>
				{#if mergedErrors.auth_number?.[0]}
					<span class="text-xs text-error-600">{mergedErrors.auth_number[0]}</span>
				{/if}
			</label>

			<label class="label">
				<span class="label-text text-xs font-medium">Approved quantity</span>
				<input
					name="qty"
					type="text"
					inputmode="numeric"
					bind:value={qty}
					placeholder="Whole number (e.g., 36)"
					class="input text-sm"
					aria-invalid={mergedErrors.qty?.[0] ? 'true' : undefined}
				/>
				<span class="text-xs text-surface-500">
					Optional positive whole number. Leave blank if not yet assigned.
				</span>
				{#if mergedErrors.qty?.[0]}
					<span class="text-xs text-error-600">{mergedErrors.qty[0]}</span>
				{/if}
			</label>
		</div>
	</section>

	<!-- Section 4: Start date, end date and renew-on date -->
	<section class="space-y-4 card border border-surface-200 bg-white p-5 shadow-sm">
		<h3 class="text-sm font-semibold text-surface-900">Start date, end date, and renew-on date</h3>
		<div class="grid gap-4 md:grid-cols-3">
			<div class="space-y-1">
				<label class="label">
					<span class="label-text text-xs font-medium">Start date</span>
					<input
						name="start_date"
						type="date"
						bind:value={startDate}
						class="input text-sm"
						aria-invalid={mergedErrors.start_date?.[0] ? 'true' : undefined}
					/>
				</label>
				{#if mergedErrors.start_date?.[0]}
					<p class="text-xs text-error-600">{mergedErrors.start_date[0]}</p>
				{/if}
			</div>

			<div class="space-y-1">
				<label class="label">
					<span class="label-text text-xs font-medium">End date</span>
					<input
						name="end_date"
						type="date"
						bind:value={endDate}
						class="input text-sm"
						aria-invalid={mergedErrors.end_date?.[0] ? 'true' : undefined}
					/>
				</label>
				{#if mergedErrors.end_date?.[0]}
					<p class="text-xs text-error-600">{mergedErrors.end_date[0]}</p>
				{/if}
			</div>

			<div class="space-y-1">
				<label class="label">
					<span class="label-text text-xs font-medium">Renew on</span>
					<input
						name="renew_on"
						type="date"
						bind:value={renewOn}
						class="input text-sm"
						aria-invalid={mergedErrors.renew_on?.[0] ? 'true' : undefined}
					/>
				</label>
				{#if mergedErrors.renew_on?.[0]}
					<p class="text-xs text-error-600">{mergedErrors.renew_on[0]}</p>
				{/if}
			</div>
		</div>
		<p class="text-xs text-surface-500">
			Start and end dates must both be entered or both left blank. Choose the manual renewal date
			according to the approval terms and expected patient usage.
		</p>
	</section>

	<!-- Section 5: Request method and notes -->
	<section class="space-y-4 card border border-surface-200 bg-white p-5 shadow-sm">
		<h3 class="text-sm font-semibold text-surface-900">Request method and notes</h3>
		<div class="grid gap-4 md:grid-cols-3">
			<label class="label">
				<span class="label-text text-xs font-medium">Request method</span>
				<select
					name="request_method"
					bind:value={requestMethod}
					class="select text-sm"
					aria-invalid={mergedErrors.request_method?.[0] ? 'true' : undefined}
				>
					<option value="">Not specified</option>
					{#each REQUEST_METHODS as method (method)}
						<option value={method}>{method}</option>
					{/each}
				</select>
				{#if mergedErrors.request_method?.[0]}
					<span class="text-xs text-error-600">{mergedErrors.request_method[0]}</span>
				{/if}
			</label>

			<label class="label md:col-span-2">
				<span class="label-text text-xs font-medium">Notes</span>
				<textarea
					name="notes"
					bind:value={notes}
					rows="3"
					placeholder="Optional approval or submission notes"
					class="textarea text-sm"
					use:knowledgeLinkAutocomplete={{ enabled: enableKnowledgeLinks }}
					aria-invalid={mergedErrors.notes?.[0] ? 'true' : undefined}
				></textarea>
				{#if mergedErrors.notes?.[0]}
					<span class="text-xs text-error-600">{mergedErrors.notes[0]}</span>
				{/if}
			</label>
		</div>
	</section>

	<div class="flex flex-wrap items-center justify-end gap-3">
		{#if onCancel}
			<button type="button" onclick={onCancel} disabled={submitting} class="btn preset-tonal">
				Cancel
			</button>
		{:else}
			<a href={cancelHref} class="btn preset-tonal">Cancel</a>
		{/if}
		<button
			type="submit"
			disabled={submitting || facilitiesEmpty}
			class="btn preset-filled-primary-500"
		>
			{submitLabel}
		</button>
	</div>
</form>
