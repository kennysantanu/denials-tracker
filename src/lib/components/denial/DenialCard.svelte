<script lang="ts">
	import type { Database } from '$lib/supabase';
	import type { NoteKnowledgeLinkMap } from '$lib/renderNoteMarkdown';
	import { enhance } from '$app/forms';
	import { toastSuccess, toastError } from '$lib/toast';
	import { invalidateAll } from '$app/navigation';
	import { formatDate } from '$lib/utils';
	import DenialEditForm from './DenialEditForm.svelte';
	import DenialCopyModal from './DenialCopyModal.svelte';
	import DenialNoteList from './DenialNoteList.svelte';
	import { InsuranceNoteModal } from '$lib/components/modals';
	import { Menu } from '@skeletonlabs/skeleton-svelte';
	import CircleDollarSign from '@lucide/svelte/icons/circle-dollar-sign';
	import Copy from '@lucide/svelte/icons/copy';
	import Pencil from '@lucide/svelte/icons/pencil';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';

	type DenialRow = Database['public']['Tables']['denials']['Row'];
	type InsuranceRow = Database['public']['Tables']['insurances']['Row'];
	type LabelRow = Database['public']['Tables']['labels']['Row'];
	type FileRow = Database['public']['Tables']['files']['Row'];
	type NoteRow = Database['public']['Tables']['notes']['Row'] & {
		created_by_user?: { username: string | null } | null;
		notes_files?: { file_name: string; files: FileRow | null }[];
	};
	type DenialWithRelations = DenialRow & {
		insurances?: InsuranceRow[];
		labels?: LabelRow[];
		notes?: NoteRow[];
	};

	interface Props {
		denial: DenialWithRelations;
		effectivePermissions: Record<string, boolean>;
		patientId: number;
		insurances: InsuranceRow[];
		labels: LabelRow[];
		searchQuery?: string;
		notesFailed?: boolean;
		knowledgeLinks?: NoteKnowledgeLinkMap;
		onCloseAsPaid?: (denial: DenialRow, trigger?: HTMLElement | null) => void;
		onReopen?: (denial: DenialRow, trigger?: HTMLElement | null) => void;
	}

	let {
		denial,
		effectivePermissions,
		patientId,
		insurances,
		labels,
		searchQuery = '',
		notesFailed = false,
		knowledgeLinks,
		onCloseAsPaid,
		onReopen
	}: Props = $props();

	let editing = $state(false);
	let copying = $state(false);
	let selectedInsurance = $state<InsuranceRow | null>(null);
	let kebabButton = $state<HTMLButtonElement | null>(null);
	let deleteForm = $state<HTMLFormElement | null>(null);
	let canCloseAsPaid = $derived(!denial.is_closed && !!effectivePermissions['denial.close']);
	let canReopen = $derived(denial.is_closed && !!effectivePermissions['denial.reopen']);
	let canShowMenu = $derived(
		canReopen ||
			canCloseAsPaid ||
			effectivePermissions['denial.update'] ||
			effectivePermissions['denial.delete'] ||
			effectivePermissions['denial.create']
	);

	let billedDisplay = $derived(
		denial.billed_amount != null ? `$${denial.billed_amount.toFixed(2)}` : '—'
	);
	let paidDisplay = $derived(
		denial.paid_amount != null ? `$${denial.paid_amount.toFixed(2)}` : '—'
	);

	function selectDenialAction(value: string) {
		switch (value) {
			case 'close-as-paid':
				setTimeout(() => onCloseAsPaid?.(denial, kebabButton), 0);
				break;
			case 'reopen':
				setTimeout(() => onReopen?.(denial, kebabButton), 0);
				break;
			case 'edit':
				editing = true;
				break;
			case 'copy':
				copying = true;
				break;
			case 'delete':
				if (confirm('Delete this denial? This cannot be undone.')) {
					deleteForm?.requestSubmit();
				}
				break;
		}
	}
</script>

<div
	class="s card border border-surface-200 p-4 outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
	data-denial-id={denial.id}
	tabindex="-1"
>
	{#if editing}
		<DenialEditForm {denial} {insurances} {labels} {patientId} oncancel={() => (editing = false)} />
	{:else}
		<div
			class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:gap-x-4 sm:gap-y-3"
		>
			<!-- Primary details -->
			<div class="col-start-1 row-start-1 min-w-0">
				<p class="text-sm text-surface-600">Service date</p>
				<p class="font-bold text-surface-700">
					{formatDate(denial.service_start_date)}
					{#if denial.service_end_date}
						- {formatDate(denial.service_end_date)}
					{/if}
				</p>
			</div>

			<div class="col-start-1 row-start-2 grid grid-cols-2 gap-2 sm:contents">
				<div>
					<p class="text-sm text-surface-600">Billed</p>
					<p class="font-bold text-surface-900">{billedDisplay}</p>
				</div>
				<div>
					<p class="text-sm text-surface-600">Paid</p>
					<p class="font-bold text-surface-900">{paidDisplay}</p>
				</div>
			</div>

			{#if canCloseAsPaid || canShowMenu}
				<div
					class="col-start-2 row-start-1 flex shrink-0 items-start gap-1 sm:col-start-4 sm:row-start-1"
				>
					{#if canCloseAsPaid}
						<button
							type="button"
							class="inline-flex h-8 w-8 items-center justify-center rounded-md text-surface-600 transition-colors hover:bg-success-100 hover:text-success-700"
							aria-label="Close as paid"
							title="Close as paid"
							onclick={(e) => {
								onCloseAsPaid?.(denial, e.currentTarget);
							}}
						>
							<CircleDollarSign class="h-4 w-4" />
						</button>
					{/if}

					{#if canShowMenu}
						{#if effectivePermissions['denial.delete']}
							<form
								bind:this={deleteForm}
								method="POST"
								action="?/deleteDenial"
								class="hidden"
								use:enhance={() => {
									return async ({ result }) => {
										if (result.type === 'success') {
											toastSuccess('Denial deleted');
											await invalidateAll();
										} else if (result.type === 'failure') {
											toastError((result.data as Record<string, string>)?.error || 'Delete failed');
										} else if (result.type === 'error') {
											toastError('Something went wrong');
										}
									};
								}}
							>
								<input type="hidden" name="id" value={denial.id} />
								<input type="hidden" name="patientId" value={patientId} />
								<button type="submit" class="hidden" tabindex="-1">Delete denial</button>
							</form>
						{/if}
						<div class="relative shrink-0">
							<Menu
								onSelect={(details) => selectDenialAction(details.value)}
								positioning={{ placement: 'bottom-end' }}
							>
								<Menu.Trigger>
									{#snippet element(attributes)}
										<button
											{...attributes}
											bind:this={kebabButton}
											class="btn hover:bg-surface-200-800"
											title="Actions"
											aria-label="Actions"
										>
											⋮
										</button>
									{/snippet}
								</Menu.Trigger>
								<Menu.Positioner>
									<Menu.Content
										class="z-50 min-w-40 border border-surface-200 bg-white py-1 shadow-lg outline-none"
									>
										{#if canReopen}
											<Menu.Item
												value="reopen"
												class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm hover:bg-surface-100"
											>
												<RotateCcw class="h-4 w-4 shrink-0" aria-hidden="true" />
												<span>Reopen</span>
											</Menu.Item>
										{/if}
										{#if effectivePermissions['denial.update']}
											<Menu.Item
												value="edit"
												class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm hover:bg-surface-100"
											>
												<Pencil class="h-4 w-4 shrink-0" aria-hidden="true" />
												<span>Edit</span>
											</Menu.Item>
										{/if}
										{#if canCloseAsPaid}
											<Menu.Item
												value="close-as-paid"
												class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm hover:bg-surface-100"
											>
												<CircleDollarSign class="h-4 w-4 shrink-0" aria-hidden="true" />
												<span>Close as paid</span>
											</Menu.Item>
										{/if}
										{#if effectivePermissions['denial.create']}
											<Menu.Item
												value="copy"
												class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm hover:bg-surface-100"
											>
												<Copy class="h-4 w-4 shrink-0" aria-hidden="true" />
												<span>Copy</span>
											</Menu.Item>
										{/if}
										{#if effectivePermissions['denial.delete']}
											<Menu.Item
												value="delete"
												class="flex w-full items-center justify-start gap-2 px-4 py-2 text-left text-sm text-red-600 hover:bg-surface-100"
											>
												<Trash2 class="h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
												<span>Delete</span>
											</Menu.Item>
										{/if}
									</Menu.Content>
								</Menu.Positioner>
							</Menu>
						</div>
					{/if}
				</div>
			{/if}

			<!-- Status badge -->
			<div
				class="col-span-2 col-start-1 row-start-3 flex flex-wrap items-center gap-2 sm:col-span-1 sm:col-start-1 sm:row-start-2"
			>
				{#if denial.is_closed}
					<span
						class="rounded-full bg-surface-300 px-2 py-0.5 text-xs font-medium text-surface-700"
					>
						Closed
					</span>
				{:else}
					<span
						class="rounded-full bg-success-200 px-2 py-0.5 text-xs font-medium text-success-800"
					>
						Open
					</span>
				{/if}

				<!-- Labels -->
				{#if denial.labels?.length}
					{#each denial.labels as label (label.id)}
						<span
							class="rounded-full px-2 py-0.5 text-xs font-medium"
							style="background-color: {label.bg_color}; color: {label.txt_color};"
						>
							{label.label_name}
						</span>
					{/each}
				{/if}
			</div>

			<!-- Insurances -->
			{#if denial.insurances?.length}
				<div
					class="col-span-2 col-start-1 row-start-4 min-w-0 text-sm text-surface-600 sm:col-span-3 sm:col-start-2 sm:row-start-2"
				>
					Insurance:
					{#each denial.insurances as ins, i (ins.id)}
						{#if i > 0},
						{/if}
						<button
							type="button"
							class="text-primary-600 underline hover:text-primary-800"
							onclick={() => (selectedInsurance = ins)}
						>
							{ins.name}
						</button>
					{/each}
				</div>
			{/if}

			{#if denial.follow_up_date}
				{@const today = new Date()}
				{@const followUp = new Date(denial.follow_up_date + 'T00:00:00')}
				{@const isOverdue = followUp < today && !denial.is_closed}
				{@const diffDays = Math.ceil(
					(followUp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
				)}
				<span
					class={isOverdue
						? 'col-span-2 col-start-1 row-start-5 min-w-0 font-medium text-red-600 sm:col-span-4 sm:col-start-1 sm:row-start-3'
						: diffDays <= 7 && !denial.is_closed
							? 'col-span-2 col-start-1 row-start-5 min-w-0 font-medium text-warning-600 sm:col-span-4 sm:col-start-1 sm:row-start-3'
							: 'col-span-2 col-start-1 row-start-5 min-w-0 text-warning-600 sm:col-span-4 sm:col-start-1 sm:row-start-3'}
				>
					{#if isOverdue}
						<TriangleAlert class="inline-block h-3.5 w-3.5 -translate-y-px" />
						Overdue ·
					{:else if diffDays <= 7 && !denial.is_closed}
						<TriangleAlert class="inline-block h-3.5 w-3.5 -translate-y-px" />
					{/if}
					Follow-up: {formatDate(denial.follow_up_date)}
				</span>
			{/if}
		</div>
	{/if}

	<div class="mt-4 border-t border-surface-200 pt-3">
		<DenialNoteList
			notes={denial.notes ?? []}
			denialId={denial.id}
			{effectivePermissions}
			{patientId}
			{searchQuery}
			{notesFailed}
			{knowledgeLinks}
		/>
	</div>
</div>

{#if selectedInsurance}
	<InsuranceNoteModal
		insurance={selectedInsurance}
		canEdit={!!effectivePermissions['insurance.update']}
		onclose={() => (selectedInsurance = null)}
	/>
{/if}

{#if copying}
	<DenialCopyModal {denial} {insurances} {labels} {patientId} onclose={() => (copying = false)} />
{/if}
