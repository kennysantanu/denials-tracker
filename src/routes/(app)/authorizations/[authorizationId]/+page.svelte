<script lang="ts">
	import { enhance } from '$app/forms';
	import { afterNavigate, invalidateAll, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import AlertTriangle from '@lucide/svelte/icons/alert-triangle';
	import {
		canManageFacilities,
		canReceiveRenewal,
		canRecordRenewalApproval,
		canUpdateAuthorization
	} from '$lib/authorization/permissions';
	import AuthorizationActions from '$lib/components/authorization/AuthorizationActions.svelte';
	import AuthorizationForm, {
		type AuthorizationFormErrors,
		type AuthorizationFormValues
	} from '$lib/components/authorization/AuthorizationForm.svelte';
	import AuthorizationHistory from '$lib/components/authorization/AuthorizationHistory.svelte';
	import AuthorizationStatusBadge from '$lib/components/authorization/AuthorizationStatusBadge.svelte';
	import ReceiveRenewalForm, {
		type ReceiveRenewalErrors,
		type ReceiveRenewalValues
	} from '$lib/components/authorization/ReceiveRenewalForm.svelte';
	import { toastError, toastSuccess } from '$lib/toast';
	import { formatDate } from '$lib/utils';
	import { renderPlainTextWithKnowledgeLinks } from '$lib/renderNoteMarkdown';
	import { knowledgeLinkAutocomplete } from '$lib/components/ui/knowledgeLinkAutocomplete';

	type CorrectionErrors = {
		auth_number?: string[];
		member_id?: string[];
		notes?: string[];
		confirm_correction?: string[];
	};

	let { data, form } = $props();

	let effectivePermissions = $derived(
		(page.data as { effectivePermissions?: Record<string, boolean> }).effectivePermissions ?? {}
	);
	let canUpdate = $derived(canUpdateAuthorization(effectivePermissions));
	let canReceive = $derived(
		canReceiveRenewal(effectivePermissions) && canRecordRenewalApproval(data.authorization)
	);
	let canManageFacs = $derived(canManageFacilities(effectivePermissions));
	let canReadKnowledge = $derived(
		effectivePermissions['knowledge.read'] === true ||
			effectivePermissions['break_glass.admin'] === true
	);
	let renderedAuthorizationNotes = $derived(
		data.authorization.notes
			? renderPlainTextWithKnowledgeLinks(data.authorization.notes, data.knowledgeLinks)
			: ''
	);

	let isEditing = $state(
		untrack(() => data.initialMode === 'edit' || data.initialMode === 'correct')
	);
	let isReceiving = $state(untrack(() => data.initialMode === 'receive'));
	let approvalMessage = $state<string | null>(null);
	let serverReceipt = $derived(
		form && 'success' in form && form.success && form.action === 'receive' ? form.message : null
	);

	let correctionForm = $derived(
		(
			form as {
				correctForm?: {
					data?: {
						auth_number?: string | null;
						member_id?: string | null;
						notes?: string | null;
						confirm_correction?: boolean;
					};
					errors?: CorrectionErrors;
				};
			} | null
		)?.correctForm
	);
	function correctionValues() {
		const submitted = correctionForm?.data;
		return submitted ?? data.authorization;
	}
	let initializedForRecord = $state(
		untrack(() => `${data.authorization.id}:${data.authorization.updated_at}`)
	);
	let consumedInitialModeForId = $state(untrack(() => data.authorization.id));

	// Restricted historical correction form state
	let corrAuthNumber = $state(untrack(() => correctionValues().auth_number ?? ''));
	let corrMemberId = $state(untrack(() => correctionValues().member_id ?? ''));
	let corrNotes = $state(untrack(() => correctionValues().notes ?? ''));
	let corrConfirm = $state(untrack(() => correctionForm?.data?.confirm_correction ?? false));
	let corrSubmitting = $state(false);
	let corrErrors = $state<CorrectionErrors>(untrack(() => correctionForm?.errors ?? {}));
	let corrFormError = $state<string | null>(
		untrack(() => (correctionForm ? ((form as { error?: string })?.error ?? null) : null))
	);

	let actionError = $state<string | null>(null);
	let actionConflict = $state(false);

	function stripModeQueryParam() {
		const url = untrack(() => new URL(page.url));
		if (!url.searchParams.has('mode')) return;
		url.searchParams.delete('mode');
		replaceState(
			url,
			untrack(() => page.state)
		);
	}

	afterNavigate(() => {
		stripModeQueryParam();
	});

	$effect(() => {
		const auth = data.authorization;
		const key = `${auth.id}:${auth.updated_at}`;
		if (initializedForRecord === key) return;
		initializedForRecord = key;

		corrAuthNumber = auth.auth_number ?? '';
		corrMemberId = auth.member_id ?? '';
		corrNotes = auth.notes ?? '';
		corrConfirm = false;
		corrErrors = {};
		corrFormError = null;

		if (consumedInitialModeForId !== auth.id) {
			consumedInitialModeForId = auth.id;
			isEditing = false;
			isReceiving = false;
			if (
				canUpdate &&
				((data.initialMode === 'edit' && !auth.is_closed) ||
					(data.initialMode === 'correct' && auth.is_closed))
			) {
				isEditing = true;
			} else if (canReceive && data.initialMode === 'receive') {
				isReceiving = true;
			}
		}
	});

	let serverEditForm = $derived(
		(
			form as {
				editForm?: {
					data?: ReceiveRenewalValues;
					errors?: AuthorizationFormErrors;
				};
			} | null
		)?.editForm
	);
	let serverReceiveValues = $derived(
		(form as { receiveForm?: { data?: ReceiveRenewalValues } } | null)?.receiveForm?.data
	);
	let serverEditError = $derived(
		serverEditForm && typeof (form as { error?: string } | null)?.error === 'string'
			? (form as { error: string }).error
			: null
	);
	let editInitialValues = $derived<AuthorizationFormValues>(
		serverEditForm?.data
			? {
					facility_id: String(serverEditForm.data.facility_id ?? ''),
					insurance_id: String(serverEditForm.data.insurance_id ?? ''),
					auth_number: String(serverEditForm.data.auth_number ?? ''),
					member_id: String(serverEditForm.data.member_id ?? ''),
					qty: String(serverEditForm.data.qty ?? ''),
					start_date: String(serverEditForm.data.start_date ?? ''),
					end_date: String(serverEditForm.data.end_date ?? ''),
					renew_on: String(serverEditForm.data.renew_on ?? ''),
					request_method: (serverEditForm.data.request_method ??
						'') as AuthorizationFormValues['request_method'],
					notes: String(serverEditForm.data.notes ?? '')
				}
			: {
					facility_id: String(data.authorization.facility_id),
					insurance_id: String(data.authorization.insurance_id),
					auth_number: data.authorization.auth_number ?? '',
					member_id: data.authorization.member_id ?? '',
					qty: data.authorization.qty !== null ? String(data.authorization.qty) : '',
					start_date: data.authorization.start_date ?? '',
					end_date: data.authorization.end_date ?? '',
					renew_on: data.authorization.renew_on ?? '',
					request_method: data.authorization.request_method ?? ('' as const),
					notes: data.authorization.notes ?? ''
				}
	);

	let serverReceiveErrors = $derived(
		((form as { receiveForm?: { errors?: ReceiveRenewalErrors } } | null)?.receiveForm?.errors ??
			{}) as ReceiveRenewalErrors
	);
	let serverReceiveFormError = $derived(
		(form as { receiveForm?: unknown; error?: unknown } | null)?.receiveForm &&
			typeof (form as { error?: unknown } | null)?.error === 'string'
			? (form as { error: string }).error
			: null
	);
	let serverReceiveFormCode = $derived(
		(form as { receiveForm?: unknown; code?: unknown } | null)?.receiveForm &&
			typeof (form as { code?: unknown } | null)?.code === 'string'
			? (form as { code: string }).code
			: null
	);

	let backLabel = $derived(
		data.returnTo.startsWith('/authorizations/renewals')
			? 'Back to Renewals'
			: 'Back to Authorizations'
	);

	function formAction(
		action: 'receive' | 'update' | 'correct',
		mode: 'receive' | 'edit' | 'correct'
	) {
		const params = new URLSearchParams({ mode });
		if (data.returnTo !== '/authorizations') params.set('returnTo', data.returnTo);
		return `?/${action}&${params.toString()}`;
	}

	function openEditOrCorrect() {
		approvalMessage = null;
		actionError = null;
		actionConflict = false;
		isReceiving = false;
		corrAuthNumber = data.authorization.auth_number ?? '';
		corrMemberId = data.authorization.member_id ?? '';
		corrNotes = data.authorization.notes ?? '';
		corrConfirm = false;
		corrErrors = {};
		corrFormError = null;
		isEditing = true;
	}

	function openReceiveRenewal() {
		approvalMessage = null;
		actionError = null;
		actionConflict = false;
		isEditing = false;
		isReceiving = true;
	}

	function cancelEdit() {
		isEditing = false;
		corrErrors = {};
		corrFormError = null;
		stripModeQueryParam();
	}

	function cancelReceive() {
		isReceiving = false;
		stripModeQueryParam();
	}

	async function handleEditSuccess() {
		isEditing = false;
		stripModeQueryParam();
		await invalidateAll();
	}

	async function handleReceiveSuccess(message: string) {
		cancelReceive();
		approvalMessage = message;
		await invalidateAll();
	}

	function handleActionSuccess() {
		actionError = null;
		actionConflict = false;
		isEditing = false;
		isReceiving = false;
	}

	function handleActionError(msg: string, code?: string) {
		actionError = msg;
		actionConflict = code === 'stale_record' || code === 'already_received';
	}

	async function refreshRecord() {
		actionError = null;
		actionConflict = false;
		isEditing = false;
		isReceiving = false;
		await invalidateAll();
	}

	function formatTimestamp(ts: string | null): string {
		if (!ts) return '—';
		const d = new Date(ts);
		if (Number.isNaN(d.getTime())) return ts;
		return d.toLocaleString('en-US', {
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit'
		});
	}
</script>

<svelte:head>
	<title>
		{data.authorization.patient_last_name}, {data.authorization.patient_first_name} — Authorization |
		Denials Tracker
	</title>
</svelte:head>

<div class="mx-auto w-full max-w-5xl space-y-6">
	<div class="space-y-3">
		<a
			href={data.returnTo}
			class="inline-flex items-center gap-1.5 text-sm font-medium text-surface-600 hover:text-primary-700 hover:underline"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" />
			<span>{backLabel}</span>
		</a>

		{#if !data.authorization.patient_is_active}
			<div
				class="flex items-start gap-3 rounded-base border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
				role="status"
				data-testid="archived-patient-warning"
			>
				<AlertTriangle class="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
				<div>
					<p class="font-semibold">Archived patient</p>
					<p class="mt-0.5 text-xs text-amber-900">
						Restore this patient in Settings to reopen closed authorizations or record approval.
					</p>
				</div>
			</div>
		{/if}

		<header class="flex flex-wrap items-start justify-between gap-4">
			<div class="space-y-2">
				<h1 class="text-2xl font-bold tracking-tight text-surface-900">
					{data.authorization.patient_last_name}, {data.authorization.patient_first_name}
				</h1>
				<AuthorizationStatusBadge
					status={data.authorization.status}
					startsInFuture={data.authorization.starts_in_future}
					startDate={data.authorization.start_date}
				/>
			</div>

			<AuthorizationActions
				authorization={data.authorization}
				{effectivePermissions}
				variant="detail"
				returnTo={data.returnTo}
				onEdit={openEditOrCorrect}
				onReceive={openReceiveRenewal}
				onActionSuccess={handleActionSuccess}
				onActionError={handleActionError}
			/>
		</header>
	</div>

	{#if approvalMessage || serverReceipt}
		<p
			class="rounded-base border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950"
			role="status"
		>
			{approvalMessage ?? serverReceipt}
		</p>
	{/if}

	{#if data.optionsLoadError}
		<div
			class="rounded-base border-l-4 border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"
			role="alert"
			data-testid="detail-options-load-error"
		>
			{data.optionsLoadError}
		</div>
	{/if}

	{#if actionError}
		<div
			class="flex flex-wrap items-center justify-between gap-3 rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			<span>{actionError}</span>
			{#if actionConflict}
				<button type="button" onclick={refreshRecord} class="btn preset-tonal-error btn-sm">
					Refresh record
				</button>
			{/if}
		</div>
	{/if}

	{#if isReceiving && canReceive}
		<ReceiveRenewalForm
			authorization={data.authorization}
			facilities={data.facilities}
			insurances={data.insurances}
			facilitiesLoadFailed={data.facilitiesLoadFailed}
			insurancesLoadFailed={data.insurancesLoadFailed}
			enableKnowledgeLinks={canReadKnowledge}
			action={formAction('receive', 'receive')}
			initialValues={serverReceiveValues}
			errors={serverReceiveErrors}
			formError={serverReceiveFormError}
			formErrorCode={serverReceiveFormCode}
			onCancel={cancelReceive}
			onSuccess={handleReceiveSuccess}
		/>
	{:else if isEditing && canUpdate && !data.authorization.is_closed}
		<div class="space-y-3" data-testid="open-edit-section">
			<h2 class="text-lg font-semibold text-surface-900">Edit authorization</h2>
			<AuthorizationForm
				mode="edit"
				action={formAction('update', 'edit')}
				facilities={data.facilities}
				insurances={data.insurances}
				facilitiesLoadFailed={data.facilitiesLoadFailed}
				insurancesLoadFailed={data.insurancesLoadFailed}
				currentFacilityOption={{
					id: data.authorization.facility_id,
					name: data.authorization.facility_name
				}}
				currentInsuranceOption={{
					id: data.authorization.insurance_id,
					name: data.authorization.insurance_name
				}}
				canManageFacilities={canManageFacs}
				enableKnowledgeLinks={canReadKnowledge}
				authorizationId={data.authorization.id}
				expectedUpdatedAt={data.authorization.updated_at}
				patientSummary={{
					id: data.authorization.patient_id,
					first_name: data.authorization.patient_first_name,
					last_name: data.authorization.patient_last_name,
					is_active: data.authorization.patient_is_active
				}}
				initialValues={editInitialValues}
				errors={serverEditForm?.errors}
				formError={serverEditError}
				onCancel={cancelEdit}
				onSuccess={handleEditSuccess}
			/>
		</div>
	{:else if isEditing && canUpdate && data.authorization.is_closed}
		<section
			class="space-y-4 card border border-surface-200 bg-white p-5 shadow-sm"
			data-testid="historical-correction-section"
		>
			<div>
				<h2 class="text-lg font-semibold text-surface-900">Correct historical details</h2>
				<p class="mt-1 text-sm text-surface-600">
					You can correct the authorization number, member ID, and notes for this closed
					authorization.
				</p>
			</div>

			{#if corrFormError}
				<div
					class="rounded-base border-l-4 border-error-500 bg-error-50 p-3 text-sm text-error-700"
					role="alert"
				>
					{corrFormError}
				</div>
			{/if}

			<form
				method="POST"
				action={formAction('correct', 'correct')}
				novalidate
				use:enhance={({ cancel }) => {
					if (corrSubmitting) {
						cancel();
						return;
					}
					corrSubmitting = true;
					corrErrors = {};
					corrFormError = null;
					return async ({ result, update }) => {
						corrSubmitting = false;
						if (result.type === 'success') {
							toastSuccess('Historical authorization details updated.');
							isEditing = false;
							stripModeQueryParam();
							await invalidateAll();
						} else if (result.type === 'failure') {
							const dataObj = result.data as Record<string, unknown> | undefined;
							const sf = dataObj?.correctForm as { errors?: CorrectionErrors } | undefined;
							corrErrors = sf?.errors ?? {};
							const msg =
								typeof dataObj?.error === 'string'
									? dataObj.error
									: 'Please review the highlighted correction fields.';
							corrFormError = msg;
							toastError(msg);
							await update({ reset: false });
						} else {
							corrFormError = 'An unexpected error occurred while saving corrections.';
							toastError(corrFormError);
							await update({ reset: false });
						}
					};
				}}
				class="space-y-4"
			>
				<input type="hidden" name="id" value={data.authorization.id} />
				<input type="hidden" name="expected_updated_at" value={data.authorization.updated_at} />

				<div class="grid gap-4 md:grid-cols-2">
					<label class="label">
						<span class="label-text text-xs font-medium">Authorization number</span>
						<input
							name="auth_number"
							type="text"
							bind:value={corrAuthNumber}
							class="input text-sm"
							aria-invalid={corrErrors.auth_number?.[0] ? 'true' : undefined}
						/>
						{#if corrErrors.auth_number?.[0]}
							<span class="text-xs text-error-600" role="alert">{corrErrors.auth_number[0]}</span>
						{/if}
					</label>

					<label class="label">
						<span class="label-text text-xs font-medium">Member ID</span>
						<input
							name="member_id"
							type="text"
							bind:value={corrMemberId}
							class="input text-sm"
							aria-invalid={corrErrors.member_id?.[0] ? 'true' : undefined}
						/>
						{#if corrErrors.member_id?.[0]}
							<span class="text-xs text-error-600">{corrErrors.member_id[0]}</span>
						{/if}
					</label>
				</div>

				<label class="label">
					<span class="label-text text-xs font-medium">Notes</span>
					<textarea
						name="notes"
						rows="3"
						bind:value={corrNotes}
						class="textarea text-sm"
						use:knowledgeLinkAutocomplete={{ enabled: canReadKnowledge }}
						aria-invalid={corrErrors.notes?.[0] ? 'true' : undefined}
					></textarea>
					{#if corrErrors.notes?.[0]}
						<span class="text-xs text-error-600">{corrErrors.notes[0]}</span>
					{/if}
				</label>

				<div class="space-y-1">
					<label class="flex items-start gap-2 text-sm text-surface-800">
						<input
							type="checkbox"
							name="confirm_correction"
							value="true"
							bind:checked={corrConfirm}
							class="mt-0.5 checkbox"
						/>
						<span>
							I confirm this historical correction updates only reference details and preserves the
							record's lifecycle state.
						</span>
					</label>
					{#if corrErrors.confirm_correction?.[0]}
						<p class="text-xs text-error-600" role="alert">
							{corrErrors.confirm_correction[0]}
						</p>
					{/if}
				</div>

				<div class="flex justify-end gap-2">
					<button
						type="button"
						onclick={cancelEdit}
						disabled={corrSubmitting}
						class="btn preset-tonal btn-sm"
					>
						Cancel
					</button>
					<button
						type="submit"
						disabled={corrSubmitting}
						class="btn preset-filled-primary-500 btn-sm"
					>
						{corrSubmitting ? 'Saving...' : 'Save correction'}
					</button>
				</div>
			</form>
		</section>
	{/if}

	<!-- Authorization details summary card -->
	<section
		class="card border border-surface-200 bg-white p-6 shadow-sm"
		aria-label="Authorization details"
	>
		<dl class="grid gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">
					Authorization number
				</dt>
				<dd class="mt-1 font-mono text-sm font-semibold break-all text-surface-900">
					{data.authorization.auth_number ?? 'Authorization number not set'}
				</dd>
			</div>

			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Facility</dt>
				<dd class="mt-1 text-sm font-medium break-words text-surface-900">
					{data.authorization.facility_name}
				</dd>
			</div>

			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Insurance</dt>
				<dd class="mt-1 text-sm font-medium break-words text-surface-900">
					{data.authorization.insurance_name}
				</dd>
			</div>

			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Member ID</dt>
				<dd class="mt-1 font-mono text-sm break-all text-surface-900">
					{data.authorization.member_id ?? '—'}
				</dd>
			</div>

			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">
					Approved quantity
				</dt>
				<dd class="mt-1 text-sm font-medium text-surface-900 tabular-nums">
					{data.authorization.qty ?? '—'}
				</dd>
			</div>

			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Request method</dt>
				<dd class="mt-1 text-sm text-surface-900">
					{data.authorization.request_method ?? '—'}
				</dd>
			</div>

			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Validity dates</dt>
				<dd class="mt-1 text-sm font-medium text-surface-900">
					{#if data.authorization.start_date && data.authorization.end_date}
						{formatDate(data.authorization.start_date)} – {formatDate(data.authorization.end_date)}
					{:else}
						<span class="font-normal text-surface-500">Not set</span>
					{/if}
				</dd>
			</div>

			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">
					Manual renewal date
				</dt>
				<dd
					class="mt-1 text-sm font-medium {data.authorization.is_overdue
						? 'text-red-700'
						: 'text-surface-900'}"
				>
					{#if data.authorization.renew_on}
						{formatDate(data.authorization.renew_on)}
					{:else}
						<span class="font-normal text-surface-500">Not set</span>
					{/if}
				</dd>
			</div>

			<div>
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">
					Renewal lifecycle
				</dt>
				<dd class="mt-1 space-y-0.5 text-xs text-surface-700">
					<div>Requested: {formatTimestamp(data.authorization.renewal_requested_at)}</div>
					<div>Received: {formatTimestamp(data.authorization.renewal_received_at)}</div>
				</dd>
			</div>

			<div class="sm:col-span-2 lg:col-span-3">
				<dt class="text-xs font-medium tracking-wide text-surface-500 uppercase">Notes</dt>
				<dd
					class="mt-1 rounded-base border border-surface-100 bg-surface-50 p-3 text-sm text-surface-800"
				>
					{#if data.authorization.notes}
						<div
							data-testid="authorization-notes"
							class="whitespace-pre-wrap break-words [&_a.knowledge-link]:font-medium [&_a.knowledge-link]:text-primary-700 [&_a.knowledge-link]:underline [&_a.knowledge-link]:hover:text-primary-800"
						>{@html renderedAuthorizationNotes}</div>
					{:else}
						No notes recorded.
					{/if}
				</dd>
			</div>
		</dl>
	</section>

	<AuthorizationHistory
		current={data.authorization}
		history={data.history}
		historyTotal={data.historyTotal}
		returnTo={data.returnTo}
	/>
</div>
