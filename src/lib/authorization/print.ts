import { formatYearMonthLabel } from '$lib/authorization/dates';
import type { AuthorizationPrintItem } from '$lib/authorization/types';

export type DialysisAuthSectionKey = 'overdue' | 'earlier_outstanding' | 'selected_month';

export interface DialysisAuthPrintRow {
	id: number;
	startDate: string;
	endDate: string;
	units: number | null;
	authNumber: string;
}

export interface DialysisAuthPrintBlock {
	key: string;
	patientId: number;
	patientName: string;
	facilityId: number;
	facilityName: string;
	insuranceId: number;
	insuranceName: string;
	rows: DialysisAuthPrintRow[];
}

export interface DialysisAuthPrintSection {
	key: DialysisAuthSectionKey;
	title: string;
	blocks: DialysisAuthPrintBlock[];
	rowCount: number;
}

function compareTextInsensitive(a: string, b: string): number {
	const lowerA = a.toLowerCase();
	const lowerB = b.toLowerCase();
	if (lowerA < lowerB) return -1;
	if (lowerA > lowerB) return 1;
	return 0;
}

export function comparePrintItems(a: AuthorizationPrintItem, b: AuthorizationPrintItem): number {
	return (
		compareTextInsensitive(a.patient_last_name, b.patient_last_name) ||
		compareTextInsensitive(a.patient_first_name, b.patient_first_name) ||
		a.patient_id - b.patient_id ||
		compareTextInsensitive(a.facility_name, b.facility_name) ||
		a.facility_id - b.facility_id ||
		compareTextInsensitive(a.insurance_name, b.insurance_name) ||
		a.insurance_id - b.insurance_id ||
		(a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0) ||
		a.id - b.id
	);
}

function groupSectionBlocks(
	sectionKey: DialysisAuthSectionKey,
	items: readonly AuthorizationPrintItem[]
): DialysisAuthPrintBlock[] {
	const sorted = [...items].sort(comparePrintItems);
	const blocks: DialysisAuthPrintBlock[] = [];
	const byKey = new Map<string, DialysisAuthPrintBlock>();

	for (const item of sorted) {
		const blockKey = `${sectionKey}:${item.patient_id}:${item.facility_id}:${item.insurance_id}`;
		let block = byKey.get(blockKey);
		if (!block) {
			block = {
				key: blockKey,
				patientId: item.patient_id,
				patientName: `${item.patient_last_name}, ${item.patient_first_name}`,
				facilityId: item.facility_id,
				facilityName: item.facility_name,
				insuranceId: item.insurance_id,
				insuranceName: item.insurance_name,
				rows: []
			};
			byKey.set(blockKey, block);
			blocks.push(block);
		}

		block.rows.push({
			id: item.id,
			startDate: item.start_date,
			endDate: item.end_date,
			units: item.qty,
			authNumber: item.auth_number
		});
	}

	return blocks;
}

/**
 * Organizes print rows into ordered sections (`Overdue`, `Earlier outstanding`
 * for future-month browsing when earlier rows are not yet overdue, and the
 * selected calendar month), grouped by `(section, patient_id, facility_id, insurance_id)`
 * and sorted by patient last name, first name, facility, insurance, start date, and ID.
 */
export function buildDialysisAuthPrintSections(
	rows: readonly AuthorizationPrintItem[],
	month: string,
	monthStart: string,
	nextMonthStart: string
): DialysisAuthPrintSection[] {
	const overdueItems: AuthorizationPrintItem[] = [];
	const earlierOutstandingItems: AuthorizationPrintItem[] = [];
	const selectedMonthItems: AuthorizationPrintItem[] = [];

	for (const row of rows) {
		if (row.renew_on < monthStart) {
			if (row.is_overdue) {
				overdueItems.push(row);
			} else {
				earlierOutstandingItems.push(row);
			}
		} else if (row.renew_on < nextMonthStart) {
			selectedMonthItems.push(row);
		}
	}

	const sections: DialysisAuthPrintSection[] = [];

	if (overdueItems.length > 0) {
		sections.push({
			key: 'overdue',
			title: 'Overdue',
			blocks: groupSectionBlocks('overdue', overdueItems),
			rowCount: overdueItems.length
		});
	}

	if (earlierOutstandingItems.length > 0) {
		sections.push({
			key: 'earlier_outstanding',
			title: 'Earlier outstanding',
			blocks: groupSectionBlocks('earlier_outstanding', earlierOutstandingItems),
			rowCount: earlierOutstandingItems.length
		});
	}

	if (selectedMonthItems.length > 0) {
		sections.push({
			key: 'selected_month',
			title: formatYearMonthLabel(month),
			blocks: groupSectionBlocks('selected_month', selectedMonthItems),
			rowCount: selectedMonthItems.length
		});
	}

	return sections;
}
