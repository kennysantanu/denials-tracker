import { randomUUID } from 'node:crypto';
import type { RequestEvent } from '@sveltejs/kit';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '$lib/supabase';
import type { ChatCompletionTool } from 'openai/resources/chat/completions';
import { z } from 'zod';
import {
	knowledgeBodySchema,
	knowledgeSlugSchema,
	knowledgeTagsSchema,
	knowledgeTitleSchema,
	opaqueUpdatedAtSchema
} from '$lib/knowledge/contracts.mjs';
import {
	KnowledgeServiceError,
	isKnowledgeTransportError,
	type KnowledgeDbClient
} from '$lib/server/db/knowledge';
import {
	createKnowledgePage,
	getKnowledgePage,
	replaceKnowledgePage,
	searchKnowledge
} from '$lib/server/knowledge/service';
import { logAppEvent } from '../appEvents';
import type { EventContext } from '../auditContext';
import { TurnKnowledgeIdentifierTracker } from './knowledgeIdentifiers';

// ---------------------------------------------------------------------------
// AI tool registry
//
// Four tools: search_patients, search_denials, search_knowledge, and
// write_knowledge.
//
// The JSON schema shown to the model helps it call a tool correctly; the
// server-side executor is the real security boundary. For every call it:
//   1. rejects unknown tool names;
//   2. reauthorizes every required permission immediately before execution
//      (never honoring break_glass.admin);
//   3. parses arguments with a strict Zod schema (unknown keys rejected);
//   4. queries with the authenticated user's Supabase client (or the actor-bound
//      Knowledge Base service gateway for writes);
//   5. enforces row, character, note, output-budget, identifier, and runtime limits;
//   6. audits the attempt with IDs and counts only — never PHI payloads or drafts;
//   7. returns safe JSON without stack traces or record-existence leakage.
// ---------------------------------------------------------------------------

export interface ExactReadRecord {
	pageId: string;
	canonicalSlug: string;
	requestedSlugs: Set<string>;
	updatedAt: string;
}

export interface KnowledgeTurnState {
	identifierTracker: TurnKnowledgeIdentifierTracker;
	exactReads: Map<string, ExactReadRecord>;
	writeAttempted: boolean;
	ambiguousWriteOccurred: boolean;
	operationIds: Map<string, string>;
}

export function createKnowledgeTurnState(
	identifierTracker = new TurnKnowledgeIdentifierTracker()
): KnowledgeTurnState {
	return {
		identifierTracker,
		exactReads: new Map(),
		writeAttempted: false,
		ambiguousWriteOccurred: false,
		operationIds: new Map()
	};
}

export interface ToolContext {
	supabase: SupabaseClient<Database>;
	userId: string;
	patientId?: number;
	eventContext: EventContext;
	/** SvelteKit request event when running inside an HTTP handler. */
	requestEvent?: RequestEvent;
	/** Optional service-role client override for isolated server tests. */
	serviceClient?: KnowledgeDbClient;
	/** Optional server-generated operation UUID for retrying one prepared write. */
	operationId?: string;
	/** Abort signal propagated from client disconnect or Stop button. */
	abortSignal?: AbortSignal;
	/** Request-local Knowledge Base turn state shared across rounds/retries. */
	turnState?: KnowledgeTurnState;
}

export interface ToolExecutionData {
	/** JSON-serializable payload returned to the model. */
	data: unknown;
	/** Optional audit outcome override (defaults to 'success'). */
	outcome?: 'success' | 'denied' | 'failed';
	/** Optional safe audit reason code. */
	reason?: string;
	/** Audit metadata: IDs and counts only, never note text, drafts, or demographics. */
	meta?: {
		rowCount?: number;
		patientIds?: number[];
		denialIds?: number[];
		/** Stable Knowledge Base citation IDs for search_knowledge results. */
		citationIds?: string[];
	};
}

export interface ToolDefinition<Input> {
	name: string;
	description: string;
	/** Model-facing JSON schema. Mirrors `schema`; hand-written for provider compatibility. */
	parameters: Record<string, unknown>;
	/** Server-side strict validation — the real argument boundary. */
	schema: {
		safeParse(
			data: unknown
		): { success: true; data: Input } | { success: false; error: z.ZodError };
	};
	/** Every permission must currently be granted explicitly for the tool to be exposed or executed. */
	requiredPermissions: string[];
	timeoutMs: number;
	maxResultChars: number;
	isAvailable?(context: ToolContext): Promise<boolean>;
	execute(context: ToolContext, input: Input): Promise<ToolExecutionData>;
	/**
	 * Optional custom serializer that enforces mode-specific character budgets
	 * while guaranteeing strictly valid JSON output.
	 */
	formatOutput?(
		result: ToolExecutionData,
		input: Input
	): { serialized: string; truncated: boolean; reason?: string };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RegisteredTool = ToolDefinition<any>;

// --- Limits ---

const MAX_PATIENT_RESULTS = 10;
const MAX_DENIAL_RESULTS = 20;
const MAX_NOTES_PER_DENIAL = 20;
const NOTE_CHAR_CAP = 500;

export const KB_SEARCH_SECTION_CONTENT_CAP = 4_000;
export const KB_SEARCH_COMBINED_CONTENT_CAP = 14_000;
export const KB_SEARCH_SERIALIZED_CAP = 16_000;
export const KB_EXACT_READ_SERIALIZED_CAP = 32_000;
export const KB_WRITE_RECEIPT_SERIALIZED_CAP = 2_000;

// --- Input schemas (strict: unknown properties are rejected) ---

const isoDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
	.refine((value) => {
		const parsed = new Date(`${value}T00:00:00Z`);
		return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
	}, 'Invalid calendar date');

const safeId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const searchPatientsSchema = z
	.strictObject({
		patient_id: safeId.optional(),
		name: z.string().trim().min(2).max(100).optional(),
		date_of_birth: isoDate.optional(),
		include_inactive: z.boolean().default(false),
		limit: z.number().int().min(1).max(MAX_PATIENT_RESULTS).default(5)
	})
	.refine(
		(value) =>
			value.patient_id !== undefined ||
			value.name !== undefined ||
			value.date_of_birth !== undefined,
		{ message: 'Provide at least one of patient_id, name, or date_of_birth' }
	);

const searchDenialsSchema = z
	.strictObject({
		denial_id: safeId.optional(),
		patient_id: safeId.optional(),
		is_closed: z.boolean().optional(),
		follow_up_from: isoDate.optional(),
		follow_up_to: isoDate.optional(),
		service_from: isoDate.optional(),
		service_to: isoDate.optional(),
		limit: z.number().int().min(1).max(MAX_DENIAL_RESULTS).default(10)
	})
	.refine(
		(value) =>
			value.denial_id !== undefined ||
			value.patient_id !== undefined ||
			value.is_closed !== undefined ||
			value.follow_up_from !== undefined ||
			value.follow_up_to !== undefined ||
			value.service_from !== undefined ||
			value.service_to !== undefined,
		{
			message:
				'Provide denial_id or at least one filter (patient_id, is_closed, follow_up range, or service range)'
		}
	)
	.refine(
		(value) =>
			!(value.follow_up_from && value.follow_up_to) || value.follow_up_from <= value.follow_up_to,
		{ message: 'follow_up_from must be on or before follow_up_to' }
	)
	.refine(
		(value) => !(value.service_from && value.service_to) || value.service_from <= value.service_to,
		{ message: 'service_from must be on or before service_to' }
	);

const searchKnowledgeRawSchema = z
	.strictObject({
		query: z.string().trim().min(2).max(300).optional(),
		limit: z.number().int().min(1).max(5).optional(),
		page_slug: knowledgeSlugSchema.optional()
	})
	.superRefine((value, ctx) => {
		const hasQuery = value.query !== undefined;
		const hasSlug = value.page_slug !== undefined;
		if (hasQuery && hasSlug) {
			ctx.addIssue({
				code: 'custom',
				message: 'Provide either query or page_slug, not both'
			});
			return;
		}
		if (!hasQuery && !hasSlug) {
			ctx.addIssue({
				code: 'custom',
				message: 'Provide either query or page_slug'
			});
			return;
		}
		if (hasSlug && value.limit !== undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['limit'],
				message: 'limit can only be used with query, not page_slug'
			});
		}
	});

type SearchKnowledgeInput =
	| { mode: 'search'; query: string; limit: number }
	| { mode: 'exact_read'; page_slug: string };

const searchKnowledgeSchema = {
	safeParse(
		data: unknown
	): { success: true; data: SearchKnowledgeInput } | { success: false; error: z.ZodError } {
		const parsed = searchKnowledgeRawSchema.safeParse(data);
		if (!parsed.success) return parsed;
		if (parsed.data.page_slug !== undefined) {
			return {
				success: true,
				data: { mode: 'exact_read', page_slug: parsed.data.page_slug }
			};
		}
		return {
			success: true,
			data: {
				mode: 'search',
				query: parsed.data.query!,
				limit: parsed.data.limit ?? 4
			}
		};
	}
};

const writeKnowledgeCreateSchema = z.strictObject({
	operation: z.literal('create'),
	title: knowledgeTitleSchema,
	body_markdown: knowledgeBodySchema,
	tags: knowledgeTagsSchema.default([])
});

const writeKnowledgeReplaceSchema = z.strictObject({
	operation: z.literal('replace'),
	slug: knowledgeSlugSchema,
	title: knowledgeTitleSchema,
	body_markdown: knowledgeBodySchema,
	tags: knowledgeTagsSchema.default([]),
	expected_updated_at: opaqueUpdatedAtSchema
});

const writeKnowledgeSchema = z.discriminatedUnion('operation', [
	writeKnowledgeCreateSchema,
	writeKnowledgeReplaceSchema
]);

type SearchPatientsInput = z.infer<typeof searchPatientsSchema>;
type SearchDenialsInput = z.infer<typeof searchDenialsSchema>;
export type WriteKnowledgeArgs = z.infer<typeof writeKnowledgeSchema>;

// --- Result helpers ---

function truncateText(value: string, max: number): string {
	return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * Split a free-text name into safe tokens for PostgREST ilike filters.
 * Strips characters that carry special meaning in PostgREST filter syntax or
 * SQL LIKE patterns (commas, parens, dots, %, _, ...) before they reach a query.
 */
function sanitizeNameTokens(name: string): string[] {
	return name
		.replace(/[^A-Za-z0-9' -]+/g, ' ')
		.split(/\s+/)
		.map((token) => token.trim())
		.filter((token) => token.length > 0)
		.slice(0, 3)
		.map((token) => token.slice(0, 40));
}

/** Read a single string field from a PostgREST many-to-one embedded relation. */
function relatedName(row: unknown, key: string, field: string): string | null {
	if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
	const value = (row as Record<string, unknown>)[key];
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const name = (value as Record<string, unknown>)[field];
	return typeof name === 'string' ? name : null;
}

function patientDisplayName(value: unknown): string | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const first = typeof record.first_name === 'string' ? record.first_name : '';
	const last = typeof record.last_name === 'string' ? record.last_name : '';
	const name = `${first} ${last}`.trim();
	return name === '' ? null : name;
}

function toKnowledgeEvent(ctx: ToolContext): RequestEvent {
	if (ctx.requestEvent) return ctx.requestEvent;
	return {
		locals: {
			getUser: async () => ({ id: ctx.userId }),
			supabase: ctx.supabase,
			requestId: ctx.eventContext.requestId,
			clientIp: ctx.eventContext.ipAddress
		}
	} as unknown as RequestEvent;
}

function ensureTurnState(ctx: ToolContext): KnowledgeTurnState {
	if (!ctx.turnState) {
		ctx.turnState = createKnowledgeTurnState();
	}
	return ctx.turnState;
}

function findMatchingExactRead(
	turnState: KnowledgeTurnState,
	slug: string,
	expectedUpdatedAt: string
): ExactReadRecord | null {
	const direct = turnState.exactReads.get(slug);
	if (direct && direct.updatedAt === expectedUpdatedAt) {
		return direct;
	}
	for (const record of turnState.exactReads.values()) {
		if (
			(record.canonicalSlug === slug || record.requestedSlugs.has(slug)) &&
			record.updatedAt === expectedUpdatedAt
		) {
			return record;
		}
	}
	return null;
}

function clearExactReadsForPage(turnState: KnowledgeTurnState, pageId: string): void {
	for (const [key, record] of turnState.exactReads.entries()) {
		if (record.pageId === pageId) {
			turnState.exactReads.delete(key);
		}
	}
}

// --- Tool handlers ---

async function executeSearchPatients(
	ctx: ToolContext,
	input: SearchPatientsInput
): Promise<ToolExecutionData> {
	// Explicit safe field list only — never select('*') and never return
	// insurance, contact, address, note, or denial data from this tool.
	let query = ctx.supabase
		.from('patients')
		.select('id, first_name, last_name, date_of_birth, is_active');

	if (input.patient_id !== undefined) query = query.eq('id', input.patient_id);
	if (!input.include_inactive) query = query.eq('is_active', true);
	if (input.date_of_birth !== undefined) query = query.eq('date_of_birth', input.date_of_birth);
	for (const token of sanitizeNameTokens(input.name ?? '')) {
		query = query.or(`first_name.ilike.%${token}%,last_name.ilike.%${token}%`);
	}

	const { data, error } = await query
		.order('last_name', { ascending: true })
		.order('first_name', { ascending: true })
		.order('id', { ascending: true })
		.limit(input.limit);

	if (error) throw new Error(`patient search failed: ${error.code ?? 'unknown'}`);

	// RLS already hides inaccessible rows, so an empty result is the neutral
	// not-available response for both missing and inaccessible records.
	const patients = (data ?? []).map((row) => ({
		patient_id: row.id,
		name: `${row.first_name} ${row.last_name}`.trim(),
		date_of_birth: row.date_of_birth,
		is_active: row.is_active
	}));

	return {
		data: {
			patients,
			count: patients.length,
			retrieved_at: new Date().toISOString()
		},
		meta: {
			rowCount: patients.length,
			patientIds: patients.map((patient) => patient.patient_id)
		}
	};
}

async function fetchDenialDetail(ctx: ToolContext, denialId: number): Promise<ToolExecutionData> {
	const { data: denial, error } = await ctx.supabase
		.from('denials')
		.select(
			'id, patient_id, service_start_date, service_end_date, billed_amount, paid_amount, is_closed, follow_up_date, created_at'
		)
		.eq('id', denialId)
		.maybeSingle();

	if (error) throw new Error(`denial lookup failed: ${error.code ?? 'unknown'}`);

	if (!denial) {
		// Neutral not-available: identical for missing and RLS-inaccessible records.
		return {
			data: {
				available: false,
				message: 'No accessible denial found for the given denial_id.',
				retrieved_at: new Date().toISOString()
			},
			meta: { rowCount: 0, denialIds: [] }
		};
	}

	const [notesResult, insurancesResult, labelsResult, patientResult] = await Promise.all([
		ctx.supabase
			.from('notes')
			.select('id, note, created_at')
			.eq('denial_id', denialId)
			.order('created_at', { ascending: false })
			.limit(MAX_NOTES_PER_DENIAL + 1),
		ctx.supabase.from('denials_insurances').select('insurances(name)').eq('denial_id', denialId),
		ctx.supabase.from('denials_labels').select('labels(label_name)').eq('denial_id', denialId),
		ctx.supabase
			.from('patients')
			.select('id, first_name, last_name, date_of_birth')
			.eq('id', denial.patient_id)
			.maybeSingle()
	]);

	const fetchError =
		notesResult.error ?? insurancesResult.error ?? labelsResult.error ?? patientResult.error;
	if (fetchError) throw new Error(`denial detail fetch failed: ${fetchError.code ?? 'unknown'}`);

	const noteRows = notesResult.data ?? [];
	const notesOmitted = noteRows.length > MAX_NOTES_PER_DENIAL;
	const notes = noteRows.slice(0, MAX_NOTES_PER_DENIAL).map((note) => ({
		note: truncateText(note.note, NOTE_CHAR_CAP),
		created_at: note.created_at
	}));

	const patient = patientResult.data;

	return {
		data: {
			available: true,
			denial: {
				id: denial.id,
				patient_id: denial.patient_id,
				service_start_date: denial.service_start_date,
				service_end_date: denial.service_end_date,
				billed_amount: denial.billed_amount,
				paid_amount: denial.paid_amount,
				is_closed: denial.is_closed,
				follow_up_date: denial.follow_up_date,
				created_at: denial.created_at
			},
			patient: patient
				? {
						patient_id: patient.id,
						name: `${patient.first_name} ${patient.last_name}`.trim(),
						date_of_birth: patient.date_of_birth
					}
				: null,
			insurances: (insurancesResult.data ?? [])
				.map((row) => relatedName(row, 'insurances', 'name'))
				.filter((name): name is string => name !== null),
			labels: (labelsResult.data ?? [])
				.map((row) => relatedName(row, 'labels', 'label_name'))
				.filter((name): name is string => name !== null),
			notes,
			notes_omitted: notesOmitted,
			retrieved_at: new Date().toISOString()
		},
		meta: { rowCount: 1, patientIds: [denial.patient_id], denialIds: [denial.id] }
	};
}

async function fetchDenialList(
	ctx: ToolContext,
	input: SearchDenialsInput
): Promise<ToolExecutionData> {
	// All filters go through the Supabase query builder; the model can never
	// supply SQL fragments or column names.
	let query = ctx.supabase
		.from('denials')
		.select(
			'id, patient_id, service_start_date, service_end_date, billed_amount, paid_amount, is_closed, follow_up_date, patients(first_name, last_name)'
		)
		.order('created_at', { ascending: false })
		.order('id', { ascending: false })
		.limit(input.limit + 1); // one extra row to compute has_more

	if (input.patient_id !== undefined) query = query.eq('patient_id', input.patient_id);
	if (input.is_closed !== undefined) query = query.eq('is_closed', input.is_closed);
	if (input.follow_up_from !== undefined) query = query.gte('follow_up_date', input.follow_up_from);
	if (input.follow_up_to !== undefined) query = query.lte('follow_up_date', input.follow_up_to);
	if (input.service_from !== undefined) query = query.gte('service_start_date', input.service_from);
	if (input.service_to !== undefined) query = query.lte('service_start_date', input.service_to);

	const { data, error } = await query;
	if (error) throw new Error(`denial search failed: ${error.code ?? 'unknown'}`);

	const rows = data ?? [];
	const hasMore = rows.length > input.limit;
	// Concise rows only — note bodies are never returned from a list search.
	const denials = rows.slice(0, input.limit).map((row) => ({
		denial_id: row.id,
		patient_id: row.patient_id,
		patient: patientDisplayName(row.patients),
		service_start_date: row.service_start_date,
		service_end_date: row.service_end_date,
		billed_amount: row.billed_amount,
		paid_amount: row.paid_amount,
		is_closed: row.is_closed,
		follow_up_date: row.follow_up_date
	}));

	return {
		data: {
			denials,
			count: denials.length,
			has_more: hasMore,
			retrieved_at: new Date().toISOString()
		},
		meta: {
			rowCount: denials.length,
			patientIds: [...new Set(denials.map((denial) => denial.patient_id))],
			denialIds: denials.map((denial) => denial.denial_id)
		}
	};
}

async function executeSearchDenials(
	ctx: ToolContext,
	input: SearchDenialsInput
): Promise<ToolExecutionData> {
	if (input.denial_id !== undefined) return fetchDenialDetail(ctx, input.denial_id);
	return fetchDenialList(ctx, input);
}

interface SearchKnowledgeSectionPayload {
	citation_id: string;
	title: string;
	slug: string;
	heading: string | null;
	content: string;
	tags: string[];
	updated: string;
	path: string;
}

function formatSearchKnowledgeSections(
	rawSections: SearchKnowledgeSectionPayload[],
	retrievedAt: string
): {
	serialized: string;
	truncated: boolean;
	keptSections: SearchKnowledgeSectionPayload[];
} {
	let remainingCombined = KB_SEARCH_COMBINED_CONTENT_CAP;
	let truncated = false;
	const kept: SearchKnowledgeSectionPayload[] = [];

	for (const section of rawSections) {
		if (remainingCombined <= 0) {
			truncated = true;
			break;
		}
		const maxForSection = Math.min(KB_SEARCH_SECTION_CONTENT_CAP, remainingCombined);
		let content = section.content;
		if (content.length > maxForSection) {
			content = maxForSection > 1 ? `${content.slice(0, maxForSection - 1)}…` : '…';
			truncated = true;
		}
		remainingCombined -= content.length;
		kept.push({ ...section, content });
	}

	const buildPayload = () => ({
		mode: 'search' as const,
		sections: kept,
		count: kept.length,
		...(truncated ? { truncated: true } : {}),
		retrieved_at: retrievedAt
	});

	let serialized = JSON.stringify(buildPayload());
	while (serialized.length > KB_SEARCH_SERIALIZED_CAP && kept.length > 0) {
		truncated = true;
		const excess = serialized.length - KB_SEARCH_SERIALIZED_CAP;
		const last = kept[kept.length - 1];
		// Trim the trailing section's content if enough content remains, else drop the hit.
		const targetLen = last.content.length - excess - 24;
		if (targetLen >= 64) {
			last.content = `${last.content.slice(0, targetLen)}…`;
		} else {
			kept.pop();
		}
		serialized = JSON.stringify(buildPayload());
	}

	return { serialized, truncated, keptSections: kept };
}

async function executeSearchKnowledge(
	ctx: ToolContext,
	input: SearchKnowledgeInput
): Promise<ToolExecutionData> {
	const reader = {
		event: toKnowledgeEvent(ctx),
		source: 'ai' as const,
		endpoint: 'ai.tool.search_knowledge'
	};

	if (input.mode === 'search') {
		const outcome = await searchKnowledge(reader, {
			q: input.query,
			limit: input.limit
		});
		const sections: SearchKnowledgeSectionPayload[] = outcome.sections.map((section) => ({
			citation_id: section.citation_id,
			title: section.title,
			slug: section.slug,
			heading: section.heading,
			content: section.content,
			tags: section.tags,
			updated: section.updated,
			path: section.path
		}));

		const formatted = formatSearchKnowledgeSections(sections, outcome.retrieved_at);
		return {
			data: {
				__preSerialized: formatted.serialized,
				truncated: formatted.truncated
			},
			reason: formatted.truncated ? 'result_truncated' : undefined,
			meta: {
				rowCount: formatted.keptSections.length,
				citationIds: formatted.keptSections.map((section) => section.citation_id)
			}
		};
	}

	// Exact read mode
	let lookup;
	try {
		lookup = await getKnowledgePage(reader, input.page_slug);
	} catch (err) {
		if (err instanceof KnowledgeServiceError && err.status === 404) {
			const payload = {
				mode: 'exact_read' as const,
				available: false,
				message: 'No accessible Knowledge Base page found for the given page_slug.',
				retrieved_at: new Date().toISOString()
			};
			return {
				data: {
					__preSerialized: JSON.stringify(payload),
					truncated: false
				},
				meta: { rowCount: 0, citationIds: [] }
			};
		}
		throw err;
	}

	const { page } = lookup;
	const retrievedAt = new Date().toISOString();
	const exactPayload = {
		mode: 'exact_read' as const,
		available: true,
		page: {
			id: page.id,
			title: page.title,
			slug: page.slug,
			body_markdown: page.body_markdown,
			tags: page.tags,
			updated_at: page.updated_at,
			path: page.path
		},
		retrieved_at: retrievedAt
	};
	const serialized = JSON.stringify(exactPayload);

	if (serialized.length > KB_EXACT_READ_SERIALIZED_CAP) {
		const tooLargePayload = {
			mode: 'exact_read' as const,
			available: false,
			error: 'page_too_large',
			message:
				'This Knowledge Base page is too large to read in full via AI chat. Edit it directly in the Knowledge Base editor.',
			title: truncateText(page.title, 120),
			slug: page.slug,
			path: page.path,
			editor_path: `${page.path}/edit`,
			retrieved_at: retrievedAt
		};
		return {
			data: {
				__preSerialized: JSON.stringify(tooLargePayload),
				truncated: false
			},
			reason: 'page_too_large',
			meta: { rowCount: 1, citationIds: [] }
		};
	}

	const turnState = ensureTurnState(ctx);
	const record: ExactReadRecord = {
		pageId: page.id,
		canonicalSlug: page.slug,
		requestedSlugs: new Set([page.slug, input.page_slug]),
		updatedAt: page.updated_at
	};
	turnState.exactReads.set(page.slug, record);
	turnState.exactReads.set(input.page_slug, record);

	return {
		data: {
			__preSerialized: serialized,
			truncated: false
		},
		meta: { rowCount: 1, citationIds: [] }
	};
}

function serializeWriteReceiptBounded(payload: Record<string, unknown>): {
	serialized: string;
	truncated: boolean;
} {
	let serialized = JSON.stringify(payload);
	if (serialized.length <= KB_WRITE_RECEIPT_SERIALIZED_CAP) {
		return { serialized, truncated: false };
	}

	const trimmed: Record<string, unknown> = { ...payload };
	if (typeof trimmed.title === 'string') {
		trimmed.title = truncateText(trimmed.title, 80);
	}
	if (typeof trimmed.message === 'string') {
		trimmed.message = truncateText(trimmed.message, 200);
	}
	if (Array.isArray(trimmed.fields)) {
		trimmed.fields = trimmed.fields.slice(0, 5);
	}
	serialized = JSON.stringify(trimmed);
	if (serialized.length <= KB_WRITE_RECEIPT_SERIALIZED_CAP) {
		return { serialized, truncated: true };
	}

	// Minimal valid fallback guaranteed under budget.
	const minimal: Record<string, unknown> = {
		status: typeof payload.status === 'string' ? payload.status : 'error',
		...(typeof payload.page_id === 'string' ? { page_id: payload.page_id } : {}),
		...(typeof payload.revision_id === 'string' ? { revision_id: payload.revision_id } : {}),
		...(typeof payload.path === 'string' ? { path: payload.path } : {}),
		...(typeof payload.updated_at === 'string' ? { updated_at: payload.updated_at } : {}),
		...(typeof payload.error === 'string' ? { error: payload.error } : {})
	};
	return { serialized: JSON.stringify(minimal), truncated: true };
}

function mapKnowledgeWriteServiceError(
	err: KnowledgeServiceError,
	turnState: KnowledgeTurnState
): ToolExecutionData {
	if (err.ambiguousCommit || err.code === 'write_status_unknown') {
		turnState.ambiguousWriteOccurred = true;
		return {
			data: {
				status: 'unknown',
				error: 'write_status_unknown',
				message: 'Write status unknown. Check the Knowledge Base before retrying.'
			},
			outcome: 'failed',
			reason: 'write_status_unknown'
		};
	}

	if (err.code === 'cancelled') {
		return {
			data: {
				status: 'cancelled',
				error: 'cancelled',
				message: 'Write cancelled before dispatch.'
			},
			outcome: 'failed',
			reason: 'cancelled'
		};
	}

	if (err.code === 'forbidden') {
		return {
			data: {
				status: 'error',
				error: 'forbidden',
				message: 'Not authorized to use this tool.'
			},
			outcome: 'denied',
			reason: 'missing_permission'
		};
	}

	if (err.code === 'version_conflict') {
		return {
			data: {
				status: 'error',
				error: 'version_conflict',
				message: err.message,
				...(err.current_updated_at ? { current_updated_at: err.current_updated_at } : {}),
				...(err.canonical_path ? { canonical_path: err.canonical_path } : {})
			},
			outcome: 'failed',
			reason: 'version_conflict'
		};
	}

	const safeFields = err.fields?.map((item) => ({
		field: item.field,
		code: item.code
	}));

	return {
		data: {
			status: 'error',
			error: err.code,
			message: err.message,
			...(safeFields && safeFields.length > 0 ? { fields: safeFields } : {})
		},
		outcome: 'failed',
		reason: err.code
	};
}

async function executeWriteKnowledge(
	ctx: ToolContext,
	input: WriteKnowledgeArgs
): Promise<ToolExecutionData> {
	const turnState = ensureTurnState(ctx);
	turnState.writeAttempted = true;

	if (turnState.ambiguousWriteOccurred) {
		return {
			data: {
				status: 'blocked',
				error: 'write_status_unknown',
				message:
					'A previous Knowledge Base write in this turn has an unknown status. Check the Knowledge Base before retrying.'
			},
			outcome: 'failed',
			reason: 'write_status_unknown'
		};
	}

	if (ctx.abortSignal?.aborted) {
		return {
			data: {
				status: 'cancelled',
				error: 'cancelled',
				message: 'Write cancelled before dispatch.'
			},
			outcome: 'failed',
			reason: 'cancelled'
		};
	}

	if (input.operation === 'replace') {
		const matched = findMatchingExactRead(turnState, input.slug, input.expected_updated_at);
		if (!matched) {
			return {
				data: {
					status: 'error',
					error: 'exact_read_required',
					message:
						'You must read the full page with search_knowledge using page_slug and match its current updated_at token in this turn before replacing it.'
				},
				outcome: 'failed',
				reason: 'exact_read_required'
			};
		}
	}

	// Pre-dispatch PHI check against turn-collected patient and denial identifiers.
	const idCheck = turnState.identifierTracker.checkDraft({
		title: input.title,
		body_markdown: input.body_markdown,
		tags: input.tags
	});
	if (!idCheck.ok) {
		return {
			data: {
				status: 'error',
				error: idCheck.code,
				message: idCheck.message,
				...(idCheck.code === 'turn_identifier_match' ? { fields: idCheck.fields } : {})
			},
			outcome: 'failed',
			reason: idCheck.code
		};
	}

	// Re-check cancellation immediately before RPC dispatch.
	if (ctx.abortSignal?.aborted) {
		return {
			data: {
				status: 'cancelled',
				error: 'cancelled',
				message: 'Write cancelled before dispatch.'
			},
			outcome: 'failed',
			reason: 'cancelled'
		};
	}

	const operationId = ctx.operationId ?? randomUUID();
	const request = {
		event: toKnowledgeEvent(ctx),
		source: 'ai' as const,
		endpoint: 'ai.tool.write_knowledge',
		operationId,
		serviceClient: ctx.serviceClient,
		abortSignal: ctx.abortSignal
	};

	try {
		const receipt =
			input.operation === 'create'
				? await createKnowledgePage(request, {
						title: input.title,
						body_markdown: input.body_markdown,
						tags: input.tags
					})
				: await replaceKnowledgePage(request, input.slug, {
						title: input.title,
						body_markdown: input.body_markdown,
						tags: input.tags,
						expected_updated_at: input.expected_updated_at
					});

		if (input.operation === 'replace') {
			clearExactReadsForPage(turnState, receipt.page_id);
		}

		return {
			data: {
				status: 'committed',
				operation: receipt.operation,
				replayed: receipt.replayed,
				page_id: receipt.page_id,
				revision_id: receipt.revision_id,
				revision_no: receipt.revision_no,
				title: receipt.title,
				slug: receipt.slug,
				path: receipt.path,
				updated_at: receipt.updated_at
			},
			outcome: 'success',
			meta: { rowCount: 1, citationIds: [] }
		};
	} catch (err) {
		if (err instanceof KnowledgeServiceError) {
			return mapKnowledgeWriteServiceError(err, turnState);
		}
		if (isKnowledgeTransportError(err)) {
			turnState.ambiguousWriteOccurred = true;
			return {
				data: {
					status: 'unknown',
					error: 'write_status_unknown',
					message: 'Write status unknown. Check the Knowledge Base before retrying.'
				},
				outcome: 'failed',
				reason: 'write_status_unknown'
			};
		}
		throw err;
	}
}

// --- Registry ---

const searchPatientsTool: ToolDefinition<SearchPatientsInput> = {
	name: 'search_patients',
	description:
		'Find a patient the current user is allowed to read. Use this to resolve a name or date of birth to a patient ID before calling search_denials. Returns only patient ID, name, date of birth, and active status.',
	parameters: {
		type: 'object',
		properties: {
			patient_id: { type: 'number', description: 'Exact patient ID' },
			name: {
				type: 'string',
				description: 'Full or partial patient name, matched case-insensitively'
			},
			date_of_birth: { type: 'string', description: 'Exact date of birth, YYYY-MM-DD' },
			include_inactive: {
				type: 'boolean',
				description: 'Include inactive (archived) patients. Default false.'
			},
			limit: { type: 'number', description: 'Maximum results, 1-10. Default 5.' }
		}
	},
	schema: searchPatientsSchema,
	requiredPermissions: ['ai.chat', 'patient.read'],
	timeoutMs: 10_000,
	maxResultChars: 8_000,
	execute: executeSearchPatients
};

const searchDenialsTool: ToolDefinition<SearchDenialsInput> = {
	name: 'search_denials',
	description:
		'Retrieve one denial in detail by denial_id, or a bounded list of denials the current user may read, filtered by patient, open/closed status, follow-up dates, or service dates. Requires denial_id or at least one filter. A detailed lookup includes payer, amounts, status, labels, follow-up date, and recent notes; use it for summaries and appeal drafts.',
	parameters: {
		type: 'object',
		properties: {
			denial_id: {
				type: 'number',
				description: 'Exact denial ID for a detailed single-denial lookup'
			},
			patient_id: { type: 'number', description: 'Filter by patient ID' },
			is_closed: {
				type: 'boolean',
				description: 'Filter by open (false) or closed (true) status'
			},
			follow_up_from: { type: 'string', description: 'Follow-up date on/after, YYYY-MM-DD' },
			follow_up_to: { type: 'string', description: 'Follow-up date on/before, YYYY-MM-DD' },
			service_from: { type: 'string', description: 'Service start date on/after, YYYY-MM-DD' },
			service_to: { type: 'string', description: 'Service start date on/before, YYYY-MM-DD' },
			limit: { type: 'number', description: 'Maximum rows for list searches, 1-20. Default 10.' }
		}
	},
	schema: searchDenialsSchema,
	requiredPermissions: ['ai.chat', 'ai.query_denials', 'denial.read'],
	timeoutMs: 10_000,
	maxResultChars: 24_000,
	execute: executeSearchDenials
};

const searchKnowledgeTool: ToolDefinition<SearchKnowledgeInput> = {
	name: 'search_knowledge',
	description:
		'Search the Knowledge Base for documented procedures, policies, definitions, payer workflows, and templates using {query, limit?}, OR read one full page by slug using {page_slug} (mutually exclusive). Use query for operational questions; use page_slug before replacing a page with write_knowledge.',
	parameters: {
		type: 'object',
		properties: {
			query: {
				type: 'string',
				description:
					'Operational question or keywords, 2-300 characters. Mutually exclusive with page_slug.'
			},
			limit: {
				type: 'number',
				description: 'Maximum sections to return for query search, 1-5. Default 4.'
			},
			page_slug: {
				type: 'string',
				description:
					'Canonical or historical page slug to read full page Markdown, tags, path, and updated_at token. Mutually exclusive with query.'
			}
		}
	},
	schema: searchKnowledgeSchema,
	requiredPermissions: ['ai.chat', 'knowledge.read'],
	timeoutMs: 10_000,
	maxResultChars: KB_EXACT_READ_SERIALIZED_CAP,
	execute: executeSearchKnowledge,
	formatOutput(result) {
		const raw = result.data as { __preSerialized?: string; truncated?: boolean };
		const serialized =
			typeof raw?.__preSerialized === 'string' ? raw.__preSerialized : JSON.stringify(result.data);
		return {
			serialized,
			truncated: raw?.truncated === true,
			reason: result.reason
		};
	}
};

const writeKnowledgeTool: ToolDefinition<WriteKnowledgeArgs> = {
	name: 'write_knowledge',
	description:
		'Create a new Knowledge Base page (operation="create") or replace an existing page in full (operation="replace"). Use ONLY when the current user explicitly asks to record or update operational Knowledge Base documentation. Replacing a page requires calling search_knowledge with page_slug in the current turn first and passing its updated_at token as expected_updated_at. Never include patient identifiers, record links, or case-specific facts.',
	parameters: {
		type: 'object',
		properties: {
			operation: {
				type: 'string',
				enum: ['create', 'replace'],
				description: 'Whether to create a new page or replace an existing page in full.'
			},
			slug: {
				type: 'string',
				description: 'Target page slug (required for operation="replace", forbidden for "create").'
			},
			title: {
				type: 'string',
				description: 'Page title, 1-120 characters.'
			},
			body_markdown: {
				type: 'string',
				description: 'Complete Markdown body of the operational Knowledge Base page.'
			},
			tags: {
				type: 'array',
				items: { type: 'string' },
				description: 'Up to 12 lowercase hyphenated tags.'
			},
			expected_updated_at: {
				type: 'string',
				description:
					'Opaque updated_at concurrency token returned by search_knowledge(page_slug) in the current turn (required for operation="replace", forbidden for "create").'
			}
		},
		required: ['operation', 'title', 'body_markdown', 'tags']
	},
	schema: writeKnowledgeSchema,
	requiredPermissions: ['ai.chat', 'knowledge.read', 'knowledge.write'],
	timeoutMs: 10_000,
	maxResultChars: KB_WRITE_RECEIPT_SERIALIZED_CAP,
	execute: executeWriteKnowledge,
	formatOutput(result) {
		const { serialized, truncated } = serializeWriteReceiptBounded(
			result.data as Record<string, unknown>
		);
		return {
			serialized,
			truncated,
			reason: result.reason ?? (truncated ? 'result_truncated' : undefined)
		};
	}
};

export const toolRegistry: Record<string, RegisteredTool> = {
	search_patients: searchPatientsTool,
	search_denials: searchDenialsTool,
	search_knowledge: searchKnowledgeTool,
	write_knowledge: writeKnowledgeTool
};

// --- Model-facing projection ---

/**
 * Tools to expose for one request: exactly those whose composite permission
 * requirements are explicitly satisfied right now AND whose optional availability
 * gate is open. Execution-time checks in executeToolCall() are the second,
 * authoritative boundary.
 */
export async function getVisibleToolDefinitions(
	ctx: ToolContext,
	effectivePermissions: Record<string, boolean>
): Promise<ChatCompletionTool[]> {
	const permitted = Object.values(toolRegistry).filter((tool) =>
		tool.requiredPermissions.every((key) => effectivePermissions[key] === true)
	);
	const availability = await Promise.all(
		permitted.map((tool) =>
			tool.isAvailable ? tool.isAvailable(ctx).catch(() => false) : Promise.resolve(true)
		)
	);
	return permitted
		.filter((_, index) => availability[index])
		.map((tool) => ({
			type: 'function',
			function: {
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters
			}
		}));
}

// --- Interaction type mapping for the chat-level ai_interactions row ---

export const toolInteractionType: Record<string, string> = {
	search_patients: 'patient_search_tool',
	search_denials: 'denial_search_tool',
	search_knowledge: 'knowledge_search_tool',
	write_knowledge: 'knowledge_write_tool'
};

// --- Executor ---

class ToolTimeoutError extends Error {}

function withTimeout<T>(
	promise: Promise<T>,
	timeoutMs: number,
	onTimeout?: () => void
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			onTimeout?.();
			reject(new ToolTimeoutError(`timed out after ${timeoutMs}ms`));
		}, timeoutMs);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			}
		);
	});
}

interface ReauthResult {
	allowed: boolean;
	missing?: string;
	roleIds: number[];
}

/**
 * Fresh permission resolution immediately before execution. Deliberately does
 * NOT honor break_glass.admin: break-glass access must never automatically
 * expose AI tools without an explicit grant.
 */
async function reauthorizeTool(
	supabase: SupabaseClient<Database>,
	userId: string,
	requiredPermissions: string[]
): Promise<ReauthResult> {
	const { data: assignments } = await supabase
		.from('user_role_assignments')
		.select('role_id')
		.eq('user_id', userId)
		.is('revoked_at', null);

	const roleIds = (assignments ?? []).map((assignment) => assignment.role_id);
	if (roleIds.length === 0) {
		return { allowed: false, missing: requiredPermissions[0], roleIds };
	}

	const { data: grants } = await supabase
		.from('role_permissions')
		.select('permission_key')
		.in('role_id', roleIds)
		.in('permission_key', requiredPermissions);

	const granted = new Set((grants ?? []).map((grant) => grant.permission_key));
	const missing = requiredPermissions.find((key) => !granted.has(key));
	return { allowed: missing === undefined, missing, roleIds };
}

interface ToolAuditEntry {
	tool: string;
	outcome: 'success' | 'denied' | 'failed';
	reason?: string;
	roleIds?: number[];
	missingPermission?: string;
	durationMs: number;
	resultChars?: number;
	meta?: ToolExecutionData['meta'];
}

/**
 * Per-attempt audit event on the app_events stream. Records IDs and counts
 * only — never arguments, note text, drafts, or patient demographics.
 */
function auditToolCall(ctx: ToolContext, entry: ToolAuditEntry): void {
	logAppEvent(ctx.eventContext, {
		eventName: 'ai.tool_call',
		featureArea: 'ai',
		outcome: entry.outcome,
		actorRoleIds: entry.roleIds ?? [],
		permissionKey: entry.missingPermission ?? null,
		subjectPatientId: entry.meta?.patientIds?.length === 1 ? entry.meta.patientIds[0] : null,
		subjectDenialId: entry.meta?.denialIds?.length === 1 ? entry.meta.denialIds[0] : null,
		durationMs: entry.durationMs,
		count: entry.meta?.rowCount ?? null,
		metadata: {
			tool: entry.tool,
			reason: entry.reason ?? null,
			resultChars: entry.resultChars ?? null,
			patientIds: entry.meta?.patientIds ?? [],
			denialIds: entry.meta?.denialIds ?? [],
			citationIds: entry.meta?.citationIds ?? []
		}
	});
}

function toolError(message: string): string {
	return JSON.stringify({ error: message });
}

function writeToolError(errorCode: string, message: string, status: 'error' | 'unknown' = 'error') {
	return JSON.stringify({ status, error: errorCode, message });
}

function formatZodIssues(error: z.ZodError): string {
	return error.issues
		.slice(0, 5)
		.map((issue) =>
			issue.path.length > 0
				? `${issue.path.map(String).join('.')}: ${issue.message}`
				: issue.message
		)
		.join('; ');
}

/**
 * Execute one tool call through the single server-side boundary: registry
 * lookup, execution-time reauthorization, strict argument parsing, limits,
 * and audit. Never throws — the model always receives a safe JSON string.
 */
export async function executeToolCall(
	ctx: ToolContext,
	toolName: string,
	rawArgs: string
): Promise<string> {
	const startedAt = Date.now();
	const isWriteTool = toolName === 'write_knowledge';

	// Mark the turn on the first encountered write_knowledge attempt before
	// reauthorization, validation, or dispatch.
	if (isWriteTool) {
		ensureTurnState(ctx).writeAttempted = true;
	}

	const tool = toolRegistry[toolName];

	if (!tool) {
		auditToolCall(ctx, {
			tool: toolName,
			outcome: 'denied',
			reason: 'unknown_tool',
			durationMs: Date.now() - startedAt
		});
		return toolError('Unknown tool.');
	}

	const auth = await reauthorizeTool(ctx.supabase, ctx.userId, tool.requiredPermissions);
	if (!auth.allowed) {
		auditToolCall(ctx, {
			tool: toolName,
			outcome: 'denied',
			reason: 'missing_permission',
			roleIds: auth.roleIds,
			missingPermission: auth.missing,
			durationMs: Date.now() - startedAt
		});
		return isWriteTool
			? writeToolError('forbidden', 'Not authorized to use this tool.')
			: toolError('Not authorized to use this tool.');
	}

	if (tool.isAvailable && !(await tool.isAvailable(ctx).catch(() => false))) {
		auditToolCall(ctx, {
			tool: toolName,
			outcome: 'denied',
			reason: 'feature_disabled',
			roleIds: auth.roleIds,
			durationMs: Date.now() - startedAt
		});
		return toolError('This tool is currently unavailable.');
	}

	let parsedArgs: unknown;
	try {
		parsedArgs = rawArgs.trim() === '' ? {} : JSON.parse(rawArgs);
	} catch {
		auditToolCall(ctx, {
			tool: toolName,
			outcome: 'failed',
			reason: 'validation_error',
			roleIds: auth.roleIds,
			durationMs: Date.now() - startedAt
		});
		return isWriteTool
			? writeToolError('validation_error', 'Invalid tool arguments: not valid JSON.')
			: toolError('Invalid tool arguments: not valid JSON.');
	}

	const parsed = tool.schema.safeParse(parsedArgs);
	if (!parsed.success) {
		auditToolCall(ctx, {
			tool: toolName,
			outcome: 'failed',
			reason: 'validation_error',
			roleIds: auth.roleIds,
			durationMs: Date.now() - startedAt
		});
		const message = `Invalid tool arguments: ${formatZodIssues(parsed.error)}`;
		return isWriteTool
			? serializeWriteReceiptBounded({
					status: 'error',
					error: 'validation_error',
					message
				}).serialized
			: toolError(message);
	}

	const execAbortController = new AbortController();
	const onParentAbort = () => execAbortController.abort();
	if (ctx.abortSignal?.aborted) {
		execAbortController.abort();
	} else {
		ctx.abortSignal?.addEventListener('abort', onParentAbort, { once: true });
	}
	const execCtx: ToolContext = {
		...ctx,
		abortSignal: execAbortController.signal
	};

	let result: ToolExecutionData;
	try {
		result = await withTimeout(tool.execute(execCtx, parsed.data), tool.timeoutMs, () => {
			execAbortController.abort();
		});
	} catch (err) {
		if (err instanceof ToolTimeoutError) {
			if (isWriteTool) {
				ensureTurnState(ctx).ambiguousWriteOccurred = true;
				auditToolCall(ctx, {
					tool: toolName,
					outcome: 'failed',
					reason: 'write_status_unknown',
					roleIds: auth.roleIds,
					durationMs: Date.now() - startedAt
				});
				return writeToolError(
					'write_status_unknown',
					'Write status unknown. Check the Knowledge Base before retrying.',
					'unknown'
				);
			}
			auditToolCall(ctx, {
				tool: toolName,
				outcome: 'failed',
				reason: 'timeout',
				roleIds: auth.roleIds,
				durationMs: Date.now() - startedAt
			});
			return toolError('The query took too long. Try a narrower search.');
		}
		if (err instanceof KnowledgeServiceError) {
			if (isWriteTool) {
				const mapped = mapKnowledgeWriteServiceError(err, ensureTurnState(ctx));
				const { serialized } = serializeWriteReceiptBounded(
					mapped.data as Record<string, unknown>
				);
				auditToolCall(ctx, {
					tool: toolName,
					outcome: mapped.outcome ?? 'failed',
					reason: mapped.reason ?? err.code,
					roleIds: auth.roleIds,
					durationMs: Date.now() - startedAt,
					resultChars: serialized.length
				});
				return serialized;
			}
			auditToolCall(ctx, {
				tool: toolName,
				outcome: err.status === 403 ? 'denied' : 'failed',
				reason: err.code,
				roleIds: auth.roleIds,
				durationMs: Date.now() - startedAt
			});
			return JSON.stringify({ error: err.code, message: err.message });
		}

		// Scrub raw details on write errors so draft content or DB internals never log.
		if (isWriteTool) {
			console.error('[ai/tools] write_knowledge execution failed:', {
				name: err instanceof Error ? err.name : 'Error'
			});
		} else {
			console.error(`[ai/tools] ${toolName} execution failed:`, err);
		}
		auditToolCall(ctx, {
			tool: toolName,
			outcome: 'failed',
			reason: 'internal_error',
			roleIds: auth.roleIds,
			durationMs: Date.now() - startedAt
		});
		return isWriteTool
			? writeToolError('internal_error', 'The tool failed to complete.')
			: toolError('The tool failed to complete.');
	} finally {
		ctx.abortSignal?.removeEventListener('abort', onParentAbort);
	}

	// Collect live patient and denial identifiers BEFORE display truncation and
	// before any subsequent tool dispatch in this turn.
	if (toolName === 'search_patients' || toolName === 'search_denials') {
		ctx.turnState?.identifierTracker.collectFromLiveToolResult(toolName, result.data);
	}

	let serialized: string;
	let truncated = false;
	let reason = result.reason;

	if (tool.formatOutput) {
		const formatted = tool.formatOutput(result, parsed.data);
		serialized = formatted.serialized;
		truncated = formatted.truncated;
		if (formatted.reason) reason = formatted.reason;
	} else {
		serialized = JSON.stringify(result.data);
		truncated = serialized.length > tool.maxResultChars;
		if (truncated) {
			serialized = `${serialized.slice(0, tool.maxResultChars)}…[truncated]`;
		}
	}

	auditToolCall(ctx, {
		tool: toolName,
		outcome: result.outcome ?? 'success',
		reason: reason ?? (truncated ? 'result_truncated' : undefined),
		roleIds: auth.roleIds,
		durationMs: Date.now() - startedAt,
		resultChars: serialized.length,
		meta: result.meta
	});
	return serialized;
}
