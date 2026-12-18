const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YEAR_MONTH_RE = /^(\d{4})-(\d{2})$/;

function pad2(value: number): string {
	return String(value).padStart(2, '0');
}

function pad4(value: number): string {
	return String(value).padStart(4, '0');
}

function makeUtcDate(year: number, monthIndex: number, day: number): Date {
	const date = new Date(0);
	date.setUTCFullYear(year, monthIndex, day);
	return date;
}

function parseIsoDateParts(isoDate: string): { year: number; month: number; day: number } | null {
	const match = ISO_DATE_RE.exec(isoDate);
	if (!match) return null;

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);

	if (month < 1 || month > 12 || day < 1 || day > 31) return null;

	const probe = makeUtcDate(year, month - 1, day);
	if (
		probe.getUTCFullYear() !== year ||
		probe.getUTCMonth() + 1 !== month ||
		probe.getUTCDate() !== day
	) {
		return null;
	}

	return { year, month, day };
}

/**
 * Returns true when `value` is a strict `YYYY-MM-DD` real calendar date.
 */
export function isValidIsoDate(value: string): boolean {
	return parseIsoDateParts(value) !== null;
}

/**
 * Returns true when `value` is a strict `YYYY-MM` calendar month.
 */
export function isValidYearMonth(value: string): boolean {
	const match = YEAR_MONTH_RE.exec(value);
	if (!match) return false;
	const month = Number(match[2]);
	return month >= 1 && month <= 12;
}

/**
 * Computes inclusive month start and exclusive next-month start ISO dates
 * for a `YYYY-MM` calendar month string.
 */
export function monthBounds(month: string): { start: string; nextStart: string } {
	const match = YEAR_MONTH_RE.exec(month);
	if (!match) {
		throw new RangeError(`Invalid calendar month: "${month}"`);
	}

	const year = Number(match[1]);
	const monthNum = Number(match[2]);
	if (monthNum < 1 || monthNum > 12) {
		throw new RangeError(`Invalid calendar month: "${month}"`);
	}

	const nextYear = monthNum === 12 ? year + 1 : year;
	const nextMonth = monthNum === 12 ? 1 : monthNum + 1;

	return {
		start: `${pad4(year)}-${pad2(monthNum)}-01`,
		nextStart: `${pad4(nextYear)}-${pad2(nextMonth)}-01`
	};
}

/**
 * Adds a whole number of calendar days to a `YYYY-MM-DD` ISO date without
 * introducing local timezone or DST shifts.
 */
export function addCalendarDays(isoDate: string, days: number): string {
	const parts = parseIsoDateParts(isoDate);
	if (!parts) {
		throw new RangeError(`Invalid ISO calendar date: "${isoDate}"`);
	}
	if (!Number.isSafeInteger(days)) {
		throw new RangeError(`Day offset must be a safe integer: ${days}`);
	}

	const result = makeUtcDate(parts.year, parts.month - 1, parts.day + days);
	const resultYear = result.getUTCFullYear();
	if (resultYear < 0 || resultYear > 9999) {
		throw new RangeError(`Resulting calendar year out of YYYY range: ${resultYear}`);
	}
	return `${pad4(resultYear)}-${pad2(result.getUTCMonth() + 1)}-${pad2(result.getUTCDate())}`;
}

/**
 * Extracts `YYYY-MM` from a valid `YYYY-MM-DD` ISO calendar date.
 */
export function yearMonthFromIsoDate(isoDate: string): string {
	if (!isValidIsoDate(isoDate)) {
		throw new RangeError(`Invalid ISO calendar date: "${isoDate}"`);
	}
	return isoDate.slice(0, 7);
}

const MONTH_NAMES = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
] as const;

/**
 * Formats a `YYYY-MM` calendar month string as `"December 2026"` without
 * timezone conversion.
 */
export function formatYearMonthLabel(month: string): string {
	const match = YEAR_MONTH_RE.exec(month);
	if (!match) {
		throw new RangeError(`Invalid calendar month: "${month}"`);
	}
	const year = Number(match[1]);
	const monthNum = Number(match[2]);
	if (monthNum < 1 || monthNum > 12) {
		throw new RangeError(`Invalid calendar month: "${month}"`);
	}
	return `${MONTH_NAMES[monthNum - 1]} ${year}`;
}
