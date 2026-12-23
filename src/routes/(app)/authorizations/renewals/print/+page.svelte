<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Printer from '@lucide/svelte/icons/printer';
	import { buildDialysisAuthPrintSections } from '$lib/authorization/print';
	import DialysisAuthBlock from '$lib/components/authorization/DialysisAuthBlock.svelte';

	let { data } = $props();

	let sections = $derived(
		buildDialysisAuthPrintSections(data.rows, data.month, data.monthStart, data.nextMonthStart)
	);

	function handlePrint() {
		window.print();
	}
</script>

<svelte:head>
	<title>DIALYSIS AUTH — {data.monthLabel} | Denials Tracker</title>
</svelte:head>

<div class="mx-auto w-full max-w-4xl space-y-6 print:max-w-none print:space-y-4">
	<!-- Screen-only print toolbar (hidden on print) -->
	<div
		class="dialysis-auth-toolbar no-print flex flex-wrap items-center justify-between gap-3 rounded-container border border-surface-200 bg-white p-4 shadow-sm"
		data-testid="dialysis-auth-toolbar"
	>
		<div class="flex flex-wrap items-center gap-3">
			<a
				href={data.backToRenewalsHref}
				class="btn preset-tonal btn-sm"
				data-testid="back-to-renewals-link"
			>
				<ArrowLeft class="h-4 w-4" aria-hidden="true" />
				<span>Back to renewals</span>
			</a>
			<span class="text-sm text-surface-600" data-testid="print-record-count">
				{data.count}
				{data.count === 1 ? 'matching authorization' : 'matching authorizations'}
			</span>
		</div>

		<button
			type="button"
			onclick={handlePrint}
			class="btn preset-filled-primary-500 btn-sm"
			data-testid="trigger-print-button"
		>
			<Printer class="h-4 w-4" aria-hidden="true" />
			<span>Print</span>
		</button>
	</div>

	<!-- Printable DIALYSIS AUTH document (heading intentionally outside <header> so print CSS preserves it) -->
	<div class="dialysis-auth-document space-y-6" data-testid="dialysis-auth-document">
		<div class="border-b-2 border-surface-900 pb-3 text-center print:border-black">
			<h1 class="text-2xl font-bold tracking-wider text-surface-950 uppercase print:text-black">
				DIALYSIS AUTH
			</h1>
			<p class="mt-1 text-base font-semibold text-surface-800 print:text-black">
				{data.monthLabel}
			</p>
		</div>

		{#each sections as section (section.key)}
			<div class="space-y-4" data-testid="print-section" data-section-key={section.key}>
				<div class="border-b border-surface-400 pb-1 text-center print:border-black">
					<h2
						class="dialysis-auth-section-title text-base font-bold tracking-wide text-surface-950 uppercase print:text-black"
					>
						{section.title}
					</h2>
					{#if section.key === 'no_renewal_date'}
						<p class="text-xs text-surface-600 print:text-black" data-testid="print-no-date-count">
							{section.rowCount}
							{section.rowCount === 1 ? 'authorization' : 'authorizations'}
						</p>
					{/if}
				</div>

				{#if section.rowCount === 0}
					<p class="text-center text-sm text-surface-700 print:text-black">
						{data.hasFilters
							? 'No authorizations without a renewal date match your filters.'
							: 'No open authorizations without a renewal date.'}
					</p>
				{:else}
					<div class="space-y-5 print:space-y-0">
						{#each section.blocks as block (block.key)}
							<DialysisAuthBlock {block} />
						{/each}
					</div>
				{/if}
			</div>
		{/each}
	</div>
</div>
