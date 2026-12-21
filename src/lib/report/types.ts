export const REPORT_DATE_MODES = ['service', 'lastNote'] as const;
export type ReportDateMode = (typeof REPORT_DATE_MODES)[number];

export const REPORT_DATE_PRESETS = [
	'today',
	'last_30',
	'last_90',
	'this_year',
	'last_year'
] as const;
export type ReportDatePresetKey = (typeof REPORT_DATE_PRESETS)[number];

export const REPORT_DATE_RANGE_KINDS = [
	'all',
	'today',
	'last_30',
	'last_90',
	'this_year',
	'last_year',
	'custom'
] as const;
export type ReportDateRangeKind = (typeof REPORT_DATE_RANGE_KINDS)[number];

export const REPORT_DATE_PRESET_LABELS: Record<ReportDatePresetKey, string> = {
	today: 'Today',
	last_30: 'Last 30 Days',
	last_90: 'Last 90 Days',
	this_year: 'This Year',
	last_year: 'Last Year'
};

export const REPORT_STATUS_FILTERS = ['all', 'open', 'closed'] as const;
export type ReportStatusFilter = (typeof REPORT_STATUS_FILTERS)[number];

export const REPORT_FOLLOW_UP_URGENCIES = [
	'all',
	'overdue',
	'today',
	'this_week',
	'upcoming',
	'none'
] as const;
export type ReportFollowUpUrgency = (typeof REPORT_FOLLOW_UP_URGENCIES)[number];

export const REPORT_FOLLOW_UP_URGENCY_LABELS: Record<ReportFollowUpUrgency, string> = {
	all: 'All urgency',
	overdue: 'Overdue',
	today: 'Due Today',
	this_week: 'Due This Week',
	upcoming: 'Upcoming (>7d)',
	none: 'No Date Set'
};

export const REPORT_SORT_DIRECTIONS = ['asc', 'desc'] as const;
export type ReportSortDirection = (typeof REPORT_SORT_DIRECTIONS)[number];

export const REPORT_COLUMN_KEYS = [
	'patient',
	'service_date',
	'follow_up_date',
	'billed',
	'insurances',
	'labels',
	'last_note',
	'status'
] as const;
export type ReportColKey = (typeof REPORT_COLUMN_KEYS)[number];

export const REPORT_ALL_COLS: readonly { key: ReportColKey; label: string }[] = [
	{ key: 'patient', label: 'Patient' },
	{ key: 'service_date', label: 'Service Date' },
	{ key: 'follow_up_date', label: 'Follow-up Date' },
	{ key: 'billed', label: 'Billed Amount' },
	{ key: 'insurances', label: 'Insurance' },
	{ key: 'labels', label: 'Labels' },
	{ key: 'last_note', label: 'Last Note' },
	{ key: 'status', label: 'Status' }
];

export const REPORT_COLUMN_PRESETS = ['all', 'followup', 'billing', 'activity'] as const;
export type ReportColumnPreset = (typeof REPORT_COLUMN_PRESETS)[number];

export const REPORT_PRESETS: Record<
	ReportColumnPreset,
	{ label: string; cols: readonly ReportColKey[] }
> = {
	all: {
		label: 'All',
		cols: [
			'patient',
			'service_date',
			'follow_up_date',
			'billed',
			'insurances',
			'labels',
			'last_note'
		]
	},
	followup: {
		label: 'Follow-up',
		cols: ['patient', 'follow_up_date', 'insurances', 'labels']
	},
	billing: {
		label: 'Billing',
		cols: ['patient', 'service_date', 'billed', 'insurances']
	},
	activity: {
		label: 'Activity',
		cols: ['patient', 'service_date', 'insurances', 'last_note']
	}
};
