export interface EventContext {
	actorRef: string | null;
	requestId: string | null;
	ipAddress: string | null;
}

export interface EventContextLocals {
	requestId?: string | null;
	clientIp?: string | null;
}

const IPV4_OCTET_RE = /^(0|[1-9][0-9]{0,2})$/;
const IPV6_ALLOWED_RE = /^[0-9a-fA-F:]+$/;
const IPV6_GROUP_RE = /^[0-9a-fA-F]{1,4}$/;

function isValidIpv4(value: string): boolean {
	const parts = value.split('.');
	if (parts.length !== 4) return false;
	for (const part of parts) {
		if (!IPV4_OCTET_RE.test(part)) return false;
		const num = Number(part);
		if (num < 0 || num > 255) return false;
	}
	return true;
}

function isValidIpv6(value: string): boolean {
	if (value.length === 0 || value.length > 45) return false;
	if (!value.includes(':')) return false;
	if (!IPV6_ALLOWED_RE.test(value)) return false;
	if (value.includes(':::')) return false;

	const halves = value.split('::');
	if (halves.length > 2) return false;

	if (halves.length === 1) {
		const groups = value.split(':');
		if (groups.length !== 8) return false;
		return groups.every((group) => IPV6_GROUP_RE.test(group));
	}

	const [leftRaw, rightRaw] = halves;
	const left = leftRaw === '' ? [] : leftRaw.split(':');
	const right = rightRaw === '' ? [] : rightRaw.split(':');

	if (left.length + right.length > 7) return false;
	return (
		left.every((group) => IPV6_GROUP_RE.test(group)) &&
		right.every((group) => IPV6_GROUP_RE.test(group))
	);
}

/**
 * Normalizes and validates a client IP string for storage in PostgreSQL `inet`
 * columns without importing `node:net` (Cloudflare adapter compatible).
 */
export function normalizeClientIp(value: string | null | undefined): string | null {
	if (typeof value !== 'string') return null;

	const trimmed = value.trim();
	if (trimmed.length === 0) return null;

	// Reject comma-separated lists, internal whitespace, or bracketed/port syntax.
	if (/[,\s[\]]/.test(trimmed)) return null;

	// Strip IPv4-mapped IPv6 prefix (`::ffff:`) when followed by an IPv4 address.
	if (/^::ffff:/i.test(trimmed)) {
		const mapped = trimmed.slice(7);
		if (isValidIpv4(mapped)) return mapped;
		if (mapped.includes('.')) return null;
	}

	if (isValidIpv4(trimmed)) return trimmed;
	if (isValidIpv6(trimmed)) return trimmed;

	return null;
}

export function buildEventContext(
	locals: EventContextLocals | null | undefined,
	actorRef: string | null
): EventContext {
	return {
		actorRef,
		requestId: locals?.requestId ?? null,
		ipAddress: locals?.clientIp ?? null
	};
}
