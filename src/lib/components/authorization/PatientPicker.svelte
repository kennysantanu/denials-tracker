<script lang="ts">
	import { deserialize } from '$app/forms';
	import Search from '@lucide/svelte/icons/search';
	import UserPlus from '@lucide/svelte/icons/user-plus';
	import Check from '@lucide/svelte/icons/check';
	import type { PatientOption } from '$lib/server/db/patients';
	import { formatDate } from '$lib/utils';

	export interface PatientPickerSearchResponse {
		patients: PatientOption[];
		truncated: boolean;
		error?: string;
	}

	let {
		mode = $bindable<'existing' | 'new'>('existing'),
		selectedPatient = $bindable<PatientOption | null>(null),
		newPatient = $bindable<{
			first_name: string;
			last_name: string;
			date_of_birth: string;
		}>({
			first_name: '',
			last_name: '',
			date_of_birth: ''
		}),
		canCreatePatient = false,
		errors = {},
		findAction = '?/findPatient',
		onSearch
	}: {
		mode?: 'existing' | 'new';
		selectedPatient?: PatientOption | null;
		newPatient?: {
			first_name: string;
			last_name: string;
			date_of_birth: string;
		};
		canCreatePatient?: boolean;
		errors?: {
			patient_id?: string[];
			new_patient?: string[];
			first_name?: string[];
			last_name?: string[];
			date_of_birth?: string[];
		};
		findAction?: string;
		onSearch?: (query: {
			first_name: string;
			last_name: string;
			date_of_birth: string;
		}) => Promise<PatientPickerSearchResponse>;
	} = $props();

	let searchFirstName = $state('');
	let searchLastName = $state('');
	let searchDob = $state('');
	let searching = $state(false);
	let hasSearched = $state(false);
	let searchError = $state<string | null>(null);
	let results = $state<PatientOption[]>([]);
	let truncated = $state(false);

	function isMeaningfulSearch(query: {
		first_name: string;
		last_name: string;
		date_of_birth: string;
	}): boolean {
		return (
			query.date_of_birth.length > 0 ||
			query.first_name.length >= 2 ||
			query.last_name.length >= 2 ||
			(query.first_name.length >= 1 && query.last_name.length >= 1)
		);
	}

	async function runSearch() {
		if (searching) return;
		const query = {
			first_name: searchFirstName.trim(),
			last_name: searchLastName.trim(),
			date_of_birth: searchDob.trim()
		};
		if (!isMeaningfulSearch(query)) {
			searchError = 'Enter at least 2 characters of a name or a date of birth to search.';
			results = [];
			truncated = false;
			hasSearched = false;
			return;
		}

		searchError = null;
		searching = true;

		try {
			if (onSearch) {
				const res = await onSearch(query);
				if (res.error) {
					searchError = res.error;
					results = [];
					truncated = false;
					hasSearched = false;
				} else {
					results = res.patients;
					truncated = res.truncated;
					hasSearched = true;
				}
				return;
			}

			const body = new FormData();
			if (query.first_name) body.set('first_name', query.first_name);
			if (query.last_name) body.set('last_name', query.last_name);
			if (query.date_of_birth) body.set('date_of_birth', query.date_of_birth);

			const response = await fetch(findAction, {
				method: 'POST',
				body,
				headers: {
					accept: 'application/json'
				}
			});

			const text = await response.text();
			const actionResult = deserialize(text);

			if (actionResult.type === 'success' && actionResult.data) {
				const data = actionResult.data as {
					patients?: PatientOption[];
					truncated?: boolean;
				};
				results = Array.isArray(data.patients) ? data.patients : [];
				truncated = Boolean(data.truncated);
				hasSearched = true;
			} else if (actionResult.type === 'failure') {
				const data = actionResult.data as { error?: string } | undefined;
				searchError = data?.error ?? 'Enter a name or date of birth to search.';
				results = [];
				truncated = false;
				hasSearched = false;
			} else {
				searchError = 'Unable to search patients right now. Please try again.';
			}
		} catch {
			searchError = 'Unable to search patients right now. Please try again.';
		} finally {
			searching = false;
		}
	}

	function handleLookupKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			void runSearch();
		}
	}

	function selectPatientOption(patient: PatientOption) {
		selectedPatient = patient;
		mode = 'existing';
		searchError = null;
	}

	function clearSelection() {
		selectedPatient = null;
	}

	function switchToCreateNew() {
		mode = 'new';
		selectedPatient = null;
		searchError = null;
		if (!newPatient.first_name && searchFirstName.trim()) {
			newPatient.first_name = searchFirstName.trim();
		}
		if (!newPatient.last_name && searchLastName.trim()) {
			newPatient.last_name = searchLastName.trim();
		}
		if (!newPatient.date_of_birth && searchDob.trim()) {
			newPatient.date_of_birth = searchDob.trim();
		}
	}

	function switchToExisting() {
		mode = 'existing';
		searchError = null;
	}
</script>

<input type="hidden" name="patient_mode" value={mode} />
{#if mode === 'existing'}
	<input type="hidden" name="patient_id" value={selectedPatient?.id ?? ''} />
{/if}

<div class="space-y-4">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div>
			<h3 class="text-sm font-semibold text-surface-900">
				Patient <span class="text-error-600">*</span>
			</h3>
			<p class="text-xs text-surface-500">
				Search active patients by name or date of birth{canCreatePatient
					? ' to review possible matches before creating a new patient.'
					: '.'}
			</p>
		</div>

		{#if canCreatePatient && mode === 'new'}
			<button type="button" onclick={switchToExisting} class="btn preset-tonal btn-sm">
				Search existing patient
			</button>
		{/if}
	</div>

	{#if mode === 'existing'}
		{#if selectedPatient}
			<div
				class="flex flex-wrap items-center justify-between gap-3 rounded-base border border-primary-300 bg-primary-50/70 p-3"
				data-testid="selected-patient-summary"
			>
				<div class="flex items-center gap-2">
					<Check class="h-4 w-4 shrink-0 text-primary-700" aria-hidden="true" />
					<div>
						<p class="text-sm font-semibold text-surface-900">
							{selectedPatient.last_name}, {selectedPatient.first_name}
						</p>
						{#if selectedPatient.date_of_birth}
							<p class="text-xs text-surface-600">
								DOB: {formatDate(selectedPatient.date_of_birth)}
							</p>
						{/if}
					</div>
				</div>
				<button type="button" onclick={clearSelection} class="btn preset-tonal btn-sm">
					Change patient
				</button>
			</div>
		{:else}
			<div class="space-y-3 rounded-base border border-surface-200 bg-surface-50 p-3">
				<div class="grid gap-3 sm:grid-cols-3">
					<label class="label">
						<span class="label-text text-xs">First name</span>
						<input
							type="text"
							bind:value={searchFirstName}
							onkeydown={handleLookupKeydown}
							placeholder="First name"
							class="input bg-white text-sm"
						/>
					</label>
					<label class="label">
						<span class="label-text text-xs">Last name</span>
						<input
							type="text"
							bind:value={searchLastName}
							onkeydown={handleLookupKeydown}
							placeholder="Last name"
							class="input bg-white text-sm"
						/>
					</label>
					<label class="label">
						<span class="label-text text-xs">Date of birth</span>
						<input
							type="date"
							bind:value={searchDob}
							onkeydown={handleLookupKeydown}
							class="input bg-white text-sm"
						/>
					</label>
				</div>

				<div class="flex items-center gap-3">
					<button
						type="button"
						onclick={runSearch}
						disabled={searching}
						class="btn preset-filled-primary-500 btn-sm"
					>
						<Search class="h-4 w-4" aria-hidden="true" />
						<span>{searching ? 'Searching...' : 'Find patient'}</span>
					</button>
					{#if searchError}
						<p class="text-xs text-error-600" role="alert">{searchError}</p>
					{/if}
				</div>

				{#if hasSearched}
					{#if results.length === 0}
						<p class="text-xs text-surface-600">No active patients matched your search.</p>
					{:else}
						<ul class="space-y-1.5" aria-label="Matching active patients">
							{#each results as option (option.id)}
								<li>
									<button
										type="button"
										onclick={() => selectPatientOption(option)}
										class="flex w-full items-center justify-between rounded-base border border-surface-200 bg-white px-3 py-2 text-left text-sm transition-colors hover:border-primary-400 hover:bg-primary-50/40"
									>
										<span class="font-medium text-surface-900">
											{option.last_name}, {option.first_name}
										</span>
										<span class="text-xs text-surface-500">
											{option.date_of_birth ? `DOB ${formatDate(option.date_of_birth)}` : 'No DOB'}
										</span>
									</button>
								</li>
							{/each}
						</ul>
						{#if truncated}
							<p class="text-xs text-surface-500">
								Showing first {results.length} matches. Add more search details to narrow results.
							</p>
						{/if}
					{/if}

					{#if canCreatePatient}
						<div
							class="flex flex-wrap items-center justify-between gap-2 border-t border-surface-200 pt-2.5"
							data-testid="create-patient-offer"
						>
							<p class="text-xs text-surface-600">
								{results.length > 0
									? 'Confirm none of the matches above is the right patient before creating a new record.'
									: 'You can refine your search or create a new patient inline.'}
							</p>
							<button
								type="button"
								onclick={switchToCreateNew}
								class="btn preset-tonal-primary btn-sm"
							>
								<UserPlus class="h-4 w-4" aria-hidden="true" />
								<span>Create patient</span>
							</button>
						</div>
					{/if}
				{/if}
			</div>
		{/if}

		{#if errors.patient_id?.[0]}
			<p class="text-xs text-error-600" role="alert">{errors.patient_id[0]}</p>
		{/if}
	{:else}
		<div
			class="space-y-3 rounded-base border border-primary-200 bg-primary-50/30 p-4"
			data-testid="inline-create-patient-section"
		>
			<p class="text-xs font-medium text-primary-900">
				New patient details (saved together with this authorization)
			</p>
			<div class="grid gap-3 sm:grid-cols-3">
				<label class="label">
					<span class="label-text text-xs">First name <span class="text-error-600">*</span></span>
					<input
						name="new_patient.first_name"
						type="text"
						bind:value={newPatient.first_name}
						class="input bg-white text-sm"
						aria-invalid={errors.first_name?.[0] ? 'true' : undefined}
					/>
					{#if errors.first_name?.[0]}
						<span class="text-xs text-error-600">{errors.first_name[0]}</span>
					{/if}
				</label>

				<label class="label">
					<span class="label-text text-xs">Last name <span class="text-error-600">*</span></span>
					<input
						name="new_patient.last_name"
						type="text"
						bind:value={newPatient.last_name}
						class="input bg-white text-sm"
						aria-invalid={errors.last_name?.[0] ? 'true' : undefined}
					/>
					{#if errors.last_name?.[0]}
						<span class="text-xs text-error-600">{errors.last_name[0]}</span>
					{/if}
				</label>

				<label class="label">
					<span class="label-text text-xs">Date of birth <span class="text-error-600">*</span></span
					>
					<input
						name="new_patient.date_of_birth"
						type="date"
						bind:value={newPatient.date_of_birth}
						class="input bg-white text-sm"
						aria-invalid={errors.date_of_birth?.[0] ? 'true' : undefined}
					/>
					{#if errors.date_of_birth?.[0]}
						<span class="text-xs text-error-600">{errors.date_of_birth[0]}</span>
					{/if}
				</label>
			</div>

			{#if errors.new_patient?.[0]}
				<p class="text-xs text-error-600" role="alert">{errors.new_patient[0]}</p>
			{/if}
		</div>
	{/if}
</div>
