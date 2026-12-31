/**
 * Shared helpers for AI tool display labels, redaction of Knowledge Base write
 * arguments and exact-read bodies across SSE/logs/persistence, and safe UI
 * rendering or history reconstruction.
 */

export const KNOWLEDGE_CANONICAL_PATH_RE = /^\/knowledge\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const AI_TOOL_LABELS: Record<string, string> = {
	search_patients: 'patient search',
	search_denials: 'denial search',
	search_knowledge: 'Knowledge Base search',
	write_knowledge: 'Knowledge Base write',
	// Legacy label kept so historical saved traces do not fall back to a raw name.
	search_wiki: 'wiki search'
};

export function getAiToolLabel(name: string | null | undefined): string {
	if (!name) return 'tool';
	return AI_TOOL_LABELS[name] ?? name.replace(/_/g, ' ');
}

export function formatAiToolLabelSentence(name: string | null | undefined): string {
	const label = getAiToolLabel(name);
	if (!label) return 'Tool';
	return label.charAt(0).toUpperCase() + label.slice(1);
}

export interface SafeKnowledgeWriteReceipt {
	status: 'committed' | 'error' | 'blocked' | 'cancelled' | 'unknown';
	operation?: string;
	replayed?: boolean;
	page_id?: string;
	revision_id?: string;
	revision_no?: number;
	title?: string;
	slug?: string;
	path?: string;
	updated_at?: string;
	error?: string;
	message?: string;
	fields?: Array<{ field: string; code: string }>;
	current_updated_at?: string;
	canonical_path?: string;
}

export interface SafeExactReadSummary {
	mode: 'exact_read';
	redacted?: boolean;
	available: boolean;
	error?: string;
	message?: string;
	title?: string;
	slug?: string;
	path?: string;
	editor_path?: string;
	page?: {
		id?: string;
		title?: string;
		slug?: string;
		path?: string;
		updated_at?: string;
	};
	summary?: string;
}

function tryParseObject(raw: unknown): Record<string, unknown> | null {
	if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (!trimmed.startsWith('{')) return null;
		try {
			const parsed = JSON.parse(trimmed);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			return null;
		}
	}
	return null;
}

function safeString(value: unknown, maxLen = 200): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

function safeCanonicalPath(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return KNOWLEDGE_CANONICAL_PATH_RE.test(trimmed) ? trimmed : undefined;
}

function safeEditorPath(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	if (!trimmed.endsWith('/edit')) return undefined;
	const base = trimmed.slice(0, -'/edit'.length);
	return KNOWLEDGE_CANONICAL_PATH_RE.test(base) ? trimmed : undefined;
}

function safeSlug(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim().toLowerCase();
	return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(trimmed) && trimmed.length <= 100 ? trimmed : undefined;
}

const KNOWN_WRITE_ERROR_MESSAGES: Record<string, string> = {
	write_status_unknown: 'Write status unknown. Check the Knowledge Base before retrying.',
	cancelled: 'Write cancelled before dispatch.',
	exact_read_required:
		'Read the full page with search_knowledge using page_slug before replacing it.',
	phi_lint_failed:
		'Knowledge Base pages are for operational workflows only and cannot contain patient identifiers or record links.',
	phi_inspection_incomplete:
		'Cannot verify this draft against earlier patient or denial lookups because part of the conversation history could not be inspected completely.',
	turn_identifier_match:
		'Knowledge Base pages are for operational workflows only and cannot contain patient or denial identifiers from this conversation.',
	title_reserved:
		'This title is reserved. Choose another title or contact a Knowledge Base administrator.',
	version_conflict: 'This page changed since it was read. Read it again before retrying.',
	database_timeout: 'The operation timed out before saving. No changes were committed.',
	audit_write_failed: 'Failed to record the required audit entry. No changes were committed.',
	forbidden: 'Not authorized to use this tool.',
	missing_permission: 'Not authorized to use this tool.',
	not_found: 'Knowledge page not found.',
	validation_error: 'Invalid Knowledge Base write arguments.',
	service_unavailable: 'Knowledge Base storage is temporarily unavailable. Please retry shortly.',
	operation_id_mismatch: 'Operation identifier was already used for a different request.',
	internal_error: 'The Knowledge Base write failed to complete.'
};

const PASS_THROUGH_REGISTERED_TOOLS = new Set(['search_patients', 'search_denials']);

/**
 * Redacts raw tool arguments for display, SSE, logs, and conversation persistence.
 * Raw `write_knowledge` bodies, titles, and tags — as well as arguments for any
 * unknown or unregistered tool name — are never exposed outside the live model exchange.
 */
export function sanitizeToolArgsForDisplay(toolName: string | null | undefined, rawArgs: unknown): {
	argsObject: Record<string, unknown>;
	argsText: string;
} {
	if (toolName === 'write_knowledge') {
		const parsed = tryParseObject(rawArgs);
		const operation =
			parsed?.operation === 'create' || parsed?.operation === 'replace'
				? parsed.operation
				: 'unknown';
		const slug = operation === 'replace' ? safeSlug(parsed?.slug) : undefined;
		const redacted: Record<string, unknown> = {
			redacted: true,
			operation,
			...(slug ? { slug } : {})
		};
		return {
			argsObject: redacted,
			argsText: JSON.stringify(redacted)
		};
	}

	if (toolName === 'search_knowledge') {
		const parsed = tryParseObject(rawArgs);
		if (parsed && typeof parsed.page_slug === 'string') {
			const slug = safeSlug(parsed.page_slug);
			const safe = slug ? { page_slug: slug } : {};
			return { argsObject: safe, argsText: JSON.stringify(safe) };
		}
		if (parsed && typeof parsed.query === 'string') {
			const safe: Record<string, unknown> = {
				query: parsed.query.slice(0, 300)
			};
			if (typeof parsed.limit === 'number' && Number.isInteger(parsed.limit)) {
				safe.limit = parsed.limit;
			}
			return { argsObject: safe, argsText: JSON.stringify(safe) };
		}
		const redacted = { redacted: true };
		return { argsObject: redacted, argsText: JSON.stringify(redacted) };
	}

	if (toolName && PASS_THROUGH_REGISTERED_TOOLS.has(toolName)) {
		if (typeof rawArgs === 'string') {
			const parsed = tryParseObject(rawArgs) ?? {};
			return { argsObject: parsed, argsText: rawArgs };
		}
		const parsed = tryParseObject(rawArgs) ?? {};
		return { argsObject: parsed, argsText: JSON.stringify(parsed) };
	}

	// Unknown or unregistered tool names (e.g. hallucinated update_knowledge) must never
	// pass raw arguments through to SSE, logs, or conversation storage.
	const redacted = { redacted: true };
	return { argsObject: redacted, argsText: JSON.stringify(redacted) };
}

/**
 * Scrubs and sanitizes a `write_knowledge` tool result into an allowlisted safe
 * receipt or error shape suitable for SSE, logs, and persistence.
 */
export function sanitizeKnowledgeWriteResult(rawResult: unknown): SafeKnowledgeWriteReceipt {
	const parsed = tryParseObject(rawResult);
	if (!parsed) {
		return {
			status: 'unknown',
			error: 'write_status_unknown',
			message: KNOWN_WRITE_ERROR_MESSAGES.write_status_unknown
		};
	}

	const rawStatus = parsed.status;
	const status: SafeKnowledgeWriteReceipt['status'] =
		rawStatus === 'committed' ||
		rawStatus === 'error' ||
		rawStatus === 'blocked' ||
		rawStatus === 'cancelled' ||
		rawStatus === 'unknown'
			? rawStatus
			: typeof parsed.error === 'string'
				? 'error'
				: 'unknown';

	if (status === 'committed') {
		const operation =
			parsed.operation === 'create' || parsed.operation === 'update' ? parsed.operation : undefined;
		const path = safeCanonicalPath(parsed.path);
		const slug = safeSlug(parsed.slug);
		const receipt: SafeKnowledgeWriteReceipt = {
			status: 'committed',
			...(operation ? { operation } : {}),
			...(typeof parsed.replayed === 'boolean' ? { replayed: parsed.replayed } : {}),
			...(safeString(parsed.page_id, 64) ? { page_id: safeString(parsed.page_id, 64) } : {}),
			...(safeString(parsed.revision_id, 64)
				? { revision_id: safeString(parsed.revision_id, 64) }
				: {}),
			...(typeof parsed.revision_no === 'number' && Number.isInteger(parsed.revision_no)
				? { revision_no: parsed.revision_no }
				: {}),
			...(safeString(parsed.title, 120) ? { title: safeString(parsed.title, 120) } : {}),
			...(slug ? { slug } : {}),
			...(path ? { path } : {}),
			...(safeString(parsed.updated_at, 64)
				? { updated_at: safeString(parsed.updated_at, 64) }
				: {})
		};
		return receipt;
	}

	const errorCode = safeString(parsed.error, 64);
	const knownMessage = errorCode ? KNOWN_WRITE_ERROR_MESSAGES[errorCode] : undefined;
	const fallbackMessage =
		status === 'unknown'
			? KNOWN_WRITE_ERROR_MESSAGES.write_status_unknown
			: status === 'cancelled'
				? KNOWN_WRITE_ERROR_MESSAGES.cancelled
				: KNOWN_WRITE_ERROR_MESSAGES.internal_error;

	const fields = Array.isArray(parsed.fields)
		? parsed.fields
				.slice(0, 10)
				.map((entry) => {
					if (!entry || typeof entry !== 'object') return null;
					const rec = entry as Record<string, unknown>;
					const field = safeString(rec.field, 40);
					const code = safeString(rec.code, 64);
					return field && code ? { field, code } : null;
				})
				.filter((item): item is { field: string; code: string } => item !== null)
		: undefined;

	const currentUpdatedAt = safeString(parsed.current_updated_at, 64);
	const canonicalPath = safeCanonicalPath(parsed.canonical_path);

	const message =
		knownMessage ??
		(errorCode === 'validation_error'
			? KNOWN_WRITE_ERROR_MESSAGES.validation_error
			: fallbackMessage);

	return {
		status,
		...(errorCode ? { error: errorCode } : {}),
		message,
		...(fields && fields.length > 0 ? { fields } : {}),
		...(currentUpdatedAt ? { current_updated_at: currentUpdatedAt } : {}),
		...(canonicalPath ? { canonical_path: canonicalPath } : {})
	};
}

/**
 * Redacts `search_knowledge` exact-read bodies and scrubs `write_knowledge`
 * outputs before SSE emission, tool logs, or conversation persistence.
 */
export function sanitizeToolResultForDisplay(
	toolName: string | null | undefined,
	rawResult: unknown
): string {
	if (toolName === 'write_knowledge') {
		return JSON.stringify(sanitizeKnowledgeWriteResult(rawResult));
	}

	if (toolName === 'search_knowledge') {
		const parsed = tryParseObject(rawResult);
		if (parsed && (parsed.mode === 'exact_read' || 'page' in parsed || 'body_markdown' in parsed)) {
			const pageObj = tryParseObject(parsed.page);
			if (parsed.available === true && pageObj) {
				const title = safeString(pageObj.title, 120);
				const slug = safeSlug(pageObj.slug);
				const path = safeCanonicalPath(pageObj.path) ?? (slug ? `/knowledge/${slug}` : undefined);
				const summary: SafeExactReadSummary = {
					mode: 'exact_read',
					redacted: true,
					available: true,
					page: {
						...(safeString(pageObj.id, 64) ? { id: safeString(pageObj.id, 64) } : {}),
						...(title ? { title } : {}),
						...(slug ? { slug } : {}),
						...(path ? { path } : {}),
						...(safeString(pageObj.updated_at, 64)
							? { updated_at: safeString(pageObj.updated_at, 64) }
							: {})
					},
					summary: title && path
						? `Read Knowledge Base page "${title}" (${path}). Full body omitted from saved history.`
						: 'Read Knowledge Base page. Full body omitted from saved history.'
				};
				return JSON.stringify(summary);
			}

			const errCode = safeString(parsed.error, 64);
			const path = safeCanonicalPath(parsed.path);
			const editorPath = safeEditorPath(parsed.editor_path);
			const title = safeString(parsed.title, 120);
			const slug = safeSlug(parsed.slug);
			const safeUnavailable: SafeExactReadSummary = {
				mode: 'exact_read',
				redacted: true,
				available: false,
				...(errCode ? { error: errCode } : {}),
				message:
					errCode === 'page_too_large'
						? 'This Knowledge Base page is too large to read in full via AI chat. Edit it directly in the Knowledge Base editor.'
						: (safeString(parsed.message, 240) ??
							'No accessible Knowledge Base page found for the given page_slug.'),
				...(title ? { title } : {}),
				...(slug ? { slug } : {}),
				...(path ? { path } : {}),
				...(editorPath ? { editor_path: editorPath } : {})
			};
			return JSON.stringify(safeUnavailable);
		}
	}

	if (typeof rawResult === 'string') return rawResult;
	if (rawResult == null) return '';
	return JSON.stringify(rawResult);
}

/**
 * Checks whether a saved tool exchange is redacted and should be reconstructed
 * as a short textual outcome rather than replayed as raw function-call history.
 */
export function isRedactedKnowledgeExchange(
	toolName: string | null | undefined,
	toolArgs: unknown,
	toolContent: unknown
): boolean {
	if (toolName === 'write_knowledge') return true;
	if (toolName === 'search_knowledge') {
		const argsObj = tryParseObject(toolArgs);
		if (argsObj && typeof argsObj.page_slug === 'string') return true;
		const contentObj = tryParseObject(toolContent);
		if (contentObj && (contentObj.mode === 'exact_read' || contentObj.redacted === true)) {
			return true;
		}
	}
	return false;
}

/**
 * Formats a short, safe textual outcome for reconstructing redacted KB tool
 * exchanges in subsequent model turns.
 */
export function formatRedactedExchangeOutcome(
	toolName: string | null | undefined,
	toolContent: unknown
): string {
	if (toolName === 'write_knowledge') {
		const receipt = sanitizeKnowledgeWriteResult(toolContent);
		if (receipt.status === 'committed') {
			const verb = receipt.operation === 'create' ? 'created' : 'updated';
			const target = receipt.title && receipt.path
				? `"${receipt.title}" (${receipt.path})`
				: (receipt.path ?? receipt.title ?? 'Knowledge Base page');
			const rev = receipt.revision_no ? `, revision ${receipt.revision_no}` : '';
			const token = receipt.updated_at ? `, updated_at ${receipt.updated_at}` : '';
			return `[Knowledge Base write committed: ${verb} ${target}${rev}${token}.]`;
		}
		if (receipt.status === 'unknown') {
			return '[Knowledge Base write status unknown. Check the Knowledge Base before retrying.]';
		}
		if (receipt.status === 'cancelled') {
			return '[Knowledge Base write cancelled before dispatch.]';
		}
		const reason = receipt.message ?? receipt.error ?? 'Write did not commit.';
		return `[Knowledge Base write did not commit: ${reason}]`;
	}

	if (toolName === 'search_knowledge') {
		const parsed = tryParseObject(toolContent);
		const pageObj = tryParseObject(parsed?.page);
		if (parsed?.available === true && pageObj) {
			const title = safeString(pageObj.title, 120);
			const path = safeCanonicalPath(pageObj.path);
			const target = title && path ? `"${title}" (${path})` : (path ?? title ?? 'page');
			return `[Knowledge Base page read: ${target}. Full page body was omitted from saved history; call search_knowledge with page_slug again before editing.]`;
		}
		if (parsed?.error === 'page_too_large') {
			const editorPath = safeEditorPath(parsed.editor_path) ?? safeCanonicalPath(parsed.path);
			return `[Knowledge Base page read skipped: page is too large for chat${editorPath ? ` (${editorPath})` : ''}.]`;
		}
		return '[Knowledge Base page read: page not found or unavailable.]';
	}

	return '[Redacted tool exchange.]';
}

export function parseKnowledgeWriteReceiptForDisplay(
	rawContent: unknown
): SafeKnowledgeWriteReceipt | null {
	const parsed = tryParseObject(rawContent);
	if (!parsed) return null;
	return sanitizeKnowledgeWriteResult(parsed);
}
