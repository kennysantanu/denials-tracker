export const REOPEN_REASON_MAX_LENGTH = 2000;

export function parseReopenReason(
	raw: FormDataEntryValue | null
): { ok: true; reason: string } | { ok: false; error: string } {
	if (typeof raw !== 'string') {
		return { ok: false, error: 'Invalid reason.' };
	}

	const reason = raw.trim();
	if (!reason) {
		return { ok: false, error: 'A reason is required.' };
	}
	if (reason.length > REOPEN_REASON_MAX_LENGTH) {
		return {
			ok: false,
			error: `Reason must be ${REOPEN_REASON_MAX_LENGTH} characters or fewer.`
		};
	}

	return { ok: true, reason };
}
