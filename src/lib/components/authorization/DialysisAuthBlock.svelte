<script lang="ts">
	import type { DialysisAuthPrintBlock } from '$lib/authorization/print';
	import { RENEWAL_STATUS_LABELS } from '$lib/authorization/types';
	import { formatDate } from '$lib/utils';

	let {
		block
	}: {
		block: DialysisAuthPrintBlock;
	} = $props();

	let allowFlow = $derived(block.rows.length > 12);
</script>

<section
	class="dialysis-auth-block space-y-2 rounded-base border border-surface-200 bg-white p-4 print:rounded-none print:border-0 print:p-0 {allowFlow
		? 'dialysis-auth-block--flow'
		: ''}"
	data-testid="dialysis-auth-block"
	data-patient-id={block.patientId}
	data-facility-id={block.facilityId}
	data-insurance-id={block.insuranceId}
>
	<div class="dialysis-auth-block-header space-y-0.5 text-sm leading-snug text-surface-950">
		<div class="grid grid-cols-[6.5rem_1fr] gap-x-2">
			<span class="font-semibold">Name:</span>
			<span class="font-semibold break-words" data-testid="print-patient-name">
				{block.patientName}
			</span>
		</div>
		<div class="grid grid-cols-[6.5rem_1fr] gap-x-2">
			<span class="font-semibold">Facility:</span>
			<span class="break-words" data-testid="print-facility-name">{block.facilityName}</span>
		</div>
		<div class="grid grid-cols-[6.5rem_1fr] gap-x-2">
			<span class="font-semibold">Insurance:</span>
			<span class="break-words" data-testid="print-insurance-name">{block.insuranceName}</span>
		</div>
	</div>

	<div class="overflow-x-auto print:overflow-visible">
		<table class="w-full border-collapse text-left text-sm">
			<thead>
				<tr class="bg-surface-50 print:bg-transparent">
					<th
						scope="col"
						class="w-[18%] border border-surface-400 px-2.5 py-1.5 font-semibold text-surface-900 print:border-black"
					>
						Start
					</th>
					<th
						scope="col"
						class="w-[18%] border border-surface-400 px-2.5 py-1.5 font-semibold text-surface-900 print:border-black"
					>
						End
					</th>
					<th
						scope="col"
						class="w-[12%] border border-surface-400 px-2.5 py-1.5 font-semibold text-surface-900 print:border-black"
					>
						Units
					</th>
					<th
						scope="col"
						class="w-[32%] border border-surface-400 px-2.5 py-1.5 font-semibold text-surface-900 print:border-black"
					>
						Auth#
					</th>
					<th
						scope="col"
						class="w-[20%] border border-surface-400 px-2.5 py-1.5 font-semibold text-surface-900 print:border-black"
					>
						Renewal status
					</th>
				</tr>
			</thead>
			<tbody>
				{#each block.rows as row (row.id)}
					<tr data-testid="print-auth-row" data-authorization-id={row.id}>
						<td class="border border-surface-400 px-2.5 py-1.5 tabular-nums print:border-black">
							{formatDate(row.startDate) || '—'}
						</td>
						<td class="border border-surface-400 px-2.5 py-1.5 tabular-nums print:border-black">
							{formatDate(row.endDate) || '—'}
						</td>
						<td class="border border-surface-400 px-2.5 py-1.5 tabular-nums print:border-black">
							{row.units ?? '—'}
						</td>
						<td
							class="border border-surface-400 px-2.5 py-1.5 font-mono break-all print:border-black"
						>
							{row.authNumber ?? '—'}
						</td>
						<td class="border border-surface-400 px-2.5 py-1.5 print:border-black">
							{RENEWAL_STATUS_LABELS[row.renewalStatus]}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</section>
