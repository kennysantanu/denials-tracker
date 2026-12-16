export const CLINIC_TIME_ZONE = 'America/Los_Angeles';

/**
 * Returns the current clinic calendar date (`YYYY-MM-DD`) in `CLINIC_TIME_ZONE`
 * using `Intl.DateTimeFormat#formatToParts`, independent of server or browser
 * local timezone.
 */
export function clinicToday(now: Date = new Date()): string {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: CLINIC_TIME_ZONE,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	}).formatToParts(now);

	const year = parts.find((part) => part.type === 'year')?.value;
	const month = parts.find((part) => part.type === 'month')?.value;
	const day = parts.find((part) => part.type === 'day')?.value;

	if (!year || !month || !day) {
		throw new Error('Failed to resolve clinic calendar date');
	}

	return `${year}-${month}-${day}`;
}
