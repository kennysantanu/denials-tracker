<script lang="ts">
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { onDestroy, untrack } from 'svelte';
	import { Combobox, Popover } from '@skeletonlabs/skeleton-svelte';
	import { ListCollection } from '@zag-js/collection';
	import { formatDate } from '$lib/utils';
	import { updateChatContext } from '$lib/stores/chatContext.svelte';
	import { deriveReportColumnPreset, resolveReportDatePreset } from '$lib/report/defaultView';
	import {
		buildCompleteReportUrl,
		buildReportShallowEditUrl,
		extractAppliedReportScopeQuery,
		hasRecognizedReportQuery,
		parseExplicitReportQuery,
		type AppliedReportScopeQuery,
		type ReportClientQueryState
	} from '$lib/report/query';
	import {
		REPORT_ALL_COLS,
		REPORT_DATE_PRESETS,
		REPORT_DATE_PRESET_LABELS,
		REPORT_FOLLOW_UP_URGENCY_LABELS,
		REPORT_PRESETS,
		type ReportColKey,
		type ReportColumnPreset,
		type ReportDateMode,
		type ReportDatePresetKey,
		type ReportFollowUpUrgency,
		type ReportSortDirection,
		type ReportStatusFilter
	} from '$lib/report/types';
	import type { ReportRow } from '$lib/server/db/reports';
	import Check from '@lucide/svelte/icons/check';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';

	let { data } = $props();

	const canExport = $derived((page.data as any).effectivePermissions?.['report.export'] === true);

	// -- date range presets (clinic calendar date from server) -----------------

	function applyDatePreset(key: ReportDatePresetKey) {
		const { from, through } = resolveReportDatePreset(key, data.today);
		startDate = from;
		endDate = through;
	}

	let activeDatePreset = $derived.by<ReportDatePresetKey | null>(() => {
		if (showAll) return null;
		const match = REPORT_DATE_PRESETS.find((key) => {
			const { from, through } = resolveReportDatePreset(key, data.today);
			return from === startDate && through === endDate;
		});
		return match ?? null;
	});

	// -- initial seed from server-parsed explicit URL --------------------------

	const seed = untrack(() => ({
		startDate: data.startDate,
		endDate: data.endDate,
		showAll: data.showAll,
		includeClosed: data.includeClosed,
		dateMode: data.dateMode as ReportDateMode,
		appliedScopeQuery: { ...data.query.appliedScopeQuery },
		sortKey: data.query.sortKey,
		sortDir: data.query.sortDir,
		visibleCols: [...data.query.visibleCols],
		patientFilter: data.query.patientFilter,
		noteFilter: data.query.noteFilter,
		insuranceIds: [...data.query.insuranceIds],
		labelIds: [...data.query.labelIds],
		showFilters: data.query.showFilters,
		followUpUrgency: data.query.followUpUrgency,
		followUpStart: data.query.followUpStart,
		followUpEnd: data.query.followUpEnd,
		serviceDateStart: data.query.serviceDateStart,
		serviceDateEnd: data.query.serviceDateEnd,
		billedMin: data.query.billedMin,
		billedMax: data.query.billedMax,
		noteStart: data.query.noteStart,
		noteEnd: data.query.noteEnd,
		statusFilter: data.query.statusFilter
	}));

	// Applied server scope URL params (independent of Generate drafts)
	let appliedScopeQuery = $state<AppliedReportScopeQuery>(seed.appliedScopeQuery);

	// Generate drafts (only applied when Generate Report is clicked)
	let startDate = $state(seed.startDate);
	let endDate = $state(seed.endDate);
	let showAll = $state(seed.showAll);
	let includeClosed = $state(seed.includeClosed);
	let dateMode = $state<ReportDateMode>(seed.dateMode);

	// Client view & filter state (applies immediately)
	let sortKey = $state<ReportColKey>(seed.sortKey);
	let sortDir = $state<ReportSortDirection>(seed.sortDir);
	let visibleCols = $state<ReportColKey[]>(seed.visibleCols);
	const activePreset = $derived<ReportColumnPreset | null>(deriveReportColumnPreset(visibleCols));

	let patientFilter = $state(seed.patientFilter);
	let patientFilterRaw = $state(seed.patientFilter);
	let noteFilter = $state(seed.noteFilter);
	let noteFilterRaw = $state(seed.noteFilter);
	let insuranceFilter = $state<number[]>(seed.insuranceIds);
	let labelFilter = $state<number[]>(seed.labelIds);
	let showFilters = $state(seed.showFilters);
	let showMoreFilters = $state(false);
	let followUpUrgency = $state<ReportFollowUpUrgency>(seed.followUpUrgency);
	let followUpStart = $state(seed.followUpStart);
	let followUpEnd = $state(seed.followUpEnd);
	let serviceDateStart = $state(seed.serviceDateStart);
	let serviceDateEnd = $state(seed.serviceDateEnd);
	let billedMin = $state<number | null>(seed.billedMin);
	let billedMax = $state<number | null>(seed.billedMax);
	let noteStart = $state(seed.noteStart);
	let noteEnd = $state(seed.noteEnd);
	let statusFilter = $state<ReportStatusFilter>(seed.statusFilter);

	let insSearchInput = $state('');
	let lblSearchInput = $state('');

	// -- URL sync & Generate coordination -------------------------------------

	let patientDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	let noteDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	let deferredFlushTimer: ReturnType<typeof setTimeout> | null = null;

	interface PendingGenerate {
		seq: number;
		targetHref: string;
		submittedPatient: string;
		submittedNote: string;
	}

	let generateSeq = 0;
	let activeGenerate: PendingGenerate | null = null;
	let deferredUrlSync = false;

	function clearPendingTextTimers() {
		if (patientDebounceTimer !== null) {
			clearTimeout(patientDebounceTimer);
			patientDebounceTimer = null;
		}
		if (noteDebounceTimer !== null) {
			clearTimeout(noteDebounceTimer);
			noteDebounceTimer = null;
		}
		if (deferredFlushTimer !== null) {
			clearTimeout(deferredFlushTimer);
			deferredFlushTimer = null;
		}
	}

	onDestroy(() => {
		clearPendingTextTimers();
	});

	function normalizeOptionalNumber(value: number | null | undefined): number | null {
		if (value === null || value === undefined || Number.isNaN(value)) return null;
		return value;
	}

	function currentClientState(overrides?: {
		patientFilter?: string;
		noteFilter?: string;
	}): ReportClientQueryState {
		return {
			sortKey,
			sortDir,
			visibleCols,
			patientFilter: overrides?.patientFilter ?? patientFilter,
			noteFilter: overrides?.noteFilter ?? noteFilter,
			insuranceIds: insuranceFilter,
			labelIds: labelFilter,
			showFilters,
			followUpUrgency,
			followUpStart,
			followUpEnd,
			serviceDateStart,
			serviceDateEnd,
			billedMin: normalizeOptionalNumber(billedMin),
			billedMax: normalizeOptionalNumber(billedMax),
			noteStart,
			noteEnd,
			statusFilter
		};
	}

	function syncClientUrl() {
		if (activeGenerate !== null) {
			deferredUrlSync = true;
			return;
		}
		const currentUrl =
			typeof window !== 'undefined' ? new URL(window.location.href) : new URL(page.url);
		const nextUrl = buildReportShallowEditUrl(currentUrl, appliedScopeQuery, currentClientState());
		if (typeof window !== 'undefined' && nextUrl.href === window.location.href) {
			return;
		}
		replaceState(nextUrl, page.state);
	}

	function scheduleDeferredTextFlush() {
		if (deferredFlushTimer !== null) {
			clearTimeout(deferredFlushTimer);
		}
		deferredFlushTimer = setTimeout(() => {
			deferredFlushTimer = null;
			patientFilter = patientFilterRaw;
			noteFilter = noteFilterRaw;
			syncClientUrl();
		}, 150);
	}

	function handlePatientInput() {
		if (patientDebounceTimer !== null) {
			clearTimeout(patientDebounceTimer);
		}
		patientDebounceTimer = setTimeout(() => {
			patientDebounceTimer = null;
			patientFilter = patientFilterRaw;
			syncClientUrl();
		}, 150);
	}

	function handleNoteInput() {
		if (noteDebounceTimer !== null) {
			clearTimeout(noteDebounceTimer);
		}
		noteDebounceTimer = setTimeout(() => {
			noteDebounceTimer = null;
			noteFilter = noteFilterRaw;
			syncClientUrl();
		}, 150);
	}

	async function generateReport() {
		clearPendingTextTimers();
		const submittedPatient = patientFilterRaw;
		const submittedNote = noteFilterRaw;
		patientFilter = submittedPatient;
		noteFilter = submittedNote;

		const url = buildCompleteReportUrl(
			page.url,
			{
				showAll,
				startDate,
				endDate,
				includeClosed,
				dateMode,
				...currentClientState({
					patientFilter: submittedPatient,
					noteFilter: submittedNote
				})
			},
			data.today
		);

		const seq = ++generateSeq;
		activeGenerate = {
			seq,
			targetHref: url.href,
			submittedPatient: submittedPatient.trim(),
			submittedNote: submittedNote.trim()
		};
		deferredUrlSync = false;

		try {
			await goto(url);
		} finally {
			if (activeGenerate?.seq === seq) {
				const pending = activeGenerate;
				activeGenerate = null;
				const hasNewerText =
					patientFilterRaw.trim() !== pending.submittedPatient ||
					noteFilterRaw.trim() !== pending.submittedNote;
				if (hasNewerText || deferredUrlSync) {
					deferredUrlSync = false;
					scheduleDeferredTextFlush();
				}
			}
		}
	}

	afterNavigate((navigation) => {
		if (navigation.type === 'enter') return;

		const pending = activeGenerate;
		const targetHref = navigation.to?.url.href;

		if (
			pending !== null &&
			navigation.type === 'goto' &&
			targetHref !== undefined &&
			targetHref === pending.targetHref
		) {
			activeGenerate = null;
			appliedScopeQuery = extractAppliedReportScopeQuery(page.url.searchParams);
			startDate = data.startDate;
			endDate = data.endDate;
			showAll = data.showAll;
			includeClosed = data.includeClosed;
			dateMode = data.dateMode;

			const hasNewerText =
				patientFilterRaw.trim() !== pending.submittedPatient ||
				noteFilterRaw.trim() !== pending.submittedNote;
			if (hasNewerText || deferredUrlSync) {
				deferredUrlSync = false;
				scheduleDeferredTextFlush();
			}
			return;
		}

		// Link navigation, history traversal (Back/Forward), or superseded Generate
		activeGenerate = null;
		deferredUrlSync = false;
		clearPendingTextTimers();

		const browserUrl =
			typeof window !== 'undefined' ? new URL(window.location.href) : new URL(page.url);

		let sourceUrl: URL;
		if (!hasRecognizedReportQuery(browserUrl.searchParams)) {
			sourceUrl = new URL(page.url);
			if (typeof window !== 'undefined' && sourceUrl.href !== window.location.href) {
				replaceState(sourceUrl, page.state);
			}
		} else {
			sourceUrl = browserUrl;
		}

		const reseeded = parseExplicitReportQuery(sourceUrl.searchParams, data.today);
		appliedScopeQuery = extractAppliedReportScopeQuery(sourceUrl.searchParams);

		// Applied scope comes from server seed
		startDate = data.startDate;
		endDate = data.endDate;
		showAll = data.showAll;
		includeClosed = data.includeClosed;
		dateMode = data.dateMode;

		// Client view & filter fields come from the browser address (or redirected page.url)
		sortKey = reseeded.sortKey;
		sortDir = reseeded.sortDir;
		visibleCols = [...reseeded.visibleCols];
		patientFilter = reseeded.patientFilter;
		patientFilterRaw = reseeded.patientFilter;
		noteFilter = reseeded.noteFilter;
		noteFilterRaw = reseeded.noteFilter;
		insuranceFilter = [...reseeded.insuranceIds];
		labelFilter = [...reseeded.labelIds];
		showFilters = reseeded.showFilters;
		followUpUrgency = reseeded.followUpUrgency;
		followUpStart = reseeded.followUpStart;
		followUpEnd = reseeded.followUpEnd;
		serviceDateStart = reseeded.serviceDateStart;
		serviceDateEnd = reseeded.serviceDateEnd;
		billedMin = reseeded.billedMin;
		billedMax = reseeded.billedMax;
		noteStart = reseeded.noteStart;
		noteEnd = reseeded.noteEnd;
		statusFilter = reseeded.statusFilter;
		insSearchInput = '';
		lblSearchInput = '';
	});

	// -- column & sort actions -------------------------------------------------

	function applyPreset(p: ReportColumnPreset) {
		visibleCols = [...REPORT_PRESETS[p].cols];
		syncClientUrl();
	}

	function toggleCol(key: ReportColKey) {
		if (visibleCols.includes(key)) {
			if (visibleCols.length === 1) return;
			visibleCols = visibleCols.filter((k) => k !== key);
		} else {
			const order = REPORT_ALL_COLS.map((c) => c.key);
			visibleCols = order.filter((k) => visibleCols.includes(k) || k === key);
		}
		syncClientUrl();
	}

	function toggleSort(key: ReportColKey) {
		if (sortKey === key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
		else {
			sortKey = key;
			sortDir = 'asc';
		}
		syncClientUrl();
	}

	function sortAriaSort(key: ReportColKey): 'ascending' | 'descending' | 'none' {
		if (sortKey !== key) return 'none';
		return sortDir === 'asc' ? 'ascending' : 'descending';
	}

	function formatCurrency(value: number | null | undefined): string {
		if (value == null) return '$0.00';
		return (
			'$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
		);
	}

	function formatNoteTimestamp(iso: string): string {
		const d = new Date(iso);
		if (isNaN(d.getTime())) return '';
		return d.toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });
	}

	// -- follow-up urgency -----------------------------------------------------

	function daysFromToday(dateStr: string): number {
		const [y, m, d] = dateStr.split('-').map(Number);
		const due = new Date(y, (m ?? 1) - 1, d ?? 1);
		const now = new Date();
		const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
		return Math.round((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
	}

	function followUpBadge(dateStr: string | null): { label: string; cls: string } | null {
		if (!dateStr) return null;
		const diff = daysFromToday(dateStr);
		if (diff < 0) return { label: `${Math.abs(diff)}d overdue`, cls: 'badge preset-tonal-error' };
		if (diff === 0) return { label: 'Today', cls: 'badge preset-tonal-warning' };
		if (diff <= 7) return { label: `${diff}d`, cls: 'badge preset-tonal-warning' };
		return null;
	}

	// -- client filters --------------------------------------------------------

	function clearFilters() {
		clearPendingTextTimers();
		patientFilter = '';
		patientFilterRaw = '';
		noteFilter = '';
		noteFilterRaw = '';
		insuranceFilter = [];
		labelFilter = [];
		insSearchInput = '';
		lblSearchInput = '';
		followUpUrgency = 'all';
		followUpStart = '';
		followUpEnd = '';
		serviceDateStart = '';
		serviceDateEnd = '';
		billedMin = null;
		billedMax = null;
		noteStart = '';
		noteEnd = '';
		statusFilter = 'all';
		syncClientUrl();
	}

	const availableInsurances = $derived.by(() => {
		const map = new Map<number, string>();
		for (const r of data.reportData as ReportRow[]) {
			for (const ins of r.insurances) map.set(ins.id, ins.name);
		}
		return Array.from(map.entries())
			.map(([id, name]) => ({ id, name }))
			.sort((a, b) => a.name.localeCompare(b.name));
	});

	const availableLabels = $derived.by(() => {
		const map = new Map<number, { name: string; bg: string; txt: string }>();
		for (const r of data.reportData as ReportRow[]) {
			for (const lbl of r.labels) {
				map.set(lbl.id, { name: lbl.label_name, bg: lbl.bg_color, txt: lbl.txt_color });
			}
		}
		return Array.from(map.entries())
			.map(([id, v]) => ({ id, ...v }))
			.sort((a, b) => a.name.localeCompare(b.name));
	});

	function formatSelectedInsuranceName(id: number): string {
		const fromRows = availableInsurances.find((i) => i.id === id);
		if (fromRows) return fromRows.name;
		const fromLookup = data.catalogLookups?.insurances.names[id];
		if (fromLookup) return fromLookup;
		const status = data.catalogLookups?.insurances.status;
		if (status === 'access_limited') return `#${id} (access limited)`;
		if (status === 'error') return `#${id} (lookup failed)`;
		return `#${id} (not found)`;
	}

	function formatSelectedLabelName(id: number): string {
		const fromRows = availableLabels.find((l) => l.id === id);
		if (fromRows) return fromRows.name;
		const fromLookup = data.catalogLookups?.labels.names[id];
		if (fromLookup) return fromLookup;
		const status = data.catalogLookups?.labels.status;
		if (status === 'access_limited') return `#${id} (access limited)`;
		if (status === 'error') return `#${id} (lookup failed)`;
		return `#${id} (not found)`;
	}

	type FilterChip = { key: string; label: string; clear: () => void };

	const activeFilterChips = $derived.by<FilterChip[]>(() => {
		const chips: FilterChip[] = [];
		const minVal = normalizeOptionalNumber(billedMin);
		const maxVal = normalizeOptionalNumber(billedMax);

		if (patientFilter.trim())
			chips.push({
				key: 'patient',
				label: `Patient: "${patientFilter.trim()}"`,
				clear: () => {
					patientFilter = '';
					patientFilterRaw = '';
					syncClientUrl();
				}
			});
		if (noteFilter.trim())
			chips.push({
				key: 'note',
				label: `Note: "${noteFilter.trim()}"`,
				clear: () => {
					noteFilter = '';
					noteFilterRaw = '';
					syncClientUrl();
				}
			});
		if (statusFilter !== 'all')
			chips.push({
				key: 'status',
				label: `Status: ${statusFilter === 'open' ? 'Open' : 'Closed'}`,
				clear: () => {
					statusFilter = 'all';
					syncClientUrl();
				}
			});
		if (followUpUrgency !== 'all') {
			chips.push({
				key: 'fuu',
				label: `Follow-up: ${REPORT_FOLLOW_UP_URGENCY_LABELS[followUpUrgency]}`,
				clear: () => {
					followUpUrgency = 'all';
					syncClientUrl();
				}
			});
		}
		if (followUpStart || followUpEnd)
			chips.push({
				key: 'fud',
				label: `Follow-up: ${followUpStart || '...'} to ${followUpEnd || '...'}`,
				clear: () => {
					followUpStart = '';
					followUpEnd = '';
					syncClientUrl();
				}
			});
		if (serviceDateStart || serviceDateEnd)
			chips.push({
				key: 'sd',
				label: `Service: ${serviceDateStart || '...'} to ${serviceDateEnd || '...'}`,
				clear: () => {
					serviceDateStart = '';
					serviceDateEnd = '';
					syncClientUrl();
				}
			});
		if (minVal !== null || maxVal !== null) {
			const min = minVal === null ? '$0' : `$${minVal}`;
			const max = maxVal === null ? 'no limit' : `$${maxVal}`;
			chips.push({
				key: 'billed',
				label: `Billed: ${min} to ${max}`,
				clear: () => {
					billedMin = null;
					billedMax = null;
					syncClientUrl();
				}
			});
		}
		if (noteStart || noteEnd)
			chips.push({
				key: 'nd',
				label: `Note date: ${noteStart || '...'} to ${noteEnd || '...'}`,
				clear: () => {
					noteStart = '';
					noteEnd = '';
					syncClientUrl();
				}
			});
		for (const id of insuranceFilter) {
			chips.push({
				key: `ins_${id}`,
				label: `Insurance: ${formatSelectedInsuranceName(id)}`,
				clear: () => {
					insuranceFilter = insuranceFilter.filter((i) => i !== id);
					syncClientUrl();
				}
			});
		}
		for (const id of labelFilter) {
			chips.push({
				key: `lbl_${id}`,
				label: `Label: ${formatSelectedLabelName(id)}`,
				clear: () => {
					labelFilter = labelFilter.filter((l) => l !== id);
					syncClientUrl();
				}
			});
		}
		return chips;
	});

	const hasActiveFilters = $derived(activeFilterChips.length > 0);

	function exportCsv() {
		const headers = REPORT_ALL_COLS.filter((c) => visibleCols.includes(c.key)).map((c) => c.label);
		const rows = sortedRows.map((r) =>
			visibleCols
				.map((col) => {
					switch (col) {
						case 'patient':
							return r.patient ? `"${r.patient.last_name}, ${r.patient.first_name}"` : '';
						case 'service_date':
							return r.service_start_date ? formatDate(r.service_start_date) : '';
						case 'follow_up_date':
							return r.follow_up_date ? formatDate(r.follow_up_date) : '';
						case 'billed':
							return r.billed_amount != null ? r.billed_amount.toFixed(2) : '0.00';
						case 'insurances':
							return `"${r.insurances.map((i) => i.name).join('; ')}"`;
						case 'labels':
							return `"${r.labels.map((l) => l.label_name).join('; ')}"`;
						case 'last_note':
							return r.last_note ? `"${r.last_note.note.replace(/"/g, '""')}"` : '';
						case 'status':
							return r.is_closed ? 'Closed' : 'Open';
						default:
							return '';
					}
				})
				.join(',')
		);
		const csv = [headers.join(','), ...rows].join('\n');
		const blob = new Blob([csv], { type: 'text/csv' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `denials-tracker-report-${data.today}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}

	let filteredInsItems = $derived(
		insSearchInput
			? availableInsurances.filter((ins) =>
					ins.name.toLowerCase().includes(insSearchInput.toLowerCase())
				)
			: availableInsurances
	);
	let filteredLblItems = $derived(
		lblSearchInput
			? availableLabels.filter((lbl) =>
					lbl.name.toLowerCase().includes(lblSearchInput.toLowerCase())
				)
			: availableLabels
	);

	let insCollection = $derived(
		new ListCollection({
			items: filteredInsItems,
			itemToValue: (item) => String(item.id),
			itemToString: (item) => item.name
		})
	);
	let lblCollection = $derived(
		new ListCollection({
			items: filteredLblItems,
			itemToValue: (item) => String(item.id),
			itemToString: (item) => item.name
		})
	);

	let insSelectedValues = $derived(insuranceFilter.map(String));
	let lblSelectedValues = $derived(labelFilter.map(String));

	function patientDisplay(r: ReportRow): string {
		if (!r.patient) return '';
		return `${r.patient.last_name}, ${r.patient.first_name}`;
	}

	function insurancesText(r: ReportRow): string {
		return r.insurances
			.map((i) => i.name)
			.sort((a, b) => a.localeCompare(b))
			.join(', ');
	}

	function labelsText(r: ReportRow): string {
		return r.labels
			.map((l) => l.label_name)
			.sort((a, b) => a.localeCompare(b))
			.join(', ');
	}

	const filteredRows = $derived.by(() => {
		const rows = data.reportData as ReportRow[];
		const pf = patientFilter.trim().toLowerCase();
		const nf = noteFilter.trim().toLowerCase();
		const minVal = normalizeOptionalNumber(billedMin);
		const maxVal = normalizeOptionalNumber(billedMax);

		return rows.filter((r) => {
			if (pf && !patientDisplay(r).toLowerCase().includes(pf)) return false;
			if (nf) {
				const text = (r.last_note?.note ?? '').toLowerCase();
				const user = (r.last_note?.username ?? '').toLowerCase();
				if (!text.includes(nf) && !user.includes(nf)) return false;
			}
			if (insuranceFilter.length > 0) {
				const ids = new Set(r.insurances.map((i) => i.id));
				if (!insuranceFilter.some((id) => ids.has(id))) return false;
			}
			if (labelFilter.length > 0) {
				const ids = new Set(r.labels.map((l) => l.id));
				if (!labelFilter.some((id) => ids.has(id))) return false;
			}
			if (followUpUrgency !== 'all') {
				if (followUpUrgency === 'none') {
					if (r.follow_up_date) return false;
				} else {
					if (!r.follow_up_date) return false;
					const diff = daysFromToday(r.follow_up_date);
					if (followUpUrgency === 'overdue' && diff >= 0) return false;
					if (followUpUrgency === 'today' && diff !== 0) return false;
					if (followUpUrgency === 'this_week' && (diff < 0 || diff > 7)) return false;
					if (followUpUrgency === 'upcoming' && diff <= 7) return false;
				}
			}
			if (followUpStart || followUpEnd) {
				if (!r.follow_up_date) return false;
				if (followUpStart && r.follow_up_date < followUpStart) return false;
				if (followUpEnd && r.follow_up_date > followUpEnd) return false;
			}
			if (serviceDateStart && (r.service_start_date ?? '') < serviceDateStart) return false;
			if (serviceDateEnd && (r.service_start_date ?? '') > serviceDateEnd) return false;
			if (minVal !== null && (r.billed_amount ?? 0) < minVal) return false;
			if (maxVal !== null && (r.billed_amount ?? 0) > maxVal) return false;
			if (noteStart || noteEnd) {
				const noteDate = r.last_note?.created_at?.slice(0, 10) ?? '';
				if (!noteDate) return false;
				if (noteStart && noteDate < noteStart) return false;
				if (noteEnd && noteDate > noteEnd) return false;
			}
			if (statusFilter !== 'all') {
				if (statusFilter === 'open' && r.is_closed) return false;
				if (statusFilter === 'closed' && !r.is_closed) return false;
			}
			return true;
		});
	});

	const sortedRows = $derived.by(() => {
		const rows = [...filteredRows];
		const dir = sortDir === 'asc' ? 1 : -1;
		rows.sort((a, b) => {
			switch (sortKey) {
				case 'patient':
					return patientDisplay(a).localeCompare(patientDisplay(b)) * dir;
				case 'service_date':
					return (a.service_start_date ?? '').localeCompare(b.service_start_date ?? '') * dir;
				case 'follow_up_date': {
					const aDate = a.follow_up_date ?? null;
					const bDate = b.follow_up_date ?? null;
					if (!aDate && !bDate) return 0;
					if (!aDate) return 1;
					if (!bDate) return -1;
					return aDate.localeCompare(bDate) * dir;
				}
				case 'billed':
					return ((a.billed_amount ?? 0) - (b.billed_amount ?? 0)) * dir;
				case 'insurances':
					return insurancesText(a).localeCompare(insurancesText(b)) * dir;
				case 'labels':
					return labelsText(a).localeCompare(labelsText(b)) * dir;
				case 'last_note':
					return (a.last_note?.created_at ?? '').localeCompare(b.last_note?.created_at ?? '') * dir;
				case 'status':
					return (Number(a.is_closed) - Number(b.is_closed)) * dir;
				default:
					return 0;
			}
		});
		return rows;
	});

	const colSpan = $derived(visibleCols.length);

	$effect(() => {
		updateChatContext({
			route: '/report',
			pageData: {
				startDate: data.startDate,
				endDate: data.endDate,
				includeClosed: data.includeClosed,
				dateMode: data.dateMode,
				recordCount: data.reportData.length,
				filteredCount: sortedRows.length
			}
		});
	});
</script>

<svelte:head>
	<title>Report | Denials Tracker</title>
</svelte:head>

{#snippet sortIndicator()}
	{#if sortDir === 'asc'}
		<ArrowUp class="h-3 w-3" />
	{:else}
		<ArrowDown class="h-3 w-3" />
	{/if}
{/snippet}

<div class="space-y-6">
	<!-- Page header -->
	<header class="flex items-end justify-between gap-4">
		<div>
			<h1 class="text-2xl font-bold tracking-tight text-surface-900">Report</h1>
			<p class="text-sm text-surface-500">Denial records for the selected date range.</p>
		</div>
		<div class="no-print flex gap-2">
			{#if (page.data as any).effectivePermissions?.['kpi.read.self'] || (page.data as any).effectivePermissions?.['kpi.read.team'] || (page.data as any).effectivePermissions?.['kpi.read.all']}
				<a href="/report/kpis" class="btn preset-tonal-primary btn-sm">KPI Dashboard</a>
			{/if}
			{#if canExport}
				<button class="btn preset-tonal btn-sm" onclick={exportCsv}>Export CSV</button>
			{/if}
			<button class="btn preset-tonal btn-sm" onclick={() => window.print()}>Print</button>
		</div>
	</header>

	<!-- Data Source card (server-side, requires Generate) -->
	<div class="no-print space-y-3 card border border-surface-200 bg-white p-4 shadow-sm">
		<h2 class="text-xs font-semibold tracking-wide text-surface-500 uppercase">Data Source</h2>
		<div class="flex flex-wrap items-end gap-4">
			<!-- Date Mode -->
			<div class="flex flex-col gap-1">
				<span class="text-xs font-medium text-surface-600">Date Mode</span>
				<div class="flex gap-1">
					{#each [{ v: 'service', l: 'Service Date' }, { v: 'lastNote', l: 'Last Note' }] as item (item.v)}
						<button
							type="button"
							onclick={() => {
								dateMode = item.v as ReportDateMode;
							}}
							class="btn btn-sm {dateMode === item.v
								? 'preset-tonal-primary'
								: 'hover:preset-tonal'}">{item.l}</button
						>
					{/each}
				</div>
			</div>

			<!-- Quick Range -->
			<div class="flex flex-col gap-1">
				<span class="text-xs font-medium text-surface-600">Quick Range</span>
				<div class="flex flex-wrap gap-1">
					<button
						type="button"
						onclick={() => {
							showAll = true;
						}}
						class="btn btn-sm {showAll ? 'preset-tonal-primary' : 'hover:preset-tonal'}">All</button
					>
					{#each REPORT_DATE_PRESETS as key (key)}
						<button
							type="button"
							onclick={() => {
								showAll = false;
								applyDatePreset(key);
							}}
							class="btn btn-sm {!showAll && activeDatePreset === key
								? 'preset-tonal-primary'
								: 'hover:preset-tonal'}">{REPORT_DATE_PRESET_LABELS[key]}</button
						>
					{/each}
				</div>
			</div>

			<!-- Start / End dates -->
			<div class="flex gap-3 {showAll ? 'pointer-events-none opacity-40' : ''}">
				<label class="label">
					<span class="label-text text-xs">Start Date</span>
					<input
						id="startDate"
						type="date"
						bind:value={startDate}
						disabled={showAll}
						oninput={() => (showAll = false)}
						class="input text-sm"
					/>
				</label>
				<label class="label">
					<span class="label-text text-xs">End Date</span>
					<input
						id="endDate"
						type="date"
						bind:value={endDate}
						disabled={showAll}
						oninput={() => (showAll = false)}
						class="input text-sm"
					/>
				</label>
			</div>

			<!-- Include Closed -->
			<label class="flex items-center gap-2 pb-1.5 text-sm text-surface-700">
				<input type="checkbox" bind:checked={includeClosed} class="rounded-base" />
				Include Closed
			</label>

			<!-- Generate -->
			<button
				type="button"
				onclick={generateReport}
				class="mb-0.5 btn self-end preset-filled-primary-500 btn-sm"
			>
				Generate Report
			</button>
		</div>
	</div>

	<!-- Filters & View card (client-side, instant) -->
	<div
		class="no-print relative z-20 space-y-3 card border border-surface-200 bg-white p-4 shadow-sm"
	>
		<div class="flex items-center justify-between gap-2">
			<h2 class="text-xs font-semibold tracking-wide text-surface-500 uppercase">Filters & View</h2>
			<div class="flex items-center gap-2">
				<span class="text-sm text-surface-500">
					Showing <strong class="text-surface-700">{sortedRows.length}</strong> of
					<strong class="text-surface-700">{data.reportData.length}</strong>
				</span>
				{#if hasActiveFilters}
					<button type="button" class="btn preset-tonal-error btn-sm" onclick={clearFilters}
						>Clear all</button
					>
				{/if}
				<button
					type="button"
					class="btn preset-tonal btn-sm"
					onclick={() => {
						showFilters = !showFilters;
						syncClientUrl();
					}}
				>
					{showFilters ? 'Hide Filters' : 'Filters'}
				</button>
			</div>
		</div>

		{#if showFilters}
			<div class="space-y-3 border-t border-surface-100 pt-3">
				<!-- Row 1: Search + Status -->
				<div class="flex flex-wrap gap-3">
					<label class="label min-w-40 flex-1">
						<span class="label-text text-xs">Patient</span>
						<input
							type="text"
							bind:value={patientFilterRaw}
							oninput={handlePatientInput}
							placeholder="Search by name..."
							class="input text-sm"
						/>
					</label>
					<label class="label min-w-40 flex-1">
						<span class="label-text text-xs">Note</span>
						<input
							type="text"
							bind:value={noteFilterRaw}
							oninput={handleNoteInput}
							placeholder="Search notes..."
							class="input text-sm"
						/>
					</label>
					<div class="flex flex-col gap-1">
						<span class="text-xs font-medium text-surface-600">Status</span>
						<div class="flex gap-1">
							{#each [{ v: 'all', l: 'All' }, { v: 'open', l: 'Open' }, { v: 'closed', l: 'Closed' }] as item (item.v)}
								<button
									type="button"
									onclick={() => {
										statusFilter = item.v as ReportStatusFilter;
										syncClientUrl();
									}}
									class="btn btn-sm {statusFilter === item.v
										? 'preset-tonal-primary'
										: 'hover:preset-tonal'}">{item.l}</button
								>
							{/each}
						</div>
					</div>
				</div>

				<!-- Row 2: Insurance + Labels + Follow-up urgency -->
				<div class="flex flex-wrap gap-3">
					<div class="flex min-w-48 flex-1 flex-col gap-1">
						<span class="text-xs font-medium text-surface-600">
							Insurance{insuranceFilter.length > 0 ? ` (${insuranceFilter.length})` : ''}
						</span>
						<Combobox
							collection={insCollection}
							multiple={true}
							value={insSelectedValues}
							onValueChange={(details) => {
								insuranceFilter = details.value.map(Number);
								syncClientUrl();
							}}
							inputValue={insSearchInput}
							onInputValueChange={(details) => {
								insSearchInput = details.inputValue;
							}}
							openOnClick={true}
							selectionBehavior="clear"
							placeholder="Filter by insurance..."
							closeOnSelect={false}
						>
							<Combobox.Control>
								<Combobox.Input
									class="input w-full bg-white text-sm placeholder:text-surface-400 focus:outline-none"
								/>
							</Combobox.Control>
							<Combobox.Positioner>
								<Combobox.Content
									class="z-50 max-h-48 overflow-auto rounded-container border border-surface-200 bg-white shadow-lg"
								>
									{#each filteredInsItems as ins (ins.id)}
										<Combobox.Item
											item={ins}
											class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-surface-100 data-highlighted:bg-surface-100"
										>
											<Combobox.ItemIndicator>
												<Check class="h-3.5 w-3.5 text-primary-600" strokeWidth={2.5} />
											</Combobox.ItemIndicator>
											<Combobox.ItemText>{ins.name}</Combobox.ItemText>
										</Combobox.Item>
									{/each}
									{#if filteredInsItems.length === 0}
										<div class="px-3 py-2 text-sm text-surface-400">No insurances found</div>
									{/if}
								</Combobox.Content>
							</Combobox.Positioner>
						</Combobox>
					</div>

					<div class="flex min-w-48 flex-1 flex-col gap-1">
						<span class="text-xs font-medium text-surface-600">
							Labels{labelFilter.length > 0 ? ` (${labelFilter.length})` : ''}
						</span>
						<Combobox
							collection={lblCollection}
							multiple={true}
							value={lblSelectedValues}
							onValueChange={(details) => {
								labelFilter = details.value.map(Number);
								syncClientUrl();
							}}
							inputValue={lblSearchInput}
							onInputValueChange={(details) => {
								lblSearchInput = details.inputValue;
							}}
							openOnClick={true}
							selectionBehavior="clear"
							placeholder="Filter by label..."
							closeOnSelect={false}
						>
							<Combobox.Control>
								<Combobox.Input
									class="input w-full bg-white text-sm placeholder:text-surface-400 focus:outline-none"
								/>
							</Combobox.Control>
							<Combobox.Positioner>
								<Combobox.Content
									class="z-50 max-h-48 overflow-auto rounded-container border border-surface-200 bg-white shadow-lg"
								>
									{#each filteredLblItems as lbl (lbl.id)}
										<Combobox.Item
											item={lbl}
											class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-surface-100 data-highlighted:bg-surface-100"
										>
											<Combobox.ItemIndicator>
												<Check class="h-3.5 w-3.5 text-primary-600" strokeWidth={2.5} />
											</Combobox.ItemIndicator>
											<Combobox.ItemText>
												<span
													class="rounded-base px-2 py-0.5 text-xs"
													style="background-color: {lbl.bg}; color: {lbl.txt};">{lbl.name}</span
												>
											</Combobox.ItemText>
										</Combobox.Item>
									{/each}
									{#if filteredLblItems.length === 0}
										<div class="px-3 py-2 text-sm text-surface-400">No labels found</div>
									{/if}
								</Combobox.Content>
							</Combobox.Positioner>
						</Combobox>
					</div>

					<label class="label min-w-40 flex-1">
						<span class="label-text text-xs">Follow-up Urgency</span>
						<select class="select text-sm" bind:value={followUpUrgency} onchange={syncClientUrl}>
							<option value="all">All urgency</option>
							<option value="overdue">Overdue</option>
							<option value="today">Due Today</option>
							<option value="this_week">Due This Week</option>
							<option value="upcoming">Upcoming (&gt;7d)</option>
							<option value="none">No Date Set</option>
						</select>
					</label>
				</div>

				<!-- More filters toggle -->
				<button
					type="button"
					class="-ml-1 btn btn-sm text-surface-500 hover:preset-tonal"
					onclick={() => (showMoreFilters = !showMoreFilters)}
				>
					{#if showMoreFilters}
						<ChevronUp class="h-3 w-3" />
						Fewer filters
					{:else}
						<ChevronDown class="h-3 w-3" />
						More filters
					{/if}
				</button>

				{#if showMoreFilters}
					<div
						class="grid grid-cols-2 gap-3 rounded-base border border-surface-100 bg-surface-50 p-3 sm:grid-cols-4"
					>
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-surface-600">Service Date From</span>
							<input
								type="date"
								bind:value={serviceDateStart}
								onchange={syncClientUrl}
								class="input text-xs"
							/>
						</div>
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-surface-600">Service Date To</span>
							<input
								type="date"
								bind:value={serviceDateEnd}
								onchange={syncClientUrl}
								class="input text-xs"
							/>
						</div>
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-surface-600">Billed Min ($)</span>
							<input
								type="number"
								bind:value={billedMin}
								oninput={syncClientUrl}
								placeholder="0.00"
								min="0"
								step="0.01"
								class="input text-xs"
							/>
						</div>
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-surface-600">Billed Max ($)</span>
							<input
								type="number"
								bind:value={billedMax}
								oninput={syncClientUrl}
								placeholder="no limit"
								min="0"
								step="0.01"
								class="input text-xs"
							/>
						</div>
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-surface-600">Follow-up From</span>
							<input
								type="date"
								bind:value={followUpStart}
								onchange={syncClientUrl}
								class="input text-xs"
							/>
						</div>
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-surface-600">Follow-up To</span>
							<input
								type="date"
								bind:value={followUpEnd}
								onchange={syncClientUrl}
								class="input text-xs"
							/>
						</div>
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-surface-600">Note Date From</span>
							<input
								type="date"
								bind:value={noteStart}
								onchange={syncClientUrl}
								class="input text-xs"
							/>
						</div>
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-surface-600">Note Date To</span>
							<input
								type="date"
								bind:value={noteEnd}
								onchange={syncClientUrl}
								class="input text-xs"
							/>
						</div>
					</div>
				{/if}
			</div>
		{/if}

		<!-- Preset + Column picker bar -->
		<div
			class="flex flex-wrap items-center gap-2 {showFilters
				? 'border-t border-surface-100 pt-3'
				: ''}"
		>
			<span class="text-xs font-semibold tracking-wide text-surface-500 uppercase">Preset:</span>
			{#each Object.entries(REPORT_PRESETS) as [key, preset] (key)}
				<button
					type="button"
					onclick={() => applyPreset(key as ReportColumnPreset)}
					class="btn btn-sm {activePreset === key ? 'preset-tonal-primary' : 'hover:preset-tonal'}"
					>{preset.label}</button
				>
			{/each}
			<Popover>
				<Popover.Trigger class="ml-1 btn preset-tonal btn-sm">
					Columns ({visibleCols.length})
					<ChevronDown class="ml-1 h-3 w-3 shrink-0" />
				</Popover.Trigger>
				<Popover.Positioner class="z-50">
					<Popover.Content
						class="w-48 rounded-container border border-surface-200 bg-white py-2 shadow-lg"
					>
						{#each REPORT_ALL_COLS as col (col.key)}
							<label
								class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-surface-50"
							>
								<input
									type="checkbox"
									checked={visibleCols.includes(col.key)}
									disabled={visibleCols.length === 1 && visibleCols.includes(col.key)}
									onchange={() => toggleCol(col.key)}
									class="rounded-base"
								/>
								{col.label}
							</label>
						{/each}
					</Popover.Content>
				</Popover.Positioner>
			</Popover>
		</div>

		<!-- Active filter chips -->
		{#if hasActiveFilters}
			<div class="flex flex-wrap gap-1.5" data-testid="report-active-filter-chips">
				{#each activeFilterChips as chip (chip.key)}
					<span class="badge flex items-center gap-0.5 preset-tonal-primary text-xs">
						{chip.label}
						<button
							type="button"
							onclick={chip.clear}
							class="ml-0.5 rounded-full px-0.5 hover:bg-primary-200 focus:outline-none"
							aria-label="Remove {chip.label}">&times;</button
						>
					</span>
				{/each}
			</div>
		{/if}
	</div>

	<!-- Table -->
	<div class="table-wrap">
		<table class="table caption-bottom">
			<thead class="sticky top-0 z-10 bg-white">
				<tr class="border-b border-surface-200">
					{#if visibleCols.includes('patient')}
						<th
							aria-sort={sortAriaSort('patient')}
							class="px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-surface-600 uppercase"
						>
							<button type="button" class="sort-btn" onclick={() => toggleSort('patient')}>
								Patient{#if sortKey === 'patient'}
									<span class="text-primary-500">{@render sortIndicator()}</span>{/if}
							</button>
						</th>
					{/if}
					{#if visibleCols.includes('service_date')}
						<th
							aria-sort={sortAriaSort('service_date')}
							class="px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-surface-600 uppercase"
						>
							<button type="button" class="sort-btn" onclick={() => toggleSort('service_date')}>
								Service Date{#if sortKey === 'service_date'}
									<span class="text-primary-500">{@render sortIndicator()}</span>{/if}
							</button>
						</th>
					{/if}
					{#if visibleCols.includes('follow_up_date')}
						<th
							aria-sort={sortAriaSort('follow_up_date')}
							class="px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-surface-600 uppercase"
						>
							<button type="button" class="sort-btn" onclick={() => toggleSort('follow_up_date')}>
								Follow-up{#if sortKey === 'follow_up_date'}
									<span class="text-primary-500">{@render sortIndicator()}</span>{/if}
							</button>
						</th>
					{/if}
					{#if visibleCols.includes('billed')}
						<th
							aria-sort={sortAriaSort('billed')}
							class="px-3 py-2.5 text-right text-xs font-semibold tracking-wide text-surface-600 uppercase"
						>
							<button type="button" class="sort-btn" onclick={() => toggleSort('billed')}>
								Billed{#if sortKey === 'billed'}
									<span class="text-primary-500">{@render sortIndicator()}</span>{/if}
							</button>
						</th>
					{/if}
					{#if visibleCols.includes('insurances')}
						<th
							aria-sort={sortAriaSort('insurances')}
							class="px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-surface-600 uppercase"
						>
							<button type="button" class="sort-btn" onclick={() => toggleSort('insurances')}>
								Insurance{#if sortKey === 'insurances'}
									<span class="text-primary-500">{@render sortIndicator()}</span>{/if}
							</button>
						</th>
					{/if}
					{#if visibleCols.includes('labels')}
						<th
							aria-sort={sortAriaSort('labels')}
							class="px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-surface-600 uppercase"
						>
							<button type="button" class="sort-btn" onclick={() => toggleSort('labels')}>
								Labels{#if sortKey === 'labels'}
									<span class="text-primary-500">{@render sortIndicator()}</span>{/if}
							</button>
						</th>
					{/if}
					{#if visibleCols.includes('last_note')}
						<th
							aria-sort={sortAriaSort('last_note')}
							class="px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-surface-600 uppercase"
						>
							<button type="button" class="sort-btn" onclick={() => toggleSort('last_note')}>
								Last Note{#if sortKey === 'last_note'}
									<span class="text-primary-500">{@render sortIndicator()}</span>{/if}
							</button>
						</th>
					{/if}
					{#if visibleCols.includes('status')}
						<th
							aria-sort={sortAriaSort('status')}
							class="px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-surface-600 uppercase"
						>
							<button type="button" class="sort-btn" onclick={() => toggleSort('status')}>
								Status{#if sortKey === 'status'}
									<span class="text-primary-500">{@render sortIndicator()}</span>{/if}
							</button>
						</th>
					{/if}
				</tr>
			</thead>
			<tbody class="[&>tr]:hover:preset-tonal-primary">
				{#each sortedRows as row (row.id)}
					<tr class="border-b border-surface-100 align-top">
						{#if visibleCols.includes('patient')}
							<td class="px-3 py-2.5">
								{#if row.patient}
									<a
										href="/record/{row.patient.id}"
										class="font-medium text-primary-700 hover:underline"
									>
										{row.patient.last_name}, {row.patient.first_name}
									</a>
									<span class="block text-xs text-surface-400"
										>{formatDate(row.patient.date_of_birth)}</span
									>
								{/if}
							</td>
						{/if}
						{#if visibleCols.includes('service_date')}
							<td class="px-3 py-2.5 text-sm whitespace-nowrap"
								>{formatDate(row.service_start_date)}</td
							>
						{/if}
						{#if visibleCols.includes('follow_up_date')}
							<td class="px-3 py-2.5 whitespace-nowrap">
								{#if row.follow_up_date}
									{@const badge = followUpBadge(row.follow_up_date)}
									<div class="flex flex-col gap-0.5">
										<span class="text-sm">{formatDate(row.follow_up_date)}</span>
										{#if badge}
											<span class="{badge.cls} w-fit text-xs">{badge.label}</span>
										{/if}
									</div>
								{/if}
							</td>
						{/if}
						{#if visibleCols.includes('billed')}
							<td class="px-3 py-2.5 text-right text-sm whitespace-nowrap tabular-nums"
								>{formatCurrency(row.billed_amount)}</td
							>
						{/if}
						{#if visibleCols.includes('insurances')}
							<td class="px-3 py-2.5 text-sm">
								{#if row.insurances.length}
									{row.insurances.map((i) => i.name).join(', ')}
								{/if}
							</td>
						{/if}
						{#if visibleCols.includes('labels')}
							<td class="px-3 py-2.5">
								{#if row.labels.length}
									<div class="flex flex-wrap gap-1">
										{#each row.labels as lbl}
											<span
												class="rounded-base px-2 py-0.5 text-xs"
												style="background-color: {lbl.bg_color}; color: {lbl.txt_color};"
												>{lbl.label_name}</span
											>
										{/each}
									</div>
								{/if}
							</td>
						{/if}
						{#if visibleCols.includes('last_note')}
							<td class="max-w-xs px-3 py-2.5">
								{#if row.last_note}
									<p class="line-clamp-2 text-xs text-surface-700">
										<span class="whitespace-nowrap text-surface-400"
											>{formatNoteTimestamp(row.last_note.created_at)}</span
										>
										<span class="font-medium text-surface-600"
											>{row.last_note.username ?? 'unknown'}:</span
										>
										{row.last_note.note}
									</p>
								{/if}
							</td>
						{/if}
						{#if visibleCols.includes('status')}
							<td class="px-3 py-2.5 whitespace-nowrap">
								{#if row.is_closed}
									<span class="badge preset-tonal-surface text-xs">Closed</span>
								{:else}
									<span class="badge preset-tonal-success text-xs">Open</span>
								{/if}
							</td>
						{/if}
					</tr>
				{:else}
					<tr>
						<td colspan={colSpan}>
							<div
								class="rounded-container border-2 border-dashed border-surface-200 p-8 text-center"
							>
								<p class="text-sm text-surface-500">
									{#if data.reportData.length === 0 && data.dateMode === 'lastNote'}
										No denials with notes found in this date range.
									{:else if data.reportData.length === 0}
										No denials found in this date range.
									{:else}
										No records match the selected filters.
									{/if}
								</p>
							</div>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</div>

<style>
	@media print {
		.no-print {
			display: none !important;
		}
		table {
			font-size: 11px;
		}
		th,
		td {
			padding: 4px 6px;
		}
	}

	.sort-btn {
		all: unset;
		cursor: pointer;
		user-select: none;
		font-weight: inherit;
		font-size: inherit;
		line-height: inherit;
	}

	.sort-btn:focus-visible {
		outline: 2px solid var(--color-primary-500);
		outline-offset: 2px;
		border-radius: 2px;
	}
</style>
