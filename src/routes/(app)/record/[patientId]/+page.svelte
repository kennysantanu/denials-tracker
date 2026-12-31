<script lang="ts">
	import type { Database } from '$lib/supabase';
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { toastSuccess, toastError } from '$lib/toast';
	import { formatDate } from '$lib/utils';
	import { renderNoteMarkdown } from '$lib/renderNoteMarkdown';
	import DenialCard from '$lib/components/denial/DenialCard.svelte';
	import CloseDenialAsPaidModal from '$lib/components/denial/CloseDenialAsPaidModal.svelte';
	import ReopenDenialModal from '$lib/components/denial/ReopenDenialModal.svelte';
	import {
		InsuranceCombobox,
		LabelPillSelect,
		NoteEditor,
		MultiSelectDropdown
	} from '$lib/components/ui';
	import { updateChatContext } from '$lib/stores/chatContext.svelte';
	import type { SecondaryQueryName } from '$lib/recordPageLoad';
	import { Menu } from '@skeletonlabs/skeleton-svelte';
	import X from '@lucide/svelte/icons/x';
	import Plus from '@lucide/svelte/icons/plus';
	import Loader2 from '@lucide/svelte/icons/loader-2';
	import Pencil from '@lucide/svelte/icons/pencil';
	import ExternalLink from '@lucide/svelte/icons/external-link';

	let { data } = $props();

	let openDenials = $derived(
		data.denials.filter((d: (typeof data.denials)[number]) => !d.is_closed)
	);
	let closedDenials = $derived(
		data.denials.filter((d: (typeof data.denials)[number]) => d.is_closed)
	);

	let showClosed = $state(false);
	let showNewDenialForm = $state(false);
	let creatingDenial = $state(false);
	let newDenialFollowUpDate = $state('');

	type DenialRow = Database['public']['Tables']['denials']['Row'];
	let closingDenial = $state<DenialRow | null>(null);
	let closeTriggerEl = $state<HTMLElement | null>(null);
	let reopeningDenial = $state<DenialRow | null>(null);
	let reopenTriggerEl = $state<HTMLElement | null>(null);
	let lastInputWasPointer = false;

	function notePointerInput() {
		lastInputWasPointer = true;
	}

	function noteKeyboardInput(event: KeyboardEvent) {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		lastInputWasPointer = false;
	}

	function focusClosedDenialCard(element: HTMLElement) {
		// This TypeScript DOM lib does not declare FocusOptions.focusVisible yet.
		const options: FocusOptions & { focusVisible?: boolean } = {
			focusVisible: !lastInputWasPointer
		};
		element.focus(options);
	}

	function openCloseAsPaidModal(denial: DenialRow, trigger?: HTMLElement | null) {
		closingDenial = denial;
		closeTriggerEl = trigger ?? null;
	}

	function dismissCloseAsPaidModal() {
		const trigger = closeTriggerEl;
		closingDenial = null;
		closeTriggerEl = null;
		if (trigger?.isConnected) {
			trigger.focus();
		}
	}

	async function handleCloseAsPaidSuccess(denialId: number) {
		closingDenial = null;
		closeTriggerEl = null;
		showClosed = true;
		await invalidateAll();
		await tick();
		const closedElement = document.querySelector<HTMLElement>(`[data-denial-id="${denialId}"]`);
		if (closedElement) focusClosedDenialCard(closedElement);
	}

	function openReopenModal(denial: DenialRow, trigger?: HTMLElement | null) {
		reopeningDenial = denial;
		reopenTriggerEl = trigger ?? null;
	}

	function dismissReopenModal() {
		const trigger = reopenTriggerEl;
		reopeningDenial = null;
		reopenTriggerEl = null;
		if (trigger?.isConnected) {
			trigger.focus();
		}
	}

	async function handleReopenSuccess(denialId: number) {
		reopeningDenial = null;
		reopenTriggerEl = null;
		await invalidateAll();
		await tick();
		const reopenedElement = document.querySelector<HTMLElement>(`[data-denial-id="${denialId}"]`);
		if (reopenedElement) focusClosedDenialCard(reopenedElement);
	}

	function dateFromToday(days: number): string {
		const d = new Date();
		d.setDate(d.getDate() + days);
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	}
	function hasEffectivePermission(permission: string): boolean {
		return (
			data.effectivePermissions[permission] === true ||
			data.effectivePermissions['break_glass.admin'] === true
		);
	}

	let canReadPatient = $derived(hasEffectivePermission('patient.read'));
	let canUpdatePatient = $derived(hasEffectivePermission('patient.update'));
	let canUploadFile = $derived(hasEffectivePermission('file.upload'));
	let canDeleteFile = $derived(hasEffectivePermission('file.delete'));
	let canReadKnowledge = $derived(
		hasEffectivePermission('knowledge.read') || !('knowledge.read' in data.effectivePermissions)
	);
	let knowledgeLinks = $derived(data.knowledgeLinks ?? {});
	let savedOfficeAllyPid = $derived(data.patient.oa_pid?.trim() || null);
	let officeAllyUrl = $derived(
		savedOfficeAllyPid
			? `https://pm.officeally.com/pm/ManagePatients/EditPatient.aspx?Tab=P&PageAction=edit&PID=${encodeURIComponent(savedOfficeAllyPid)}`
			: null
	);
	let showOfficeAllyLink = $derived(canReadPatient && officeAllyUrl !== null);
	let showPatientMenu = $derived(canUpdatePatient || showOfficeAllyLink);

	let editingPatient = $state(false);
	let savingPatient = $state(false);
	let editFirstName = $state('');
	let editLastName = $state('');
	let editDateOfBirth = $state('');
	let editOaPid = $state('');
	let noteText = $state('');
	$effect(() => {
		if (!editingPatient) {
			editFirstName = data.patient.first_name ?? '';
			editLastName = data.patient.last_name ?? '';
			editDateOfBirth = data.patient.date_of_birth ?? '';
			editOaPid = data.patient.oa_pid ?? '';
			noteText = data.patient.note ?? '';
		}
	});
	function startEditingPatient() {
		if (editingPatient) return;
		editFirstName = data.patient.first_name ?? '';
		editLastName = data.patient.last_name ?? '';
		editDateOfBirth = data.patient.date_of_birth ?? '';
		editOaPid = data.patient.oa_pid ?? '';
		noteText = data.patient.note ?? '';
		editingPatient = true;
	}
	function cancelEditingPatient() {
		editingPatient = false;
		editFirstName = data.patient.first_name ?? '';
		editLastName = data.patient.last_name ?? '';
		editDateOfBirth = data.patient.date_of_birth ?? '';
		editOaPid = data.patient.oa_pid ?? '';
		noteText = data.patient.note ?? '';
		patientNoteEditor?.reset();
	}
	let searchQuery = $state('');
	let filterLabelIds = $state<number[]>([]);
	let filterInsuranceIds = $state<number[]>([]);
	let filterServiceDates = $state<string[]>([]);

	let noteEditor = $state<ReturnType<typeof NoteEditor>>();
	let patientNoteEditor = $state<ReturnType<typeof NoteEditor>>();

	function autoresize(node: HTMLTextAreaElement) {
		function resize() {
			node.style.height = 'auto';
			node.style.height = node.scrollHeight + 'px';
		}
		node.addEventListener('input', resize);
		resize();
		return {
			destroy() {
				node.removeEventListener('input', resize);
			}
		};
	}

	let renderedPatientNote = $derived(
		data.patient.note ? renderNoteMarkdown(data.patient.note) : ''
	);

	function displayFileName(fileName: string): string {
		// Path format: patients/{patientId}/{filename}
		const last = fileName.split('/').pop() ?? fileName;
		const match = last.match(/^\d+_(.+)$/);
		return match ? match[1] : last;
	}

	function matchesDenial(denial: (typeof data.denials)[number]): boolean {
		const q = searchQuery.toLowerCase().trim();
		if (q) {
			const inNote = denial.notes?.some((n) => (n.note ?? '').toLowerCase().includes(q));
			if (!inNote) return false;
		}
		if (filterLabelIds.length > 0 && !denial.labels?.some((l) => filterLabelIds.includes(l.id)))
			return false;
		if (
			filterInsuranceIds.length > 0 &&
			!denial.insurances?.some((ins) => filterInsuranceIds.includes(ins.id))
		)
			return false;
		if (
			filterServiceDates.length > 0 &&
			!filterServiceDates.includes(denial.service_start_date ?? '')
		)
			return false;
		return true;
	}

	let filteredOpenDenials = $derived(openDenials.filter(matchesDenial));
	let filteredClosedDenials = $derived(closedDenials.filter(matchesDenial));
	let failedQueries = $derived((data.failedQueries ?? []) as SecondaryQueryName[]);
	let claimsFailed = $derived(failedQueries.includes('denials'));
	let notesFailed = $derived(failedQueries.includes('notes'));
	const secondaryLoadLabels = {
		insurances: 'insurers',
		labels: 'labels',
		files: 'files'
	} as const;
	let secondaryLoadFailures = $derived(
		(['insurances', 'labels', 'files'] as const).filter((name) => failedQueries.includes(name))
	);
	let secondaryLoadMessage = $derived.by(() => {
		const words = secondaryLoadFailures.map((name) => secondaryLoadLabels[name]);
		if (words.length === 0) return '';
		if (words.length === 1) return `Couldn't load ${words[0]}.`;
		if (words.length === 2) return `Couldn't load ${words[0]} and ${words[1]}.`;
		return `Couldn't load ${words[0]}, ${words[1]}, and ${words[2]}.`;
	});
	let isFiltering = $derived(
		searchQuery.trim().length > 0 ||
			filterLabelIds.length > 0 ||
			filterInsuranceIds.length > 0 ||
			filterServiceDates.length > 0
	);

	let usedLabels = $derived(
		[
			...new Map(
				data.denials
					.flatMap((d: (typeof data.denials)[number]) => d.labels ?? [])
					.map(
						(l: {
							id: number;
							label_name: string;
							bg_color: string;
							txt_color: string;
							order: number | null;
						}) => [l.id, l]
					)
			).values()
		].sort(
			(a: { order: number | null }, b: { order: number | null }) =>
				(a.order ?? Infinity) - (b.order ?? Infinity)
		)
	);
	let usedInsurances = $derived(
		[
			...new Map(
				data.denials
					.flatMap((d: (typeof data.denials)[number]) => d.insurances ?? [])
					.map((ins: { id: number; name: string }) => [ins.id, ins])
			).values()
		].sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name))
	);
	let usedServiceDates = $derived(
		[
			...new Set(
				data.denials.map((d: (typeof data.denials)[number]) => d.service_start_date).filter(Boolean)
			)
		]
			.sort()
			.reverse()
			.map((date: string) => ({ value: date, label: formatDate(date) }))
	);

	// Set AI chat context for this patient
	$effect(() => {
		updateChatContext({
			route: `/record/${data.patient.id}`,
			patientId: data.patient.id,
			pageData: {
				patient: {
					id: data.patient.id,
					first_name: data.patient.first_name,
					last_name: data.patient.last_name,
					date_of_birth: data.patient.date_of_birth,
					note: data.patient.note,
					created_at: data.patient.created_at
				},
				files: (data.patientFiles ?? []).map((f: any) => ({
					name: f.name,
					mimetype: f.mimetype,
					size: f.size,
					created_at: f.created_at
				})),
				denials: data.denials
					.map((d: (typeof data.denials)[number]) => ({
						id: d.id,
						service_start_date: d.service_start_date,
						is_closed: d.is_closed
					}))
					.sort((a: any, b: any) =>
						(b.service_start_date ?? '').localeCompare(a.service_start_date ?? '')
					)
					.slice(0, 50)
			}
		});
	});
</script>

<svelte:window onpointerdown={notePointerInput} onkeydown={noteKeyboardInput} />

<svelte:head>
	<title>{data.patient.last_name}, {data.patient.first_name} | Denials Tracker</title>
</svelte:head>

<div class="mx-auto max-w-5xl">
	<!-- Breadcrumb -->
	<nav class="mb-4 flex items-center gap-1.5 text-sm text-surface-500" aria-label="Breadcrumb">
		<a href="/record" class="hover:text-primary-600 hover:underline">Records</a>
		<span>/</span>
		<span class="font-medium text-surface-800"
			>{data.patient.last_name}, {data.patient.first_name}</span
		>
	</nav>

	<!-- Patient Header -->
	<div class="mb-8 card border border-surface-200 bg-surface-50 p-6">
		<div class="flex items-start justify-between gap-3">
			<h1 class="min-w-0 flex-1 text-2xl font-bold tracking-tight wrap-anywhere text-surface-900">
				{data.patient.last_name}, {data.patient.first_name} ({formatDate(
					data.patient.date_of_birth
				)})
			</h1>

			{#if showPatientMenu}
				<div class="flex shrink-0 items-center gap-1">
					{#if showOfficeAllyLink && officeAllyUrl}
						<a
							href={officeAllyUrl}
							target="_blank"
							rel="noopener noreferrer"
							class="inline-flex h-8 w-8 items-center justify-center rounded-md text-surface-600 transition-colors hover:bg-surface-100 hover:text-surface-900"
							title="Open in Office Ally"
							aria-label="Open in Office Ally"
						>
							<ExternalLink class="h-4 w-4" aria-hidden="true" />
						</a>
					{/if}

					<div class="relative shrink-0">
						<Menu
							onSelect={(details) => {
								if (details.value === 'edit') {
									startEditingPatient();
								}
							}}
							positioning={{ placement: 'bottom-end' }}
						>
							<Menu.Trigger>
								{#snippet element(attributes)}
									<button
										{...attributes}
										class="btn hover:bg-surface-200-800"
										title="Patient actions"
										aria-label="Patient actions"
									>
										⋮
									</button>
								{/snippet}
							</Menu.Trigger>
							<Menu.Positioner>
								<Menu.Content
									class="z-50 min-w-44 rounded-container border border-surface-200 bg-white py-1 shadow-lg outline-none"
								>
									{#if canUpdatePatient}
										<Menu.Item
											value="edit"
											class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm hover:bg-surface-100"
										>
											<Pencil class="h-4 w-4 shrink-0" aria-hidden="true" />
											<span>Edit</span>
										</Menu.Item>
									{/if}
									{#if showOfficeAllyLink && officeAllyUrl}
										<Menu.Item
											value="open-office-ally"
											class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm whitespace-nowrap hover:bg-surface-100"
										>
											{#snippet element(attributes)}
												<a
													{...attributes as any}
													href={officeAllyUrl}
													target="_blank"
													rel="noopener noreferrer"
												>
													<ExternalLink class="h-4 w-4 shrink-0" aria-hidden="true" />
													<span>Open in Office Ally</span>
												</a>
											{/snippet}
										</Menu.Item>
									{/if}
								</Menu.Content>
							</Menu.Positioner>
						</Menu>
					</div>
				</div>
			{/if}
		</div>

		{#if editingPatient}
			<form
				method="POST"
				action="?/updatePatient"
				enctype="multipart/form-data"
				class="mt-4 space-y-4"
				use:enhance={({ cancel }) => {
					if (savingPatient) {
						cancel();
						return;
					}
					savingPatient = true;
					return async ({ result, update }) => {
						savingPatient = false;
						if (result.type === 'success') {
							toastSuccess('Patient updated');
							editingPatient = false;
							patientNoteEditor?.reset();
							await update();
						} else if (result.type === 'failure') {
							toastError('Error', String(result.data?.error ?? 'Failed to update patient'));
							await update({ reset: false });
							if (result.data?.patientSaved) {
								patientNoteEditor?.reset();
								await invalidateAll();
							}
						} else if (result.type === 'error') {
							toastError('Error', 'Failed to update patient');
						}
					};
				}}
			>
				<div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
					<label class="label">
						<span class="label-text">First name</span>
						<input
							id="patient_first_name"
							name="first_name"
							type="text"
							required
							bind:value={editFirstName}
							class="input"
						/>
					</label>
					<label class="label">
						<span class="label-text">Last name</span>
						<input
							id="patient_last_name"
							name="last_name"
							type="text"
							required
							bind:value={editLastName}
							class="input"
						/>
					</label>
					<label class="label">
						<span class="label-text">Date of birth</span>
						<input
							id="patient_date_of_birth"
							name="date_of_birth"
							type="date"
							required
							bind:value={editDateOfBirth}
							class="input"
						/>
					</label>
					<label class="label">
						<span class="label-text">OA PID</span>
						<input
							id="patient_oa_pid"
							name="oa_pid"
							type="text"
							bind:value={editOaPid}
							class="input"
						/>
					</label>
				</div>
				<NoteEditor
					bind:this={patientNoteEditor}
					bind:value={noteText}
					placeholder="Patient note…"
					attachedFiles={data.patientFiles as any}
					showUpload={canUploadFile}
					showRemove={canDeleteFile}
					allowExistingFiles={false}
					enableKnowledgeLinks={false}
				/>
				<div class="flex gap-2">
					<button
						type="submit"
						class="btn inline-flex items-center gap-2 preset-filled-primary-500"
						disabled={savingPatient}
						aria-busy={savingPatient}
					>
						{#if savingPatient}
							<Loader2 class="h-4 w-4 animate-spin" aria-hidden="true" />
							Saving…
						{:else}
							Save
						{/if}
					</button>
					<button
						type="button"
						class="btn preset-outlined-surface-500"
						onclick={cancelEditingPatient}>Cancel</button
					>
				</div>
			</form>
		{:else if data.patient.note}
			<div class="prose prose-sm mt-2 max-w-none">{@html renderedPatientNote}</div>
		{/if}

		{#if data.patientFiles.length > 0}
			<div class="mt-4 border-t border-surface-200 pt-3">
				<div class="flex flex-wrap items-center gap-1.5">
					<span class="text-xs font-medium text-surface-500">Files:</span>
					{#each data.patientFiles as file (file.name)}
						<a
							href="/file/view?name={encodeURIComponent(file.name)}"
							class="inline-flex items-center gap-1.5 rounded-base border border-surface-200 bg-surface-50 px-2.5 py-1 text-xs text-primary-600 transition-colors hover:bg-surface-100 hover:text-primary-800"
							title={file.name}
						>
							<span class="max-w-37.5 truncate">{displayFileName(file.name)}</span>
						</a>
					{/each}
				</div>
			</div>
		{/if}
	</div>

	<!-- Filters -->
	<div class="mb-4 flex flex-wrap items-center gap-2 lg:flex-nowrap">
		{#if usedServiceDates.length > 0}
			<MultiSelectDropdown
				options={usedServiceDates}
				bind:selected={filterServiceDates}
				placeholder="All service dates"
			/>
		{/if}
		{#if usedLabels.length > 0}
			<MultiSelectDropdown
				options={usedLabels.map((l) => ({
					value: l.id,
					label: l.label_name,
					bgColor: l.bg_color,
					txtColor: l.txt_color
				}))}
				bind:selected={filterLabelIds}
				placeholder="All labels"
			/>
		{/if}
		{#if usedInsurances.length > 0}
			<MultiSelectDropdown
				options={usedInsurances.map((ins) => ({ value: ins.id, label: ins.name }))}
				bind:selected={filterInsuranceIds}
				placeholder="All insurances"
			/>
		{/if}
		<input
			type="search"
			placeholder="Search notes…"
			aria-label="Search notes"
			bind:value={searchQuery}
			class="input min-w-24 flex-1 self-stretch hover:ring-surface-500"
		/>
		{#if isFiltering}
			<button
				type="button"
				class="btn shrink-0 self-stretch hover:preset-tonal"
				onclick={() => {
					searchQuery = '';
					filterLabelIds = [];
					filterInsuranceIds = [];
					filterServiceDates = [];
				}}
			>
				<X class="h-4 w-4" />
				Clear
			</button>
		{/if}
	</div>

	{#if secondaryLoadFailures.length > 0}
		<div role="alert" class="mb-4 flex flex-wrap items-center gap-3">
			<p class="text-surface-700">{secondaryLoadMessage}</p>
			<button type="button" class="btn preset-outlined-surface-500" onclick={() => invalidateAll()}>
				Retry
			</button>
		</div>
	{/if}

	<section class="mb-8">
		<div class="mb-4 flex items-center justify-between">
			{#if !showNewDenialForm}
				<h2 class="text-xl font-semibold">
					Open Claims
					{#if isFiltering}
						<span class="text-base font-normal text-surface-400"
							>({filteredOpenDenials.length} of {openDenials.length})</span
						>
					{:else}
						<span class="text-base font-normal text-surface-400">({openDenials.length})</span>
					{/if}
				</h2>
			{:else}
				<span></span>
			{/if}
			{#if data.effectivePermissions['denial.create']}
				<button
					type="button"
					class="btn {showNewDenialForm
						? 'preset-tonal'
						: 'preset-outlined-surface-200-800 hover:preset-outlined-surface-500'}"
					onclick={() => {
						showNewDenialForm = !showNewDenialForm;
						if (showNewDenialForm) newDenialFollowUpDate = '';
					}}
				>
					{#if showNewDenialForm}
						<X class="h-4 w-4" />
						Cancel
					{:else}
						<Plus class="h-4 w-4" />
						New Denial
					{/if}
				</button>
			{/if}
		</div>

		{#if showNewDenialForm}
			<div class="mb-4 card border border-surface-200 bg-white p-6 shadow-sm">
				<form
					method="POST"
					action="?/createDenial"
					enctype="multipart/form-data"
					use:enhance={({ cancel }) => {
						if (creatingDenial) {
							cancel();
							return;
						}
						creatingDenial = true;
						return async ({ result, update }) => {
							creatingDenial = false;
							if (result.type === 'success') {
								toastSuccess('Denial created');
								showNewDenialForm = false;
								noteEditor?.reset();
								await update();
							} else if (result.type === 'failure') {
								toastError('Error', String(result.data?.error ?? 'Failed to create denial'));
							}
						};
					}}
				>
					<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<div>
							<label for="inline_service_start_date" class="mb-1 block text-sm font-medium">
								Service Start Date <span class="text-error-500">*</span>
							</label>
							<input
								type="date"
								id="inline_service_start_date"
								name="service_start_date"
								required
								class="input"
							/>
						</div>
						<div>
							<label for="inline_service_end_date" class="mb-1 block text-sm font-medium">
								Service End Date
							</label>
							<input
								type="date"
								id="inline_service_end_date"
								name="service_end_date"
								class="input"
							/>
						</div>
						<div>
							<label for="inline_billed_amount" class="mb-1 block text-sm font-medium">
								Billed Amount
							</label>
							<div class="relative">
								<span
									class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-surface-400"
									>$</span
								>
								<input
									type="number"
									id="inline_billed_amount"
									name="billed_amount"
									step="0.01"
									min="0"
									placeholder="0.00"
									class="input pl-7"
								/>
							</div>
						</div>
						<div>
							<label for="inline_paid_amount" class="mb-1 block text-sm font-medium">
								Paid Amount
							</label>
							<div class="relative">
								<span
									class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-surface-400"
									>$</span
								>
								<input
									type="number"
									id="inline_paid_amount"
									name="paid_amount"
									step="0.01"
									min="0"
									placeholder="0.00"
									class="input pl-7"
								/>
							</div>
						</div>
						<div>
							<label for="inline_follow_up_date" class="mb-1 block text-sm font-medium">
								Follow-up Date
							</label>
							<input
								type="date"
								id="inline_follow_up_date"
								name="follow_up_date"
								bind:value={newDenialFollowUpDate}
								class="input"
							/>
							<div class="mt-1.5 flex flex-wrap gap-1">
								{#each [{ label: 'Today', days: 0 }, { label: '2 wks', days: 14 }, { label: '30 days', days: 30 }, { label: '60 days', days: 60 }, { label: '90 days', days: 90 }] as preset (preset.days)}
									<button
										type="button"
										onclick={() => (newDenialFollowUpDate = dateFromToday(preset.days))}
										class="btn btn-sm {newDenialFollowUpDate === dateFromToday(preset.days)
											? 'preset-tonal-primary'
											: 'preset-outlined-surface-500'}"
									>
										{preset.label}
									</button>
								{/each}
								<button
									type="button"
									onclick={() => (newDenialFollowUpDate = '')}
									class="btn btn-sm {newDenialFollowUpDate === ''
										? 'preset-tonal-primary'
										: 'preset-outlined-surface-500'}"
								>
									Clear
								</button>
							</div>
						</div>
					</div>

					{#if data.allInsurances.length > 0}
						<div class="mt-4">
							<InsuranceCombobox insurances={data.allInsurances} />
						</div>
					{/if}

					<!-- Label Pills -->
					{#if data.allLabels.length > 0}
						<div class="mt-4">
							<LabelPillSelect labels={data.allLabels} />
						</div>
					{/if}

					<!-- Initial Note + Attachments -->
					<div class="mt-4">
						<NoteEditor
							bind:this={noteEditor}
							name="initial_note"
							required
							placeholder="Enter denial reason or initial notes…"
							enableKnowledgeLinks={canReadKnowledge}
						/>
					</div>

					<div class="mt-6 flex gap-2">
						<button
							type="submit"
							class="btn inline-flex items-center gap-2 preset-filled-primary-500"
							disabled={creatingDenial}
							aria-busy={creatingDenial}
						>
							{#if creatingDenial}
								<Loader2 class="h-4 w-4 animate-spin" aria-hidden="true" />
								Creating…
							{:else}
								Create Denial
							{/if}
						</button>
						<button
							type="button"
							class="btn preset-outlined-surface-500"
							onclick={() => (showNewDenialForm = false)}
						>
							Cancel
						</button>
					</div>
				</form>
			</div>
		{/if}

		{#if showNewDenialForm}
			<h2 class="mb-4 text-xl font-semibold">
				Open Claims
				{#if isFiltering}
					<span class="text-base font-normal text-surface-400"
						>({filteredOpenDenials.length} of {openDenials.length})</span
					>
				{:else}
					<span class="text-base font-normal text-surface-400">({openDenials.length})</span>
				{/if}
			</h2>
		{/if}

		{#if claimsFailed}
			<div role="alert" class="flex flex-wrap items-center gap-3">
				<p class="text-surface-700">Couldn't load claims.</p>
				<button
					type="button"
					class="btn preset-outlined-surface-500"
					onclick={() => invalidateAll()}
				>
					Retry
				</button>
			</div>
		{:else if filteredOpenDenials.length > 0}
			<div class="space-y-4">
				{#each filteredOpenDenials as denial (denial.id)}
					<DenialCard
						{denial}
						patientId={data.patient.id}
						insurances={data.allInsurances}
						labels={data.allLabels}
						effectivePermissions={data.effectivePermissions}
						{searchQuery}
						{notesFailed}
						{knowledgeLinks}
						onCloseAsPaid={openCloseAsPaidModal}
						onReopen={openReopenModal}
					/>
				{/each}
			</div>
		{:else if isFiltering}
			<p class="text-surface-500">No open claims match your filters.</p>
		{:else}
			<p class="text-surface-500">No open claims.</p>
		{/if}
	</section>

	<!-- Closed Denials -->
	<section>
		<button
			type="button"
			class="mb-4 flex items-center gap-2 text-lg font-semibold text-surface-600 hover:text-surface-800"
			onclick={() => (showClosed = !showClosed)}
		>
			<span class="inline-block transition-transform" class:rotate-90={showClosed}>▶</span>
			Closed Claims
			{#if isFiltering}
				<span class="text-base font-normal text-surface-400"
					>({filteredClosedDenials.length} of {closedDenials.length})</span
				>
			{:else}
				<span class="text-base font-normal text-surface-400">({closedDenials.length})</span>
			{/if}
		</button>

		{#if showClosed && claimsFailed}
			<div role="alert" class="flex flex-wrap items-center gap-3">
				<p class="text-surface-700">Couldn't load claims.</p>
				<button
					type="button"
					class="btn preset-outlined-surface-500"
					onclick={() => invalidateAll()}
				>
					Retry
				</button>
			</div>
		{:else if showClosed && filteredClosedDenials.length > 0}
			<div class="space-y-4">
				{#each filteredClosedDenials as denial (denial.id)}
					<DenialCard
						{denial}
						patientId={data.patient.id}
						insurances={data.allInsurances}
						labels={data.allLabels}
						effectivePermissions={data.effectivePermissions}
						{searchQuery}
						{notesFailed}
						{knowledgeLinks}
						onReopen={openReopenModal}
					/>
				{/each}
			</div>
		{:else if showClosed && isFiltering && closedDenials.length > 0}
			<p class="text-surface-500">No closed claims match your filters.</p>
		{:else if showClosed}
			<p class="text-surface-500">No closed claims.</p>
		{/if}
	</section>
</div>

{#if closingDenial}
	<CloseDenialAsPaidModal
		denial={closingDenial}
		enableKnowledgeLinks={canReadKnowledge}
		onclose={dismissCloseAsPaidModal}
		onsuccess={handleCloseAsPaidSuccess}
	/>
{/if}

{#if reopeningDenial}
	<ReopenDenialModal
		denial={reopeningDenial}
		enableKnowledgeLinks={canReadKnowledge}
		onclose={dismissReopenModal}
		onsuccess={handleReopenSuccess}
	/>
{/if}
