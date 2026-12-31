import { Lexer } from 'marked';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { extractVisibleTextFromTokens, extractMarkdownDestinations } from '$lib/knowledge/content.mjs';
import { normalizeLineEndings, utf8ByteLength } from '$lib/knowledge/contracts.mjs';

/**
 * Request-local patient and denial identifier tracker used to guard
 * `write_knowledge` drafts before dispatch. Collects comparison candidates from:
 *  1. Structured current page context (`context.patientId`, `context.pageData`);
 *  2. Paired historical `search_patients` and `search_denials` tool results in
 *     the submitted `messages` (inspected before summarization);
 *  3. Earlier turns' `contextSnapshot` values sent in a separate bounded request
 *     field that never reaches the model;
 *  4. Authorized live `search_patients` and `search_denials` tool results before
 *     any display truncation.
 *
 * Never persists identifiers, never queries extra records, and never includes
 * matched values in errors, diagnostics, or logs.
 */

export const MAX_EXAMINED_MESSAGES = 200;
export const MAX_TOOL_RESULT_BYTES = 128 * 1024;
export const MAX_EXAMINED_ROWS = 500;
export const MAX_IDENTIFIER_VALUES = 500;
export const MAX_CONTEXT_SNAPSHOTS = 100;
export const MAX_CONTEXT_SNAPSHOT_TOTAL_BYTES = 512 * 1024;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TRUNCATED_SUFFIX = '…[truncated]';
const SHORT_NUMERIC_ID_MAX_DIGITS = 5;

const MONTH_NAMES = [
	['january', 'jan'],
	['february', 'feb'],
	['march', 'mar'],
	['april', 'apr'],
	['may', 'may'],
	['june', 'jun'],
	['july', 'jul'],
	['august', 'aug'],
	['september', 'sep', 'sept'],
	['october', 'oct'],
	['november', 'nov'],
	['december', 'dec']
] as const;

export type TurnIdentifierField = 'title' | 'body_markdown' | 'tags';
export type TurnIdentifierRule =
	| 'turn_patient_name'
	| 'turn_dob'
	| 'turn_patient_id'
	| 'turn_denial_id';

export interface TurnIdentifierIssue {
	field: TurnIdentifierField;
	code: TurnIdentifierRule;
}

export type TurnIdentifierCheckResult =
	| { ok: true }
	| {
			ok: false;
			code: 'phi_inspection_incomplete';
			message: string;
	  }
	| {
			ok: false;
			code: 'turn_identifier_match';
			message: string;
			fields: TurnIdentifierIssue[];
	  };

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function safeDecodeUri(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function normalizeNameTokens(raw: string): string[] {
	return raw
		.normalize('NFKC')
		.toLowerCase()
		.trim()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
		.split(/\s+/)
		.filter((token) => token.length > 0);
}

function parsePositiveId(value: unknown): string | null {
	if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
		return String(value);
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (/^[1-9]\d{0,18}$/.test(trimmed)) return trimmed;
	}
	return null;
}

function parseIsoDob(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	const match = ISO_DATE_RE.exec(trimmed);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	const date = new Date(Date.UTC(year, month - 1, day));
	if (
		date.getUTCFullYear() !== year ||
		date.getUTCMonth() !== month - 1 ||
		date.getUTCDate() !== day
	) {
		return null;
	}
	return trimmed;
}

function buildDobPatterns(isoDate: string): RegExp[] {
	const match = ISO_DATE_RE.exec(isoDate);
	if (!match) return [];
	const yearStr = match[1];
	const year2 = yearStr.slice(2);
	const monthNum = Number(match[2]);
	const dayNum = Number(match[3]);
	const monthPad = match[2];
	const dayPad = match[3];
	const monthAlt = monthPad === String(monthNum) ? monthPad : `(?:0?${monthNum})`;
	const dayAlt = dayPad === String(dayNum) ? dayPad : `(?:0?${dayNum})`;
	const monthNames = MONTH_NAMES[monthNum - 1];
	const monthWords = monthNames.map(escapeRegExp).join('|');

	return [
		// YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD (with or without leading zeros)
		new RegExp(`(?<![\\d])${yearStr}[-/.]${monthAlt}[-/.]${dayAlt}(?![\\d])`, 'i'),
		// MM/DD/YYYY, M/D/YYYY, MM-DD-YYYY, MM.DD.YYYY, MM/DD/YY
		new RegExp(
			`(?<![\\d])${monthAlt}[-/.]${dayAlt}[-/.](?:${yearStr}|${year2})(?![\\d])`,
			'i'
		),
		// Month D, YYYY / Mon. DD, YYYY
		new RegExp(`\\b(?:${monthWords})\\.?\\s+${dayAlt}(?:st|nd|rd|th)?,?\\s+${yearStr}\\b`, 'i'),
		// D Month YYYY / DD Mon YYYY
		new RegExp(`\\b${dayAlt}(?:st|nd|rd|th)?\\s+(?:${monthWords})\\.?\\s+${yearStr}\\b`, 'i')
	];
}

function buildNamePatterns(tokens: string[]): RegExp[] {
	if (tokens.length === 0) return [];
	const boundaryStart = '(?<![\\p{L}\\p{N}])';
	const boundaryEnd = '(?![\\p{L}\\p{N}])';

	if (tokens.length === 1) {
		// Single-token names are only matched when sufficiently specific.
		if (tokens[0].length < 4) return [];
		return [new RegExp(`${boundaryStart}${escapeRegExp(tokens[0])}${boundaryEnd}`, 'iu')];
	}

	const sep = "[\\s,._/+\\-'’]+";
	const forward = tokens.map(escapeRegExp).join(sep);
	const seen = new Set<string>([forward]);
	const patterns = [new RegExp(`${boundaryStart}${forward}${boundaryEnd}`, 'iu')];

	// Also match "Last, First [Middle]" order for both multi-token first names
	// (e.g. "Mary Ann Smith" -> "Smith, Mary Ann") and multi-token last names
	// (e.g. "Elena O'Connor" -> "O'Connor, Elena").
	const candidates = [
		[...tokens.slice(-1), ...tokens.slice(0, -1)],
		[...tokens.slice(1), ...tokens.slice(0, 1)]
	];
	for (const ordered of candidates) {
		const expr = ordered.map(escapeRegExp).join(sep);
		if (!seen.has(expr)) {
			seen.add(expr);
			patterns.push(new RegExp(`${boundaryStart}${expr}${boundaryEnd}`, 'iu'));
		}
	}

	return patterns;
}

function matchesIdInText(
	normalizedText: string,
	id: string,
	kind: 'patient' | 'denial',
	isDestination: boolean
): boolean {
	const escaped = escapeRegExp(id);
	const isShort = /^\d+$/.test(id) && id.length <= SHORT_NUMERIC_ID_MAX_DIGITS;

	if (!isShort) {
		const standalone = new RegExp(`(?<!\\d)${escaped}(?!\\d)`);
		if (standalone.test(normalizedText)) return true;
	}

	if (isDestination) {
		const destRe =
			kind === 'patient'
				? new RegExp(
						`(?:(?:^|/)(?:record|patients?)/${escaped}(?:[/?#]|$)|(?:^|[?&])(?:patientId|patient_id)=${escaped}(?:&|#|$))`,
						'i'
					)
				: new RegExp(
						`(?:(?:^|/)(?:denials?|claims?)/${escaped}(?:[/?#]|$)|(?:^|[?&])(?:denialId|denial_id)=${escaped}(?:&|#|$))`,
						'i'
					);
		if (destRe.test(normalizedText)) return true;
	}

	if (kind === 'patient') {
		const patientContextRe = new RegExp(
			`(?:\\b(?:patient|pt|member|chart|mrn|record|account)(?:\\s+(?:id|no\\.?|number|#))?[\\s:#=/_-]*${escaped}\\b|(?:^|[\\s(<"'])/(?:record|patients?)/${escaped}(?:[/?#)\\s>"']|$)|\\bpatient[_-]?id[\\s:=]*${escaped}\\b)`,
			'i'
		);
		return patientContextRe.test(normalizedText);
	}

	const denialContextRe = new RegExp(
		`(?:\\b(?:denial|claim|case|appeal)(?:\\s+(?:id|no\\.?|number|#))?[\\s:#=/_-]*${escaped}\\b|(?:^|[\\s(<"'])/(?:denials?)/${escaped}(?:[/?#)\\s>"']|$)|\\bdenial[_-]?id[\\s:=]*${escaped}\\b)`,
		'i'
	);
	return denialContextRe.test(normalizedText);
}

export class TurnKnowledgeIdentifierTracker {
	private readonly names = new Map<string, string[]>();
	private readonly dobs = new Set<string>();
	private readonly patientIds = new Set<string>();
	private readonly denialIds = new Set<string>();
	private examinedRows = 0;
	private _incompleteInspection = false;

	get incompleteInspection(): boolean {
		return this._incompleteInspection;
	}

	get totalIdentifierCount(): number {
		return this.names.size + this.dobs.size + this.patientIds.size + this.denialIds.size;
	}

	markIncomplete(): void {
		this._incompleteInspection = true;
	}

	private canAddIdentifier(): boolean {
		if (this.totalIdentifierCount >= MAX_IDENTIFIER_VALUES) {
			this.markIncomplete();
			return false;
		}
		return true;
	}

	private consumeRow(): boolean {
		if (this.examinedRows >= MAX_EXAMINED_ROWS) {
			this.markIncomplete();
			return false;
		}
		this.examinedRows++;
		return true;
	}

	private addName(raw: unknown): void {
		if (typeof raw !== 'string') return;
		const tokens = normalizeNameTokens(raw);
		if (tokens.length === 0) return;
		if (tokens.length === 1 && tokens[0].length < 4) return;
		const key = tokens.join(' ');
		if (this.names.has(key)) return;
		if (!this.canAddIdentifier()) return;
		this.names.set(key, tokens);
	}

	private addDob(raw: unknown): void {
		const iso = parseIsoDob(raw);
		if (!iso || this.dobs.has(iso)) return;
		if (!this.canAddIdentifier()) return;
		this.dobs.add(iso);
	}

	private addPatientId(raw: unknown): void {
		const id = parsePositiveId(raw);
		if (!id || this.patientIds.has(id)) return;
		if (!this.canAddIdentifier()) return;
		this.patientIds.add(id);
	}

	private addDenialId(raw: unknown): void {
		const id = parsePositiveId(raw);
		if (!id || this.denialIds.has(id)) return;
		if (!this.canAddIdentifier()) return;
		this.denialIds.add(id);
	}

	private collectPatientObject(obj: unknown): void {
		if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
		const rec = obj as Record<string, unknown>;
		this.addPatientId(rec.id ?? rec.patient_id);
		this.addDob(rec.date_of_birth);
		if (typeof rec.name === 'string') {
			this.addName(rec.name);
		}
		const first = typeof rec.first_name === 'string' ? rec.first_name.trim() : '';
		const last = typeof rec.last_name === 'string' ? rec.last_name.trim() : '';
		const combined = `${first} ${last}`.trim();
		if (combined) {
			this.addName(combined);
		}
	}

	private collectDenialObject(obj: unknown): void {
		if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
		const rec = obj as Record<string, unknown>;
		this.addDenialId(rec.id ?? rec.denial_id);
		this.addPatientId(rec.patient_id);
		if (typeof rec.patient === 'string') {
			this.addName(rec.patient);
		} else if (rec.patient && typeof rec.patient === 'object') {
			this.collectPatientObject(rec.patient);
		}
		if (rec.patients && typeof rec.patients === 'object') {
			this.collectPatientObject(rec.patients);
		}
	}

	/**
	 * Source 1: Structured current page context (`patientId`, `pageData`).
	 */
	collectFromPageContext(context: {
		patientId?: unknown;
		pageData?: Record<string, unknown> | null;
	}): void {
		if (!context || typeof context !== 'object') return;
		this.addPatientId(context.patientId);

		const pageData = context.pageData;
		if (!pageData || typeof pageData !== 'object' || Array.isArray(pageData)) return;

		if (pageData.patient && typeof pageData.patient === 'object') {
			this.collectPatientObject(pageData.patient);
		}
		if (Array.isArray(pageData.patients)) {
			for (const patient of pageData.patients) {
				if (!this.consumeRow()) break;
				this.collectPatientObject(patient);
			}
		}
		if (pageData.denial && typeof pageData.denial === 'object') {
			this.collectDenialObject(pageData.denial);
		}
		if (Array.isArray(pageData.denials)) {
			for (const denial of pageData.denials) {
				if (!this.consumeRow()) break;
				this.collectDenialObject(denial);
			}
		}
	}

	/**
	 * Source 3: Earlier turns' `contextSnapshot` values sent in a separate bounded
	 * request field that is used only for comparison and never reaches the model.
	 */
	collectFromContextSnapshots(
		snapshots: unknown,
		options?: { truncated?: boolean }
	): void {
		if (options?.truncated === true) {
			this.markIncomplete();
		}
		if (snapshots === undefined || snapshots === null) return;
		if (!Array.isArray(snapshots)) {
			this.markIncomplete();
			return;
		}
		if (snapshots.length > MAX_CONTEXT_SNAPSHOTS) {
			this.markIncomplete();
		}

		let totalBytes = 0;
		const limit = Math.min(snapshots.length, MAX_CONTEXT_SNAPSHOTS);
		for (let i = 0; i < limit; i++) {
			const snap = snapshots[i];
			if (!snap || typeof snap !== 'object' || Array.isArray(snap)) continue;
			const serialized = JSON.stringify(snap);
			totalBytes += utf8ByteLength(serialized);
			if (totalBytes > MAX_CONTEXT_SNAPSHOT_TOTAL_BYTES) {
				this.markIncomplete();
				break;
			}
			const rec = snap as { patientId?: unknown; pageData?: unknown };
			this.collectFromPageContext({
				patientId: rec.patientId,
				pageData:
					rec.pageData && typeof rec.pageData === 'object' && !Array.isArray(rec.pageData)
						? (rec.pageData as Record<string, unknown>)
						: null
			});
		}
	}

	/**
	 * Extracts structured identifiers from a recognized `search_patients` or
	 * `search_denials` result object. Marks inspection incomplete if a recognized
	 * patient/denial tool returns an unrecognized payload shape.
	 */
	private collectStructuredToolData(
		toolName: 'search_patients' | 'search_denials',
		data: unknown
	): void {
		if (!data || typeof data !== 'object' || Array.isArray(data)) {
			this.markIncomplete();
			return;
		}
		const rec = data as Record<string, unknown>;

		// Neutral error payloads from search_patients / search_denials carry no identifiers.
		// Reject KB receipt/exact-read shapes (`status` or `mode`) so mis-paired results fail safe.
		if (typeof rec.error === 'string' && !('status' in rec) && !('mode' in rec)) return;

		if (toolName === 'search_patients') {
			if (!Array.isArray(rec.patients)) {
				this.markIncomplete();
				return;
			}
			for (const patient of rec.patients) {
				if (!this.consumeRow()) break;
				if (!patient || typeof patient !== 'object' || Array.isArray(patient)) {
					this.markIncomplete();
					continue;
				}
				this.collectPatientObject(patient);
			}
			return;
		}

		// search_denials: detail shape
		if (rec.available === false) return;
		if (rec.available === true) {
			let recognizedDetail = false;
			if (rec.denial !== undefined) {
				if (rec.denial && typeof rec.denial === 'object' && !Array.isArray(rec.denial)) {
					recognizedDetail = true;
					if (this.consumeRow()) {
						this.collectDenialObject(rec.denial);
					}
				} else {
					this.markIncomplete();
				}
			}
			if (rec.patient !== undefined && rec.patient !== null) {
				if (typeof rec.patient === 'object' && !Array.isArray(rec.patient)) {
					recognizedDetail = true;
					this.collectPatientObject(rec.patient);
				} else {
					this.markIncomplete();
				}
			}
			if (!recognizedDetail) {
				this.markIncomplete();
			}
			return;
		}

		// search_denials: list shape
		if (Array.isArray(rec.denials)) {
			for (const denial of rec.denials) {
				if (!this.consumeRow()) break;
				if (!denial || typeof denial !== 'object' || Array.isArray(denial)) {
					this.markIncomplete();
					continue;
				}
				this.collectDenialObject(denial);
			}
			return;
		}

		// Unrecognized shape for search_denials.
		this.markIncomplete();
	}

	/**
	 * Source 2: Walk original submitted `messages` in bounded fashion BEFORE
	 * `prepareLongThreadMessages`. Pairs assistant `tool_calls` with `tool`
	 * messages in the corresponding tool exchange by `tool_call_id` and accepts
	 * only recognized `search_patients` and `search_denials` result shapes.
	 */
	collectFromSubmittedMessages(messages: readonly ChatCompletionMessageParam[]): void {
		if (messages.length > MAX_EXAMINED_MESSAGES) {
			this.markIncomplete();
		}

		const limit = Math.min(messages.length, MAX_EXAMINED_MESSAGES);
		let activeExchangeTools = new Map<string, string>();

		for (let i = 0; i < limit; i++) {
			const message = messages[i];
			if (!message) continue;

			if (message.role === 'assistant') {
				activeExchangeTools = new Map<string, string>();
				const toolCalls = 'tool_calls' in message ? message.tool_calls : undefined;
				if (Array.isArray(toolCalls)) {
					for (const tc of toolCalls) {
						if (
							tc &&
							tc.type === 'function' &&
							typeof tc.id === 'string' &&
							tc.id.trim().length > 0 &&
							typeof tc.function?.name === 'string'
						) {
							activeExchangeTools.set(tc.id, tc.function.name);
						}
					}
				}
				continue;
			}

			if (message.role === 'tool') {
				const callId = typeof message.tool_call_id === 'string' ? message.tool_call_id : '';
				const toolName = activeExchangeTools.get(callId);
				// Ignore unpaired tool results and unrelated tools.
				if (toolName !== 'search_patients' && toolName !== 'search_denials') {
					continue;
				}
				// Consume pairing so duplicate tool messages for the same ID don't get double-paired.
				activeExchangeTools.delete(callId);

				const rawContent = typeof message.content === 'string' ? message.content : '';
				if (!rawContent) {
					this.markIncomplete();
					continue;
				}
				if (utf8ByteLength(rawContent) > MAX_TOOL_RESULT_BYTES) {
					this.markIncomplete();
					continue;
				}
				if (rawContent.endsWith(TRUNCATED_SUFFIX)) {
					this.markIncomplete();
					continue;
				}

				let parsed: unknown;
				try {
					parsed = JSON.parse(rawContent);
				} catch {
					// Truncated or malformed JSON on a recognized patient/denial tool result.
					this.markIncomplete();
					continue;
				}

				this.collectStructuredToolData(toolName, parsed);
				continue;
			}

			// User or system message ends the preceding tool exchange.
			activeExchangeTools = new Map<string, string>();
		}
	}

	/**
	 * Source 4: Authorized live `search_patients` and `search_denials` results
	 * collected before any display truncation and before subsequent tool dispatch.
	 */
	collectFromLiveToolResult(toolName: string, data: unknown): void {
		if (toolName !== 'search_patients' && toolName !== 'search_denials') return;
		this.collectStructuredToolData(toolName, data);
	}

	/**
	 * Compares a validated `write_knowledge` draft against all collected turn
	 * identifiers across title, tags, body text, visible text, and Markdown
	 * destinations. Returns only safe field and rule codes (never matched values).
	 */
	checkDraft(draft: {
		title: string;
		body_markdown: string;
		tags: readonly string[];
	}): TurnIdentifierCheckResult {
		if (this._incompleteInspection) {
			return {
				ok: false,
				code: 'phi_inspection_incomplete',
				message:
					'Cannot verify this draft against earlier patient or denial lookups because part of the conversation history could not be inspected completely. Start a new chat or create the page directly in the Knowledge Base.'
			};
		}

		if (this.totalIdentifierCount === 0) {
			return { ok: true };
		}

		const issues: TurnIdentifierIssue[] = [];
		const seen = new Set<string>();
		const record = (field: TurnIdentifierField, code: TurnIdentifierRule) => {
			const key = `${field}:${code}`;
			if (seen.has(key)) return;
			seen.add(key);
			issues.push({ field, code });
		};

		const nameMatchers = [...this.names.values()].flatMap((tokens) => buildNamePatterns(tokens));
		const dobMatchers = [...this.dobs].flatMap((dob) => buildDobPatterns(dob));

		const scanText = (text: string, field: TurnIdentifierField, isDestination: boolean) => {
			if (!text) return;
			const normalized = text.normalize('NFKC');

			for (const pattern of nameMatchers) {
				if (pattern.test(normalized)) {
					record(field, 'turn_patient_name');
					break;
				}
			}
			for (const pattern of dobMatchers) {
				if (pattern.test(normalized)) {
					record(field, 'turn_dob');
					break;
				}
			}
			for (const patientId of this.patientIds) {
				if (matchesIdInText(normalized, patientId, 'patient', isDestination)) {
					record(field, 'turn_patient_id');
					break;
				}
			}
			for (const denialId of this.denialIds) {
				if (matchesIdInText(normalized, denialId, 'denial', isDestination)) {
					record(field, 'turn_denial_id');
					break;
				}
			}
		};

		scanText(draft.title, 'title', false);

		for (const tag of draft.tags) {
			scanText(tag, 'tags', false);
		}

		const normalizedBody = normalizeLineEndings(draft.body_markdown);
		scanText(normalizedBody, 'body_markdown', false);

		const lexer = new Lexer({ gfm: true });
		const tokens = lexer.lex(normalizedBody);
		const visibleBodyText = extractVisibleTextFromTokens(tokens);
		scanText(visibleBodyText, 'body_markdown', false);

		const destinations = extractMarkdownDestinations(normalizedBody);
		for (const destination of destinations) {
			scanText(destination, 'body_markdown', true);
			const decoded = safeDecodeUri(destination);
			if (decoded !== destination) {
				scanText(decoded, 'body_markdown', true);
			}
		}

		if (issues.length > 0) {
			return {
				ok: false,
				code: 'turn_identifier_match',
				message:
					'Knowledge Base pages are for operational workflows only and cannot contain patient or denial identifiers from this conversation.',
				fields: issues
			};
		}

		return { ok: true };
	}
}
