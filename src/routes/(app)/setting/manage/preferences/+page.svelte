<script lang="ts">
	import { enhance } from '$app/forms';
	import { untrack } from 'svelte';
	import DefaultViewCardShell, {
		type DefaultViewFeedback
	} from '$lib/components/settings/DefaultViewCardShell.svelte';
	import type {
		AuthorizationsDefaultView,
		DefaultViewRenewalKind
	} from '$lib/authorization/defaultView';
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
	import {
		BUILT_IN_REPORT_DEFAULT_VIEW,
		canonicalizeReportColumns,
		deriveReportColumnPreset,
		type ReportDefaultView
	} from '$lib/report/defaultView';
	import {
		REPORT_ALL_COLS,
		REPORT_FOLLOW_UP_URGENCIES,
		REPORT_FOLLOW_UP_URGENCY_LABELS,
		REPORT_PRESETS,
		type ReportColKey,
		type ReportColumnPreset,
		type ReportDateMode,
		type ReportDateRangeKind,
		type ReportFollowUpUrgency,
		type ReportSortDirection,
		type ReportStatusFilter
	} from '$lib/report/types';
	import { toastSuccess, toastError } from '$lib/toast';

	const STANDARD_PAGE_SIZES = [25, 50, 100] as const;

	let { data } = $props();
	let genericActionError = $state<string | null>(null);

	let userValues = $derived(
		new Map(data.userPreferences.map((up) => [up.preference_id, up.user_value]))
	);

	let authDefault = $derived(data.authorizationDefaultView);
	let reportDefault = $derived(data.reportDefaultView);
	let hasDefaultViewCards = $derived(Boolean(authDefault || reportDefault));

	// -- Authorizations card drafts (isolated from Report refreshes) -----------

	function readAuthDrafts(view: AuthorizationsDefaultView | null | undefined) {
		return {
			facilityId:
				view?.facilityId !== null && view?.facilityId !== undefined ? String(view.facilityId) : '',
			insuranceId:
				view?.insuranceId !== null && view?.insuranceId !== undefined
					? String(view.insuranceId)
					: '',
			closed: (view?.closed ?? 'all') as ClosedFilter,
			status: (view?.status ?? '') as AuthorizationStatus | '',
			progress: (view?.progress ?? '') as RenewalProgress | '',
			renewalWindowKind: (view?.renewalWindow.kind ?? 'none') as DefaultViewRenewalKind,
			renewFrom: view?.renewalWindow.kind === 'custom' ? (view.renewalWindow.from ?? '') : '',
			renewTo: view?.renewalWindow.kind === 'custom' ? (view.renewalWindow.through ?? '') : '',
			sortKey: (view?.sort?.key ?? '') as AuthorizationSortKey | '',
			sortDir: (view?.sort?.dir ?? 'asc') as AuthorizationSortDirection,
			pageSize: String(view?.pageSize ?? 25)
		};
	}

	const initialAuth = untrack(() => readAuthDrafts(data.authorizationDefaultView?.effectiveView));
	let facilityId = $state(initialAuth.facilityId);
	let insuranceId = $state(initialAuth.insuranceId);
	let closed = $state<ClosedFilter>(initialAuth.closed);
	let status = $state<AuthorizationStatus | ''>(initialAuth.status);
	let progress = $state<RenewalProgress | ''>(initialAuth.progress);
	let renewalWindowKind = $state<DefaultViewRenewalKind>(initialAuth.renewalWindowKind);
	let renewFrom = $state(initialAuth.renewFrom);
	let renewTo = $state(initialAuth.renewTo);
	let sortKey = $state<AuthorizationSortKey | ''>(initialAuth.sortKey);
	let sortDir = $state<AuthorizationSortDirection>(initialAuth.sortDir);
	let pageSize = $state(initialAuth.pageSize);

	let authPending = $state(false);
	let authFeedback = $state<DefaultViewFeedback | null>(null);

	function syncAuthDraftFromServer() {
		const next = readAuthDrafts(authDefault?.effectiveView);
		facilityId = next.facilityId;
		insuranceId = next.insuranceId;
		closed = next.closed;
		status = next.status;
		progress = next.progress;
		renewalWindowKind = next.renewalWindowKind;
		renewFrom = next.renewFrom;
		renewTo = next.renewTo;
		sortKey = next.sortKey;
		sortDir = next.sortDir;
		pageSize = next.pageSize;
	}

	function resetAuthDraft() {
		syncAuthDraftFromServer();
		authFeedback = null;
	}

	let missingFacilityId = $derived(
		authDefault &&
			authDefault.effectiveView.facilityId !== null &&
			!authDefault.facilities.some((f) => f.id === authDefault.effectiveView.facilityId)
			? authDefault.effectiveView.facilityId
			: null
	);

	let missingInsuranceId = $derived(
		authDefault &&
			authDefault.effectiveView.insuranceId !== null &&
			!authDefault.insurances.some((i) => i.id === authDefault.effectiveView.insuranceId)
			? authDefault.effectiveView.insuranceId
			: null
	);

	let pageSizeOptions = $derived.by(() => {
		const savedSize = authDefault?.effectiveView.pageSize ?? 25;
		if (STANDARD_PAGE_SIZES.includes(savedSize as (typeof STANDARD_PAGE_SIZES)[number])) {
			return [...STANDARD_PAGE_SIZES];
		}
		return [...STANDARD_PAGE_SIZES, savedSize].sort((a, b) => a - b);
	});

	let authSourceSummary = $derived.by(() => {
		if (!authDefault) return '';
		if (!authDefault.available) {
			return 'Default view settings are currently unavailable.';
		}
		if (authDefault.personalInvalidReason === 'legacy_status') {
			return 'Your saved personal default uses a removed status. Authorizations is using the built-in view. Save new settings to replace your default or remove it.';
		}
		if (authDefault.effectiveSource === 'personal') {
			return 'Using your personal default.';
		}
		if (authDefault.systemInvalidReason === 'legacy_status') {
			return 'The system default uses a removed status. Authorizations is using the built-in view. You can save a personal default.';
		}
		if (authDefault.hasPersonalOverride && authDefault.personalInvalid) {
			return 'Your saved personal default could not be read and is currently falling back to the inherited default. Save new settings to replace it or remove it.';
		}
		if (authDefault.effectiveSource === 'system') {
			return 'Inheriting the system default.';
		}
		if (authDefault.systemInvalid) {
			return 'The system default could not be read. Inheriting the built-in default (All records, Start date newest first, 25 per page).';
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

	// -- Report card drafts (isolated from Authorizations refreshes) -----------

	function readReportDrafts(view: ReportDefaultView | null | undefined) {
		const source = view ?? BUILT_IN_REPORT_DEFAULT_VIEW;
		return {
			dateMode: source.dateMode,
			dateRangeKind: source.dateRange.kind as ReportDateRangeKind,
			dateRangeFrom: source.dateRange.kind === 'custom' ? source.dateRange.from : '',
			dateRangeThrough: source.dateRange.kind === 'custom' ? source.dateRange.through : '',
			includeClosed: source.includeClosed,
			status: source.status,
			insuranceIds: [...source.insuranceIds],
			labelIds: [...source.labelIds],
			followUpUrgency: source.followUpUrgency,
			followUpFrom: source.followUpDateRange.from ?? '',
			followUpThrough: source.followUpDateRange.through ?? '',
			serviceDateFrom: source.serviceDateRange.from ?? '',
			serviceDateThrough: source.serviceDateRange.through ?? '',
			billedMin: source.billed.min !== null ? String(source.billed.min) : '',
			billedMax: source.billed.max !== null ? String(source.billed.max) : '',
			noteDateFrom: source.noteDateRange.from ?? '',
			noteDateThrough: source.noteDateRange.through ?? '',
			sortKey: (source.sort.key ?? '') as ReportColKey | '',
			sortDir: source.sort.dir,
			visibleCols: [...source.columns.visible]
		};
	}

	const initialReport = untrack(() => readReportDrafts(data.reportDefaultView?.effectiveView));
	let reportDateMode = $state<ReportDateMode>(initialReport.dateMode);
	let reportDateRangeKind = $state<ReportDateRangeKind>(initialReport.dateRangeKind);
	let reportDateRangeFrom = $state(initialReport.dateRangeFrom);
	let reportDateRangeThrough = $state(initialReport.dateRangeThrough);
	let reportIncludeClosed = $state(initialReport.includeClosed);
	let reportStatus = $state<ReportStatusFilter>(initialReport.status);
	let reportInsuranceIds = $state<number[]>(initialReport.insuranceIds);
	let reportLabelIds = $state<number[]>(initialReport.labelIds);
	let reportFollowUpUrgency = $state<ReportFollowUpUrgency>(initialReport.followUpUrgency);
	let reportFollowUpFrom = $state(initialReport.followUpFrom);
	let reportFollowUpThrough = $state(initialReport.followUpThrough);
	let reportServiceDateFrom = $state(initialReport.serviceDateFrom);
	let reportServiceDateThrough = $state(initialReport.serviceDateThrough);
	let reportBilledMin = $state(initialReport.billedMin);
	let reportBilledMax = $state(initialReport.billedMax);
	let reportNoteDateFrom = $state(initialReport.noteDateFrom);
	let reportNoteDateThrough = $state(initialReport.noteDateThrough);
	let reportSortKey = $state<ReportColKey | ''>(initialReport.sortKey);
	let reportSortDir = $state<ReportSortDirection>(initialReport.sortDir);
	let reportVisibleCols = $state<ReportColKey[]>(initialReport.visibleCols);

	let reportPending = $state(false);
	let reportFeedback = $state<DefaultViewFeedback | null>(null);

	const reportActivePreset = $derived<ReportColumnPreset | null>(
		deriveReportColumnPreset(reportVisibleCols)
	);

	function syncReportDraftFromServer() {
		const next = readReportDrafts(reportDefault?.effectiveView);
		reportDateMode = next.dateMode;
		reportDateRangeKind = next.dateRangeKind;
		reportDateRangeFrom = next.dateRangeFrom;
		reportDateRangeThrough = next.dateRangeThrough;
		reportIncludeClosed = next.includeClosed;
		reportStatus = next.status;
		reportInsuranceIds = next.insuranceIds;
		reportLabelIds = next.labelIds;
		reportFollowUpUrgency = next.followUpUrgency;
		reportFollowUpFrom = next.followUpFrom;
		reportFollowUpThrough = next.followUpThrough;
		reportServiceDateFrom = next.serviceDateFrom;
		reportServiceDateThrough = next.serviceDateThrough;
		reportBilledMin = next.billedMin;
		reportBilledMax = next.billedMax;
		reportNoteDateFrom = next.noteDateFrom;
		reportNoteDateThrough = next.noteDateThrough;
		reportSortKey = next.sortKey;
		reportSortDir = next.sortDir;
		reportVisibleCols = next.visibleCols;
	}

	function resetReportDraft() {
		syncReportDraftFromServer();
		reportFeedback = null;
	}

	function handleReportDateRangeKindChange() {
		if (reportDateRangeKind !== 'custom') {
			reportDateRangeFrom = '';
			reportDateRangeThrough = '';
		}
	}

	function toggleReportInsurance(id: number) {
		if (reportInsuranceIds.includes(id)) {
			reportInsuranceIds = reportInsuranceIds.filter((item) => item !== id);
		} else {
			reportInsuranceIds = [...reportInsuranceIds, id].sort((a, b) => a - b);
		}
	}

	function removeReportInsurance(id: number) {
		reportInsuranceIds = reportInsuranceIds.filter((item) => item !== id);
	}

	function toggleReportLabel(id: number) {
		if (reportLabelIds.includes(id)) {
			reportLabelIds = reportLabelIds.filter((item) => item !== id);
		} else {
			reportLabelIds = [...reportLabelIds, id].sort((a, b) => a - b);
		}
	}

	function removeReportLabel(id: number) {
		reportLabelIds = reportLabelIds.filter((item) => item !== id);
	}

	function applyReportPreset(preset: ReportColumnPreset) {
		reportVisibleCols = [...REPORT_PRESETS[preset].cols];
	}

	function toggleReportColumn(key: ReportColKey) {
		if (reportVisibleCols.includes(key)) {
			if (reportVisibleCols.length === 1) return;
			reportVisibleCols = reportVisibleCols.filter((k) => k !== key);
		} else {
			reportVisibleCols = canonicalizeReportColumns([...reportVisibleCols, key]);
		}
	}

	function formatReportInsuranceChip(id: number): string {
		if (!reportDefault) return `Insurance #${id}`;
		const found = reportDefault.insurances.options.find((opt) => opt.id === id);
		if (found) return found.name;
		if (!reportDefault.insurances.permissionGranted) return `Insurance #${id} (access limited)`;
		if (reportDefault.insurances.loadError) return `Insurance #${id} (lookup failed)`;
		return `Insurance #${id} (unavailable)`;
	}

	function formatReportLabelChip(id: number): string {
		if (!reportDefault) return `Label #${id}`;
		const found = reportDefault.labels.options.find((opt) => opt.id === id);
		if (found) return found.name;
		if (!reportDefault.labels.permissionGranted) return `Label #${id} (access limited)`;
		if (reportDefault.labels.loadError) return `Label #${id} (lookup failed)`;
		return `Label #${id} (unavailable)`;
	}

	let reportSourceSummary = $derived.by(() => {
		if (!reportDefault) return '';
		if (!reportDefault.available) {
			return 'Default view settings are currently unavailable.';
		}
		if (reportDefault.hasPersonalOverride && reportDefault.personalInvalid) {
			return 'Your saved personal default could not be read and is currently falling back to the inherited default. Save new settings to replace it or remove it.';
		}
		if (reportDefault.effectiveSource === 'personal') {
			return 'Using your personal default.';
		}
		if (reportDefault.effectiveSource === 'system') {
			return 'Inheriting the system default.';
		}
		if (reportDefault.systemInvalid) {
			return 'The system default could not be read. Inheriting the built-in default (Last Note, Last 30 days, open records, default columns).';
		}
		return 'Inheriting the built-in default (Last Note, Last 30 days, open records, default columns).';
	});

	// -- Form enhancement handlers ---------------------------------------------

	function handleSectionEnhance(
		section: 'authorizations' | 'report',
		successMessage: string,
		fallbackError: string
	) {
		return () => {
			if (section === 'authorizations') {
				authPending = true;
			} else {
				reportPending = true;
			}

			return async ({
				result,
				update
			}: {
				result: { type: string; data?: Record<string, unknown> };
				update: (options?: { reset?: boolean }) => Promise<void>;
			}) => {
				const targetSection =
					result.data?.section === 'authorizations' || result.data?.section === 'report'
						? result.data.section
						: section;

				try {
					if (result.type === 'success') {
						await update({ reset: false });
						if (targetSection === 'authorizations') {
							syncAuthDraftFromServer();
							authFeedback = { kind: 'success', message: successMessage };
						} else {
							syncReportDraftFromServer();
							reportFeedback = { kind: 'success', message: successMessage };
						}
						toastSuccess(successMessage);
					} else if (result.type === 'failure') {
						const message =
							typeof result.data?.error === 'string' ? result.data.error : fallbackError;
						if (targetSection === 'authorizations') {
							authFeedback = { kind: 'error', message };
						} else {
							reportFeedback = { kind: 'error', message };
						}
						toastError(message);
					} else {
						await update({ reset: false });
					}
				} finally {
					if (section === 'authorizations') {
						authPending = false;
					} else {
						reportPending = false;
					}
				}
			};
		};
	}

	function handleGenericEnhance(successMessage: string, fallbackError: string) {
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
					genericActionError = null;
					await update({ reset: false });
				} else if (result.type === 'failure') {
					const message =
						typeof result.data?.error === 'string' ? result.data.error : fallbackError;
					genericActionError = message;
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

	{#if genericActionError}
		<div
			class="rounded-base border-l-4 border-error-500 bg-error-50 p-4 text-sm text-error-700"
			role="alert"
		>
			{genericActionError}
		</div>
	{/if}

	{#if hasDefaultViewCards}
		<section class="space-y-4" aria-labelledby="default-views-heading">
			<div>
				<h3 id="default-views-heading" class="text-base font-semibold text-surface-900">
					Default views
				</h3>
				<p class="text-xs text-surface-500">
					Choose the initial filters, sort, and layout applied when opening each page directly.
				</p>
			</div>

			{#if authDefault}
				<DefaultViewCardShell
					title="Authorizations default view"
					sourceSummary={authSourceSummary}
					effectiveSource={authDefault.effectiveSource}
					available={authDefault.available}
					feedback={authFeedback}
					testId="authorizations-default-view-card"
					sourceTestId="authorizations-default-view-source"
				>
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
						use:enhance={handleSectionEnhance(
							'authorizations',
							'Authorizations default view saved',
							'Failed to save default view'
						)}
						class="space-y-4"
					>
						<fieldset class="space-y-3" disabled={!authDefault.available || authPending}>
							<legend class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
								Filters
							</legend>
							<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Facility</span>
									<select name="facilityId" bind:value={facilityId} class="select text-sm">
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
											This saved facility is no longer available. Select another option or remove
											your default.
										</span>
									{/if}
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Insurance</span>
									<select name="insuranceId" bind:value={insuranceId} class="select text-sm">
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
											This saved insurance is no longer available. Select another option or remove
											your default.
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
										disabled={renewalWindowKind === 'overdue'}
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
									<select name="status" bind:value={status} class="select text-sm">
										<option value="">All statuses</option>
										{#each AUTHORIZATION_STATUSES as st (st)}
											<option value={st}>{AUTHORIZATION_STATUS_LABELS[st]}</option>
										{/each}
									</select>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600"
										>Renewal progress</span
									>
									<select name="progress" bind:value={progress} class="select text-sm">
										<option value="">All progress</option>
										{#each RENEWAL_PROGRESSES as prog (prog)}
											<option value={prog}>{RENEWAL_PROGRESS_LABELS[prog]}</option>
										{/each}
									</select>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Renewal window</span
									>
									<select
										name="renewalWindowKind"
										bind:value={renewalWindowKind}
										onchange={handleWindowChange}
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
											class="input bg-white text-sm"
										/>
									</label>
								</div>
							{/if}
						</fieldset>

						<fieldset class="space-y-3" disabled={!authDefault.available || authPending}>
							<legend class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
								Sorting and pagination
							</legend>
							<div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Sort by</span>
									<select name="sortKey" bind:value={sortKey} class="select text-sm">
										<option value="">Default (Start date, newest first)</option>
										{#each AUTHORIZATION_SORT_COLUMNS as { key, label } (key)}
											<option value={key}>{label}</option>
										{/each}
									</select>
								</label>

								{#if sortKey !== ''}
									<label class="label">
										<span class="label-text text-xs font-medium text-surface-600"
											>Sort direction</span
										>
										<select name="sortDir" bind:value={sortDir} class="select text-sm">
											<option value="asc">Ascending</option>
											<option value="desc">Descending</option>
										</select>
									</label>
								{/if}

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600"
										>Results per page</span
									>
									<select name="pageSize" bind:value={pageSize} class="select text-sm">
										{#each pageSizeOptions as size (size)}
											<option value={String(size)}>{size}</option>
										{/each}
									</select>
								</label>
							</div>
						</fieldset>

						<div class="flex flex-wrap items-center gap-2 pt-1">
							<button
								type="submit"
								disabled={!authDefault.available || authPending}
								class="btn preset-filled-primary-500 btn-sm"
							>
								{authPending ? 'Saving...' : 'Save'}
							</button>
							<button
								type="button"
								onclick={resetAuthDraft}
								disabled={!authDefault.available || authPending}
								class="btn preset-tonal btn-sm"
							>
								Reset changes
							</button>
						</div>
					</form>

					{#if authDefault.hasPersonalOverride}
						<form
							method="POST"
							action="?/removeAuthorizationsDefaultView"
							use:enhance={handleSectionEnhance(
								'authorizations',
								'Personal default removed',
								'Failed to remove default view'
							)}
						>
							<button
								type="submit"
								disabled={!authDefault.available || authPending}
								class="btn preset-tonal btn-sm"
							>
								Remove my default
							</button>
						</form>
					{/if}
				</DefaultViewCardShell>
			{/if}

			{#if reportDefault}
				<DefaultViewCardShell
					title="Report default view"
					sourceSummary={reportSourceSummary}
					effectiveSource={reportDefault.effectiveSource}
					available={reportDefault.available}
					feedback={reportFeedback}
					testId="report-default-view-card"
					sourceTestId="report-default-view-source"
				>
					<form
						method="POST"
						action="?/saveReportDefaultView"
						use:enhance={handleSectionEnhance(
							'report',
							'Report default view saved',
							'Failed to save report default view'
						)}
						class="space-y-5"
					>
						<!-- Scope fieldset -->
						<fieldset class="space-y-3" disabled={!reportDefault.available || reportPending}>
							<legend class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
								Data source and status
							</legend>
							<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Date mode</span>
									<select name="dateMode" bind:value={reportDateMode} class="select text-sm">
										<option value="lastNote">Last Note</option>
										<option value="service">Service Date</option>
									</select>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Date range</span>
									<select
										name="dateRangeKind"
										bind:value={reportDateRangeKind}
										onchange={handleReportDateRangeKindChange}
										class="select text-sm"
									>
										<option value="last_30">Last 30 days</option>
										<option value="today">Today</option>
										<option value="last_90">Last 90 days</option>
										<option value="this_year">This year</option>
										<option value="last_year">Last year</option>
										<option value="all">All dates</option>
										<option value="custom">Custom range</option>
									</select>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Status</span>
									<select name="status" bind:value={reportStatus} class="select text-sm">
										<option value="all">All</option>
										<option value="open">Open</option>
										<option value="closed">Closed</option>
									</select>
								</label>

								<div class="flex flex-col justify-end pb-1.5">
									<label class="flex items-center gap-2 text-sm text-surface-700">
										<input
											type="checkbox"
											name="includeClosed"
											value="true"
											bind:checked={reportIncludeClosed}
											class="rounded-base"
										/>
										Include closed records
									</label>
								</div>
							</div>

							{#if reportStatus === 'closed' && !reportIncludeClosed}
								<p class="text-xs text-error-700" role="alert">
									Status "Closed" requires "Include closed records" to be enabled.
								</p>
							{/if}

							{#if reportDateRangeKind === 'custom'}
								<div
									class="grid grid-cols-1 gap-3 rounded-base border border-surface-200 bg-surface-50 p-3 sm:grid-cols-2"
								>
									<label class="label">
										<span class="label-text text-xs font-medium text-surface-600"
											>Start date (inclusive)</span
										>
										<input
											name="dateRangeFrom"
											type="date"
											bind:value={reportDateRangeFrom}
											class="input bg-white text-sm"
										/>
									</label>
									<label class="label">
										<span class="label-text text-xs font-medium text-surface-600"
											>End date (inclusive)</span
										>
										<input
											name="dateRangeThrough"
											type="date"
											bind:value={reportDateRangeThrough}
											class="input bg-white text-sm"
										/>
									</label>
								</div>
							{/if}
						</fieldset>

						<!-- Catalog filters fieldset -->
						<fieldset class="space-y-3" disabled={!reportDefault.available || reportPending}>
							<legend class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
								Insurances and labels
							</legend>
							<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
								<!-- Insurances -->
								<div class="space-y-2 rounded-base border border-surface-200 p-3">
									<span class="block text-xs font-medium text-surface-700">
										Insurances ({reportInsuranceIds.length} selected)
									</span>
									{#each reportInsuranceIds as id (id)}
										<input type="hidden" name="insuranceIds" value={String(id)} />
									{/each}

									{#if reportInsuranceIds.length > 0}
										<div class="flex flex-wrap gap-1.5" data-testid="report-pref-insurance-chips">
											{#each reportInsuranceIds as id (id)}
												<span class="badge flex items-center gap-1 preset-tonal-primary text-xs">
													{formatReportInsuranceChip(id)}
													<button
														type="button"
														onclick={() => removeReportInsurance(id)}
														class="rounded-full px-1 hover:bg-primary-200 focus:outline-none"
														aria-label="Remove {formatReportInsuranceChip(id)}"
													>
														&times;
													</button>
												</span>
											{/each}
										</div>
									{/if}

									{#if !reportDefault.insurances.permissionGranted}
										<p
											class="text-xs text-surface-500"
											data-testid="report-pref-insurances-limited"
										>
											Insurance list requires insurance read access. Saved IDs are kept unless you
											remove them.
										</p>
									{:else if reportDefault.insurances.loadError}
										<p class="text-xs text-warning-700" role="alert">
											{reportDefault.insurances.loadError}
										</p>
									{:else if reportDefault.insurances.options.length === 0}
										<p class="text-xs text-surface-500">No insurances available.</p>
									{:else}
										<div class="max-h-36 space-y-1 overflow-y-auto pt-1">
											{#each reportDefault.insurances.options as ins (ins.id)}
												<label
													class="flex cursor-pointer items-center gap-2 text-xs text-surface-700"
												>
													<input
														type="checkbox"
														checked={reportInsuranceIds.includes(ins.id)}
														onchange={() => toggleReportInsurance(ins.id)}
														class="rounded-base"
													/>
													{ins.name}
												</label>
											{/each}
										</div>
									{/if}
								</div>

								<!-- Labels -->
								<div class="space-y-2 rounded-base border border-surface-200 p-3">
									<span class="block text-xs font-medium text-surface-700">
										Labels ({reportLabelIds.length} selected)
									</span>
									{#each reportLabelIds as id (id)}
										<input type="hidden" name="labelIds" value={String(id)} />
									{/each}

									{#if reportLabelIds.length > 0}
										<div class="flex flex-wrap gap-1.5" data-testid="report-pref-label-chips">
											{#each reportLabelIds as id (id)}
												<span class="badge flex items-center gap-1 preset-tonal-primary text-xs">
													{formatReportLabelChip(id)}
													<button
														type="button"
														onclick={() => removeReportLabel(id)}
														class="rounded-full px-1 hover:bg-primary-200 focus:outline-none"
														aria-label="Remove {formatReportLabelChip(id)}"
													>
														&times;
													</button>
												</span>
											{/each}
										</div>
									{/if}

									{#if !reportDefault.labels.permissionGranted}
										<p class="text-xs text-surface-500" data-testid="report-pref-labels-limited">
											Label list requires label read access. Saved IDs are kept unless you remove
											them.
										</p>
									{:else if reportDefault.labels.loadError}
										<p class="text-xs text-warning-700" role="alert">
											{reportDefault.labels.loadError}
										</p>
									{:else if reportDefault.labels.options.length === 0}
										<p class="text-xs text-surface-500">No labels available.</p>
									{:else}
										<div class="max-h-36 space-y-1 overflow-y-auto pt-1">
											{#each reportDefault.labels.options as lbl (lbl.id)}
												<label
													class="flex cursor-pointer items-center gap-2 text-xs text-surface-700"
												>
													<input
														type="checkbox"
														checked={reportLabelIds.includes(lbl.id)}
														onchange={() => toggleReportLabel(lbl.id)}
														class="rounded-base"
													/>
													<span
														class="rounded-base px-1.5 py-0.5 text-xs"
														style="background-color: {lbl.bgColor}; color: {lbl.txtColor};"
													>
														{lbl.name}
													</span>
												</label>
											{/each}
										</div>
									{/if}
								</div>
							</div>
						</fieldset>

						<!-- Additional filters fieldset -->
						<fieldset class="space-y-3" disabled={!reportDefault.available || reportPending}>
							<legend class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
								Follow-up, dates, and billed bounds
							</legend>
							<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600"
										>Follow-up urgency</span
									>
									<select
										name="followUpUrgency"
										bind:value={reportFollowUpUrgency}
										class="select text-sm"
									>
										{#each REPORT_FOLLOW_UP_URGENCIES as urgency (urgency)}
											<option value={urgency}>{REPORT_FOLLOW_UP_URGENCY_LABELS[urgency]}</option>
										{/each}
									</select>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Billed min ($)</span
									>
									<input
										name="billedMin"
										type="number"
										min="0"
										step="0.01"
										placeholder="0.00"
										bind:value={reportBilledMin}
										class="input text-sm"
									/>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Billed max ($)</span
									>
									<input
										name="billedMax"
										type="number"
										min="0"
										step="0.01"
										placeholder="no limit"
										bind:value={reportBilledMax}
										class="input text-sm"
									/>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Follow-up from</span
									>
									<input
										name="followUpFrom"
										type="date"
										bind:value={reportFollowUpFrom}
										class="input text-sm"
									/>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600"
										>Follow-up through</span
									>
									<input
										name="followUpThrough"
										type="date"
										bind:value={reportFollowUpThrough}
										class="input text-sm"
									/>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600"
										>Service date from</span
									>
									<input
										name="serviceDateFrom"
										type="date"
										bind:value={reportServiceDateFrom}
										class="input text-sm"
									/>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600"
										>Service date through</span
									>
									<input
										name="serviceDateThrough"
										type="date"
										bind:value={reportServiceDateThrough}
										class="input text-sm"
									/>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Note date from</span
									>
									<input
										name="noteDateFrom"
										type="date"
										bind:value={reportNoteDateFrom}
										class="input text-sm"
									/>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600"
										>Note date through</span
									>
									<input
										name="noteDateThrough"
										type="date"
										bind:value={reportNoteDateThrough}
										class="input text-sm"
									/>
								</label>
							</div>
						</fieldset>

						<!-- Sorting & columns fieldset -->
						<fieldset class="space-y-3" disabled={!reportDefault.available || reportPending}>
							<legend class="text-xs font-semibold tracking-wide text-surface-500 uppercase">
								Sorting and columns
							</legend>
							<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Sort by</span>
									<select name="sortKey" bind:value={reportSortKey} class="select text-sm">
										<option value="">Default (follows date mode)</option>
										{#each REPORT_ALL_COLS as col (col.key)}
											<option value={col.key}>{col.label}</option>
										{/each}
									</select>
								</label>

								<label class="label">
									<span class="label-text text-xs font-medium text-surface-600">Sort direction</span
									>
									<select name="sortDir" bind:value={reportSortDir} class="select text-sm">
										<option value="desc">Descending</option>
										<option value="asc">Ascending</option>
									</select>
								</label>
							</div>

							<div class="space-y-2">
								<div class="flex flex-wrap items-center gap-2">
									<span class="text-xs font-medium text-surface-600">Column preset:</span>
									{#each Object.entries(REPORT_PRESETS) as [key, preset] (key)}
										<button
											type="button"
											onclick={() => applyReportPreset(key as ReportColumnPreset)}
											class="btn btn-sm {reportActivePreset === key
												? 'preset-tonal-primary'
												: 'hover:preset-tonal'}"
										>
											{preset.label}
										</button>
									{/each}
									{#if reportActivePreset === null}
										<span class="text-xs text-surface-500">Custom layout</span>
									{/if}
								</div>

								{#if reportVisibleCols.length === 1}
									<input type="hidden" name="visibleCols" value={reportVisibleCols[0]} />
								{/if}

								<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
									{#each REPORT_ALL_COLS as col (col.key)}
										{@const isChecked = reportVisibleCols.includes(col.key)}
										{@const isLastVisible = reportVisibleCols.length === 1 && isChecked}
										<label class="flex cursor-pointer items-center gap-2 text-xs text-surface-700">
											<input
												type="checkbox"
												name="visibleCols"
												value={col.key}
												checked={isChecked}
												disabled={isLastVisible}
												onchange={() => toggleReportColumn(col.key)}
												class="rounded-base"
											/>
											{col.label}
										</label>
									{/each}
								</div>
							</div>
						</fieldset>

						<div class="flex flex-wrap items-center gap-2 pt-1">
							<button
								type="submit"
								disabled={!reportDefault.available || reportPending}
								class="btn preset-filled-primary-500 btn-sm"
							>
								{reportPending ? 'Saving...' : 'Save'}
							</button>
							<button
								type="button"
								onclick={resetReportDraft}
								disabled={!reportDefault.available || reportPending}
								class="btn preset-tonal btn-sm"
							>
								Reset changes
							</button>
						</div>
					</form>

					{#if reportDefault.hasPersonalOverride}
						<form
							method="POST"
							action="?/removeReportDefaultView"
							use:enhance={handleSectionEnhance(
								'report',
								'Personal report default removed',
								'Failed to remove report default view'
							)}
						>
							<button
								type="submit"
								disabled={!reportDefault.available || reportPending}
								class="btn preset-tonal btn-sm"
							>
								Remove my default
							</button>
						</form>
					{/if}
				</DefaultViewCardShell>
			{/if}
		</section>
	{/if}

	{#if data.systemPreferences.length === 0 && !hasDefaultViewCards}
		<div class="rounded-container border-2 border-dashed border-surface-200 p-8 text-center">
			<p class="text-sm text-surface-500">No preferences available.</p>
		</div>
	{:else if data.systemPreferences.length > 0}
		<section class="space-y-3" aria-labelledby="other-preferences-heading">
			{#if hasDefaultViewCards}
				<h3 id="other-preferences-heading" class="text-base font-semibold text-surface-900">
					Other preferences
				</h3>
			{/if}
			{#each data.systemPreferences as pref (pref.id)}
				<form
					method="POST"
					action="?/setPreference"
					use:enhance={handleGenericEnhance('Preference saved', 'Failed to save preference')}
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
		</section>
	{/if}
</div>
