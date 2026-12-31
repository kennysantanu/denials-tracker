import { createClient, type PostgrestError, type SupabaseClient } from '@supabase/supabase-js';
import { env } from '$env/dynamic/private';
import type { Database, Json } from '$lib/supabase';
import { getServerSupabaseUrl } from '$lib/server/supabaseUrl';
import {
	AUDIT_WRITE_FAILED_MESSAGE,
	isTaggedAuditWriteFailure,
	recordAuditFailure
} from '$lib/server/auditHealth';
import {
	TITLE_RESERVED_MESSAGE,
	knowledgeCitationId,
	knowledgePagePath,
	knowledgeSectionPath
} from '$lib/knowledge/contracts.mjs';
import type { PreparedKnowledgeSection, SectionManifestEntry } from '$lib/knowledge/content.mjs';

export type KnowledgeDbClient = SupabaseClient<Database>;

export type KnowledgeErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 500 | 503;

export interface KnowledgeFieldError {
	field: string;
	code: string;
	message?: string;
}

export interface KnowledgeErrorOptions {
	fields?: KnowledgeFieldError[];
	current_updated_at?: string;
	canonical_path?: string;
	ambiguousCommit?: boolean;
	cause?: unknown;
}

export class KnowledgeServiceError extends Error {
	readonly status: KnowledgeErrorStatus;
	readonly code: string;
	readonly fields?: KnowledgeFieldError[];
	readonly current_updated_at?: string;
	readonly canonical_path?: string;
	readonly ambiguousCommit?: boolean;

	constructor(
		status: KnowledgeErrorStatus,
		code: string,
		message: string,
		options?: KnowledgeErrorOptions
	) {
		super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = 'KnowledgeServiceError';
		this.status = status;
		this.code = code;
		if (options?.fields && options.fields.length > 0) this.fields = options.fields;
		if (options?.current_updated_at) this.current_updated_at = options.current_updated_at;
		if (options?.canonical_path) this.canonical_path = options.canonical_path;
		if (options?.ambiguousCommit) this.ambiguousCommit = options.ambiguousCommit;
	}
}

export interface KnowledgePageSummary {
	id: string;
	title: string;
	slug: string;
	tags: string[];
	created_at: string;
	updated_at: string;
	deleted_at?: string | null;
	path: string;
}

export interface KnowledgePageSection {
	id: string;
	ordinal: number;
	heading: string | null;
	heading_search_text: string;
	content_markdown: string;
}

export interface KnowledgePageDetail extends KnowledgePageSummary {
	title_key: string;
	body_markdown: string;
	created_by: string;
	updated_by: string;
	deleted_by: string | null;
	sections: KnowledgePageSection[];
}

export interface KnowledgePageLookup {
	page: KnowledgePageDetail;
	isHistoricalSlug: boolean;
}

export interface KnowledgePageList {
	pages: KnowledgePageSummary[];
	next_cursor: string | null;
}

export interface KnowledgeSearchSectionResult {
	citation_id: string;
	page_id: string;
	section_id: string;
	ordinal: number;
	title: string;
	slug: string;
	heading: string | null;
	content: string;
	tags: string[];
	updated: string;
	path: string;
	exact_title_match: boolean;
	exact_heading_match: boolean;
	code_phrase_match: boolean;
	matched_term_count: number;
	exact_term_count: number;
	rank_score: number;
}

export interface KnowledgeTagEntry {
	tag: string;
	page_count: number;
}

export interface KnowledgeTitleSuggestion {
	title: string;
	slug: string;
	path: string;
}

export interface KnowledgeTagSuggestion {
	tag: string;
}

export interface KnowledgeLinkTarget {
	page_id: string;
	title: string;
	slug: string;
	path: string;
}

export type KnowledgeLinkMap = Record<string, KnowledgeLinkTarget>;

export interface KnowledgeRevisionSummary {
	id: string;
	page_id: string;
	revision_no: number;
	operation: 'create' | 'update' | 'delete' | 'restore' | 'import';
	source: 'ui' | 'api' | 'ai' | 'import';
	actor_ref: string;
	request_id: string;
	operation_id: string;
	recorded_at: string;
	title: string;
	slug: string;
	tags: string[];
	is_deleted: boolean;
	restored_from_revision_id: string | null;
}

export interface KnowledgeRevisionDetail extends KnowledgeRevisionSummary {
	body_markdown: string;
	section_manifest: SectionManifestEntry[];
}

export interface KnowledgeMutationReceipt {
	replayed: boolean;
	operation: 'create' | 'update' | 'delete' | 'restore';
	page_id: string;
	revision_id: string;
	revision_no: number;
	restored_from_revision_id?: string | null;
	title: string;
	slug: string;
	path: string;
	tags: string[];
	created_at: string;
	updated_at: string;
}

export interface KnowledgeImportReceipt {
	status: 'imported' | 'skipped_existing';
	page_id: string;
	revision_id: string | null;
	revision_no?: number;
	slug: string;
	path: string;
	updated_at: string;
}

const VALIDATION_FIELD_SET = new Set([
	'title',
	'slug',
	'body_markdown',
	'tags',
	'tag',
	'prefix',
	'keys',
	'expected_updated_at',
	'revision_id',
	'operation_id',
	'source',
	'source_key',
	'source_sha256'
]);

const TRANSPORT_CODE_RE =
	/^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ABORT_ERR|UND_ERR_[A-Z0-9_]+)$/;
const TRANSPORT_MESSAGE_RE =
	/(fetch failed|fetcherror|network|econnrefused|econnreset|etimedout|enotfound|eai_again|aborterror|socket hang up|aborted)/i;

let cachedServiceClient: KnowledgeDbClient | null = null;

/**
 * Returns a dedicated service-role Supabase client for trusted Knowledge Base
 * mutation RPCs. Never falls back to a caller-scoped client.
 */
export function getKnowledgeServiceClient(): KnowledgeDbClient {
	const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
	if (!serviceRoleKey) {
		throw new KnowledgeServiceError(
			500,
			'service_configuration_error',
			'Knowledge Base write service is not configured.'
		);
	}

	if (!cachedServiceClient) {
		cachedServiceClient = createClient<Database>(getServerSupabaseUrl(), serviceRoleKey, {
			auth: {
				persistSession: false,
				autoRefreshToken: false,
				detectSessionInUrl: false
			}
		});
	}

	return cachedServiceClient;
}

/**
 * Test-only helper to clear the cached service-role client between unit tests.
 */
export function resetKnowledgeServiceClient(): void {
	cachedServiceClient = null;
}

export function isKnowledgeTransportError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const rec = error as Record<string, unknown>;
	if (typeof rec.code === 'string' && TRANSPORT_CODE_RE.test(rec.code)) return true;
	if (rec.name === 'AbortError' || rec.name === 'FetchError') return true;
	if (typeof rec.message === 'string' && TRANSPORT_MESSAGE_RE.test(rec.message)) return true;
	if (rec.cause && typeof rec.cause === 'object') return isKnowledgeTransportError(rec.cause);
	return false;
}

function parseJsonDetail(raw: string | null | undefined): Record<string, unknown> | null {
	if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/**
 * Translates a PostgREST / PostgreSQL RPC error into a sanitized KnowledgeServiceError
 * without leaking raw database internals or ownership details.
 */
export function mapKnowledgeRpcError(error: PostgrestError): KnowledgeServiceError {
	if (isTaggedAuditWriteFailure(error)) {
		recordAuditFailure(error, { fromDbResponse: true });
		return new KnowledgeServiceError(500, 'audit_write_failed', AUDIT_WRITE_FAILED_MESSAGE, {
			cause: error
		});
	}

	if (error.code === '42501') {
		if (error.hint === 'unauthenticated') {
			return new KnowledgeServiceError(401, 'unauthenticated', 'Authentication required.', {
				cause: error
			});
		}
		return new KnowledgeServiceError(
			403,
			'forbidden',
			'You do not have permission to perform this Knowledge Base action.',
			{ cause: error }
		);
	}

	if (error.code === 'P0002') {
		return new KnowledgeServiceError(404, 'not_found', 'Knowledge page not found.', {
			cause: error
		});
	}

	if (error.code === '22007' || error.code === '22008') {
		return new KnowledgeServiceError(400, 'validation_error', 'Invalid concurrency token.', {
			fields: [{ field: 'expected_updated_at', code: 'invalid_token' }],
			cause: error
		});
	}

	if (error.code === '22023' && error.hint === 'validation_error') {
		const field =
			typeof error.details === 'string' && VALIDATION_FIELD_SET.has(error.details)
				? error.details
				: undefined;
		return new KnowledgeServiceError(
			400,
			'validation_error',
			error.message || 'Invalid Knowledge Base input.',
			{
				fields: field ? [{ field, code: 'invalid' }] : undefined,
				cause: error
			}
		);
	}

	if (error.code === 'P0001' && error.hint === 'conflict') {
		const detail = parseJsonDetail(error.details);
		const code = typeof detail?.code === 'string' ? detail.code : 'conflict';

		if (code === 'title_reserved') {
			return new KnowledgeServiceError(409, 'title_reserved', TITLE_RESERVED_MESSAGE, {
				fields: [{ field: 'title', code: 'title_reserved' }],
				cause: error
			});
		}

		if (code === 'version_conflict') {
			return new KnowledgeServiceError(
				409,
				'version_conflict',
				'This page changed since you loaded it. Reload and review before saving.',
				{
					current_updated_at:
						typeof detail?.current_updated_at === 'string' ? detail.current_updated_at : undefined,
					canonical_path:
						typeof detail?.canonical_path === 'string' ? detail.canonical_path : undefined,
					cause: error
				}
			);
		}

		if (code === 'operation_id_mismatch') {
			return new KnowledgeServiceError(
				409,
				'operation_id_mismatch',
				'Operation identifier was already used for a different request.',
				{ cause: error }
			);
		}

		return new KnowledgeServiceError(
			409,
			code,
			error.message || 'Conflict while updating the Knowledge Base.',
			{ cause: error }
		);
	}

	// Confirmed database lock or statement cancellation — no transaction committed.
	if (error.code === '55P03' || error.code === '57014') {
		return new KnowledgeServiceError(
			503,
			'database_timeout',
			'The operation timed out before saving. No changes were committed.',
			{ cause: error }
		);
	}

	if (
		error.code === '53300' ||
		error.code === '57P01' ||
		error.code === '57P02' ||
		error.code === '57P03' ||
		error.code === '08000' ||
		error.code === '08003' ||
		error.code === '08006' ||
		error.code.startsWith('PGRST0')
	) {
		return new KnowledgeServiceError(
			503,
			'service_unavailable',
			'Knowledge Base storage is temporarily unavailable. Please retry shortly.',
			{ cause: error }
		);
	}

	return new KnowledgeServiceError(
		500,
		'database_error',
		'An unexpected error occurred while accessing the Knowledge Base.',
		{ cause: error }
	);
}

// ---------------------------------------------------------------------------
// Cursor encoding helpers (keyset pagination)
// ---------------------------------------------------------------------------

function encodeBase64Url(value: string): string {
	const bytes = new TextEncoder().encode(value);
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(token: string): string | null {
	try {
		const padded = token.replace(/-/g, '+').replace(/_/g, '/');
		const mod = padded.length % 4;
		const full = mod === 0 ? padded : padded + '='.repeat(4 - mod);
		const binary = atob(full);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return new TextDecoder().decode(bytes);
	} catch {
		return null;
	}
}

interface ActiveListCursor {
	title_key: string;
	id: string;
}

interface DeletedListCursor {
	deleted_at: string;
	id: string;
}

interface HistoryCursor {
	revision_no: number;
}

function parseActiveListCursor(raw: string): ActiveListCursor {
	const decoded = decodeBase64Url(raw);
	if (!decoded) {
		throw new KnowledgeServiceError(400, 'validation_error', 'Invalid pagination cursor.', {
			fields: [{ field: 'cursor', code: 'invalid' }]
		});
	}
	try {
		const parsed = JSON.parse(decoded) as Partial<ActiveListCursor>;
		if (typeof parsed.title_key === 'string' && typeof parsed.id === 'string') {
			return { title_key: parsed.title_key, id: parsed.id };
		}
	} catch {
		// Fall through to validation error.
	}
	throw new KnowledgeServiceError(400, 'validation_error', 'Invalid pagination cursor.', {
		fields: [{ field: 'cursor', code: 'invalid' }]
	});
}

function parseDeletedListCursor(raw: string): DeletedListCursor {
	const decoded = decodeBase64Url(raw);
	if (!decoded) {
		throw new KnowledgeServiceError(400, 'validation_error', 'Invalid pagination cursor.', {
			fields: [{ field: 'cursor', code: 'invalid' }]
		});
	}
	try {
		const parsed = JSON.parse(decoded) as Partial<DeletedListCursor>;
		if (typeof parsed.deleted_at === 'string' && typeof parsed.id === 'string') {
			return { deleted_at: parsed.deleted_at, id: parsed.id };
		}
	} catch {
		// Fall through to validation error.
	}
	throw new KnowledgeServiceError(400, 'validation_error', 'Invalid pagination cursor.', {
		fields: [{ field: 'cursor', code: 'invalid' }]
	});
}

function parseHistoryCursor(raw: string): HistoryCursor {
	const decoded = decodeBase64Url(raw);
	if (!decoded) {
		throw new KnowledgeServiceError(400, 'validation_error', 'Invalid pagination cursor.', {
			fields: [{ field: 'cursor', code: 'invalid' }]
		});
	}
	try {
		const parsed = JSON.parse(decoded) as Partial<HistoryCursor>;
		if (
			typeof parsed.revision_no === 'number' &&
			Number.isInteger(parsed.revision_no) &&
			parsed.revision_no > 0
		) {
			return { revision_no: parsed.revision_no };
		}
	} catch {
		// Fall through to validation error.
	}
	throw new KnowledgeServiceError(400, 'validation_error', 'Invalid pagination cursor.', {
		fields: [{ field: 'cursor', code: 'invalid' }]
	});
}

function escapePostgrestQuotedValue(value: string): string {
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// ---------------------------------------------------------------------------
// Caller-scoped read queries and invoker RPCs
// ---------------------------------------------------------------------------

export async function dbListKnowledgePages(
	client: KnowledgeDbClient,
	input: {
		tag?: string | null;
		limit: number;
		cursor?: string | null;
		deleted?: boolean;
	}
): Promise<KnowledgePageList> {
	const fetchLimit = input.limit + 1;
	const isDeleted = input.deleted === true;

	let query = client
		.from('knowledge_pages')
		.select('id, title, title_key, slug, tags, created_at, updated_at, deleted_at');

	if (isDeleted) {
		query = query.not('deleted_at', 'is', null);
	} else {
		query = query.is('deleted_at', null);
	}

	if (input.tag) {
		query = query.contains('tags', [input.tag]);
	}

	if (input.cursor) {
		if (isDeleted) {
			const cur = parseDeletedListCursor(input.cursor);
			const ts = escapePostgrestQuotedValue(cur.deleted_at);
			const id = escapePostgrestQuotedValue(cur.id);
			query = query.or(`deleted_at.lt.${ts},and(deleted_at.eq.${ts},id.gt.${id})`);
		} else {
			const cur = parseActiveListCursor(input.cursor);
			const tk = escapePostgrestQuotedValue(cur.title_key);
			const id = escapePostgrestQuotedValue(cur.id);
			query = query.or(`title_key.gt.${tk},and(title_key.eq.${tk},id.gt.${id})`);
		}
	}

	if (isDeleted) {
		query = query.order('deleted_at', { ascending: false }).order('id', { ascending: true });
	} else {
		query = query.order('title_key', { ascending: true }).order('id', { ascending: true });
	}

	const { data, error } = await query.limit(fetchLimit);
	if (error) throw mapKnowledgeRpcError(error);

	const rows = data ?? [];
	const hasMore = rows.length > input.limit;
	const pageRows = hasMore ? rows.slice(0, input.limit) : rows;
	const last = pageRows[pageRows.length - 1];

	let next_cursor: string | null = null;
	if (hasMore && last) {
		next_cursor = isDeleted
			? encodeBase64Url(JSON.stringify({ deleted_at: last.deleted_at, id: last.id }))
			: encodeBase64Url(JSON.stringify({ title_key: last.title_key, id: last.id }));
	}

	return {
		pages: pageRows.map((row) => ({
			id: row.id,
			title: row.title,
			slug: row.slug,
			tags: row.tags,
			created_at: row.created_at,
			updated_at: row.updated_at,
			...(isDeleted ? { deleted_at: row.deleted_at } : {}),
			path: knowledgePagePath(row.slug)
		})),
		next_cursor
	};
}

export async function dbSearchKnowledgeSections(
	client: KnowledgeDbClient,
	input: {
		normalizedQuery: string;
		terms: string[];
		codePhrases: string[];
		tag?: string | null;
		limit: number;
	}
): Promise<KnowledgeSearchSectionResult[]> {
	const { data, error } = await client.rpc('search_knowledge_sections', {
		p_normalized_query: input.normalizedQuery,
		p_terms: input.terms,
		p_code_phrases: input.codePhrases,
		p_tag: input.tag ?? null,
		p_limit: input.limit
	});

	if (error) throw mapKnowledgeRpcError(error);

	return (data ?? []).map((row) => ({
		citation_id: knowledgeCitationId(row.page_id, row.section_id),
		page_id: row.page_id,
		section_id: row.section_id,
		ordinal: row.ordinal,
		title: row.title,
		slug: row.slug,
		heading: row.heading,
		content: row.content_markdown,
		tags: row.tags,
		updated: row.updated_at,
		path: knowledgeSectionPath(row.slug, row.section_id),
		exact_title_match: row.exact_title_match,
		exact_heading_match: row.exact_heading_match,
		code_phrase_match: row.code_phrase_match,
		matched_term_count: row.matched_term_count,
		exact_term_count: row.exact_term_count,
		rank_score: row.rank_score
	}));
}

export async function dbGetKnowledgePageBySlug(
	client: KnowledgeDbClient,
	slug: string,
	includeDeleted = false
): Promise<KnowledgePageLookup | null> {
	const { data, error } = await client.rpc('get_knowledge_page_by_slug', {
		p_slug: slug,
		p_include_deleted: includeDeleted
	});

	if (error) throw mapKnowledgeRpcError(error);
	if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

	const raw = data as Record<string, unknown>;
	const canonicalSlug = String(raw.slug);

	return {
		page: {
			id: String(raw.id),
			title: String(raw.title),
			title_key: String(raw.title_key),
			slug: canonicalSlug,
			body_markdown: String(raw.body_markdown),
			tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
			created_at: String(raw.created_at),
			updated_at: String(raw.updated_at),
			created_by: String(raw.created_by),
			updated_by: String(raw.updated_by),
			deleted_at: typeof raw.deleted_at === 'string' ? raw.deleted_at : null,
			deleted_by: typeof raw.deleted_by === 'string' ? raw.deleted_by : null,
			path: knowledgePagePath(canonicalSlug),
			sections: Array.isArray(raw.sections)
				? (raw.sections as Array<Record<string, unknown>>).map((sec) => ({
						id: String(sec.id),
						ordinal: Number(sec.ordinal),
						heading: typeof sec.heading === 'string' ? sec.heading : null,
						heading_search_text: String(sec.heading_search_text ?? ''),
						content_markdown: String(sec.content_markdown ?? '')
					}))
				: []
		},
		isHistoricalSlug: raw.is_historical_slug === true
	};
}

export async function dbListKnowledgeTags(
	client: KnowledgeDbClient,
	limit: number
): Promise<KnowledgeTagEntry[]> {
	const { data, error } = await client.rpc('list_knowledge_tags', {
		p_limit: limit
	});
	if (error) throw mapKnowledgeRpcError(error);

	return (data ?? []).map((row) => ({
		tag: row.tag,
		page_count: Number(row.page_count)
	}));
}

export async function dbSuggestKnowledgeTags(
	client: KnowledgeDbClient,
	prefix: string,
	limit: number
): Promise<KnowledgeTagSuggestion[]> {
	const { data, error } = await client.rpc('suggest_knowledge_tags', {
		p_prefix: prefix,
		p_limit: limit
	});
	if (error) throw mapKnowledgeRpcError(error);

	return (data ?? []).map((row) => ({ tag: row.tag }));
}

export async function dbSuggestKnowledgeTitles(
	client: KnowledgeDbClient,
	prefix: string,
	limit: number
): Promise<KnowledgeTitleSuggestion[]> {
	const { data, error } = await client.rpc('suggest_knowledge_titles', {
		p_prefix: prefix,
		p_limit: limit
	});
	if (error) throw mapKnowledgeRpcError(error);

	return (data ?? []).map((row) => ({
		title: row.title,
		slug: row.slug,
		path: knowledgePagePath(row.slug)
	}));
}

export async function dbResolveKnowledgeTitles(
	client: KnowledgeDbClient,
	titleKeys: readonly string[]
): Promise<KnowledgeLinkMap> {
	if (titleKeys.length === 0) return {};

	const { data, error } = await client.rpc('resolve_knowledge_titles', {
		p_title_keys: [...titleKeys]
	});
	if (error) throw mapKnowledgeRpcError(error);

	const map: KnowledgeLinkMap = {};
	for (const row of data ?? []) {
		map[row.title_key] = {
			page_id: row.page_id,
			title: row.title,
			slug: row.slug,
			path: knowledgePagePath(row.slug)
		};
	}
	return map;
}

export async function dbListKnowledgeRevisions(
	client: KnowledgeDbClient,
	pageId: string,
	input: { limit: number; cursor?: string | null }
): Promise<{ revisions: KnowledgeRevisionSummary[]; next_cursor: string | null }> {
	const fetchLimit = input.limit + 1;
	let query = client
		.from('knowledge_revisions')
		.select(
			'id, page_id, revision_no, operation, source, actor_ref, request_id, operation_id, recorded_at, title, slug, tags, is_deleted, restored_from_revision_id'
		)
		.eq('page_id', pageId);

	if (input.cursor) {
		const cur = parseHistoryCursor(input.cursor);
		query = query.lt('revision_no', cur.revision_no);
	}

	const { data, error } = await query.order('revision_no', { ascending: false }).limit(fetchLimit);
	if (error) throw mapKnowledgeRpcError(error);

	const rows = data ?? [];
	const hasMore = rows.length > input.limit;
	const items = hasMore ? rows.slice(0, input.limit) : rows;
	const last = items[items.length - 1];

	return {
		revisions: items.map((row) => ({
			id: row.id,
			page_id: row.page_id,
			revision_no: row.revision_no,
			operation: row.operation as KnowledgeRevisionSummary['operation'],
			source: row.source as KnowledgeRevisionSummary['source'],
			actor_ref: row.actor_ref,
			request_id: row.request_id,
			operation_id: row.operation_id,
			recorded_at: row.recorded_at,
			title: row.title,
			slug: row.slug,
			tags: row.tags,
			is_deleted: row.is_deleted,
			restored_from_revision_id: row.restored_from_revision_id
		})),
		next_cursor:
			hasMore && last ? encodeBase64Url(JSON.stringify({ revision_no: last.revision_no })) : null
	};
}

export async function dbGetKnowledgeRevision(
	client: KnowledgeDbClient,
	pageId: string,
	revisionId: string
): Promise<KnowledgeRevisionDetail | null> {
	const { data, error } = await client
		.from('knowledge_revisions')
		.select(
			'id, page_id, revision_no, operation, source, actor_ref, request_id, operation_id, recorded_at, title, slug, body_markdown, tags, is_deleted, section_manifest, restored_from_revision_id'
		)
		.eq('page_id', pageId)
		.eq('id', revisionId)
		.maybeSingle();

	if (error) throw mapKnowledgeRpcError(error);
	if (!data) return null;

	const rawManifest = Array.isArray(data.section_manifest) ? data.section_manifest : [];
	const section_manifest: SectionManifestEntry[] = rawManifest
		.filter(
			(entry): entry is { [key: string]: Json | undefined } =>
				entry !== null && typeof entry === 'object' && !Array.isArray(entry)
		)
		.map((entry) => ({
			id: String(entry.id),
			ordinal: Number(entry.ordinal),
			heading: typeof entry.heading === 'string' ? entry.heading : null
		}));

	return {
		id: data.id,
		page_id: data.page_id,
		revision_no: data.revision_no,
		operation: data.operation as KnowledgeRevisionDetail['operation'],
		source: data.source as KnowledgeRevisionDetail['source'],
		actor_ref: data.actor_ref,
		request_id: data.request_id,
		operation_id: data.operation_id,
		recorded_at: data.recorded_at,
		title: data.title,
		slug: data.slug,
		body_markdown: data.body_markdown,
		tags: data.tags,
		is_deleted: data.is_deleted,
		section_manifest,
		restored_from_revision_id: data.restored_from_revision_id
	};
}

// ---------------------------------------------------------------------------
// Service-role mutation RPC wrappers
// ---------------------------------------------------------------------------

function parseMutationReceipt(raw: Json): KnowledgeMutationReceipt {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new KnowledgeServiceError(
			500,
			'database_error',
			'Unexpected response from Knowledge Base mutation.'
		);
	}
	const obj = raw as Record<string, unknown>;
	return {
		replayed: obj.replayed === true,
		operation: obj.operation as KnowledgeMutationReceipt['operation'],
		page_id: String(obj.page_id),
		revision_id: String(obj.revision_id),
		revision_no: Number(obj.revision_no),
		...(obj.restored_from_revision_id !== undefined
			? {
					restored_from_revision_id:
						typeof obj.restored_from_revision_id === 'string' ? obj.restored_from_revision_id : null
				}
			: {}),
		title: String(obj.title),
		slug: String(obj.slug),
		path: String(obj.path),
		tags: Array.isArray(obj.tags) ? obj.tags.map(String) : [],
		created_at: String(obj.created_at),
		updated_at: String(obj.updated_at)
	};
}

function serializePreparedSections(sections: readonly PreparedKnowledgeSection[]): Json {
	return sections.map((sec) => ({
		id: sec.id,
		ordinal: sec.ordinal,
		heading: sec.heading,
		content_markdown: sec.content_markdown,
		title_search_text: sec.title_search_text,
		heading_search_text: sec.heading_search_text,
		tag_search_text: sec.tag_search_text,
		body_search_text: sec.body_search_text
	}));
}

function handleWriteCallException(err: unknown): never {
	if (err instanceof KnowledgeServiceError) throw err;
	if (isKnowledgeTransportError(err)) {
		throw new KnowledgeServiceError(
			503,
			'write_status_unknown',
			'Write status unknown. Check the Knowledge Base before retrying.',
			{ ambiguousCommit: true, cause: err }
		);
	}
	throw new KnowledgeServiceError(
		500,
		'database_error',
		'An unexpected error occurred while saving the Knowledge Base page.',
		{ cause: err }
	);
}

export async function dbCreateKnowledgePage(
	serviceClient: KnowledgeDbClient,
	params: {
		actorId: string;
		source: 'ui' | 'api' | 'ai';
		operationId: string;
		requestId: string;
		title: string;
		titleKey: string;
		slugBase: string;
		bodyMarkdown: string;
		tags: string[];
		sections: readonly PreparedKnowledgeSection[];
		ipAddress?: string | null;
	}
): Promise<KnowledgeMutationReceipt> {
	try {
		const { data, error } = await serviceClient.rpc('create_knowledge_page', {
			p_actor_id: params.actorId,
			p_source: params.source,
			p_operation_id: params.operationId,
			p_request_id: params.requestId,
			p_title: params.title,
			p_title_key: params.titleKey,
			p_slug_base: params.slugBase,
			p_body_markdown: params.bodyMarkdown,
			p_tags: params.tags,
			p_sections: serializePreparedSections(params.sections),
			p_ip_address: params.ipAddress ?? null
		});
		if (error) {
			if (isKnowledgeTransportError(error)) handleWriteCallException(error);
			throw mapKnowledgeRpcError(error);
		}
		return parseMutationReceipt(data);
	} catch (err) {
		handleWriteCallException(err);
	}
}

export async function dbReplaceKnowledgePage(
	serviceClient: KnowledgeDbClient,
	params: {
		actorId: string;
		source: 'ui' | 'api' | 'ai';
		operationId: string;
		requestId: string;
		slug: string;
		expectedUpdatedAt: string;
		title: string;
		titleKey: string;
		slugBase: string;
		bodyMarkdown: string;
		tags: string[];
		sections: readonly PreparedKnowledgeSection[];
		ipAddress?: string | null;
	}
): Promise<KnowledgeMutationReceipt> {
	try {
		const { data, error } = await serviceClient.rpc('replace_knowledge_page', {
			p_actor_id: params.actorId,
			p_source: params.source,
			p_operation_id: params.operationId,
			p_request_id: params.requestId,
			p_slug: params.slug,
			p_expected_updated_at: params.expectedUpdatedAt,
			p_title: params.title,
			p_title_key: params.titleKey,
			p_slug_base: params.slugBase,
			p_body_markdown: params.bodyMarkdown,
			p_tags: params.tags,
			p_sections: serializePreparedSections(params.sections),
			p_ip_address: params.ipAddress ?? null
		});
		if (error) {
			if (isKnowledgeTransportError(error)) handleWriteCallException(error);
			throw mapKnowledgeRpcError(error);
		}
		return parseMutationReceipt(data);
	} catch (err) {
		handleWriteCallException(err);
	}
}

export async function dbDeleteKnowledgePage(
	serviceClient: KnowledgeDbClient,
	params: {
		actorId: string;
		source: 'ui' | 'api';
		operationId: string;
		requestId: string;
		slug: string;
		expectedUpdatedAt: string;
		ipAddress?: string | null;
	}
): Promise<KnowledgeMutationReceipt> {
	try {
		const { data, error } = await serviceClient.rpc('delete_knowledge_page', {
			p_actor_id: params.actorId,
			p_source: params.source,
			p_operation_id: params.operationId,
			p_request_id: params.requestId,
			p_slug: params.slug,
			p_expected_updated_at: params.expectedUpdatedAt,
			p_ip_address: params.ipAddress ?? null
		});
		if (error) {
			if (isKnowledgeTransportError(error)) handleWriteCallException(error);
			throw mapKnowledgeRpcError(error);
		}
		return parseMutationReceipt(data);
	} catch (err) {
		handleWriteCallException(err);
	}
}

export async function dbRestoreKnowledgeRevision(
	serviceClient: KnowledgeDbClient,
	params: {
		actorId: string;
		source: 'ui' | 'api';
		operationId: string;
		requestId: string;
		pageId: string;
		revisionId: string;
		expectedUpdatedAt: string;
		titleKey: string;
		snapshotTitle: string;
		snapshotSlug: string;
		snapshotBodyMarkdown: string;
		snapshotTags: string[];
		sections: readonly PreparedKnowledgeSection[];
		ipAddress?: string | null;
	}
): Promise<KnowledgeMutationReceipt> {
	try {
		const { data, error } = await serviceClient.rpc('restore_knowledge_revision', {
			p_actor_id: params.actorId,
			p_source: params.source,
			p_operation_id: params.operationId,
			p_request_id: params.requestId,
			p_page_id: params.pageId,
			p_revision_id: params.revisionId,
			p_expected_updated_at: params.expectedUpdatedAt,
			p_title_key: params.titleKey,
			p_snapshot_title: params.snapshotTitle,
			p_snapshot_slug: params.snapshotSlug,
			p_snapshot_body_markdown: params.snapshotBodyMarkdown,
			p_snapshot_tags: params.snapshotTags,
			p_sections: serializePreparedSections(params.sections),
			p_ip_address: params.ipAddress ?? null
		});
		if (error) {
			if (isKnowledgeTransportError(error)) handleWriteCallException(error);
			throw mapKnowledgeRpcError(error);
		}
		return parseMutationReceipt(data);
	} catch (err) {
		handleWriteCallException(err);
	}
}

export async function dbVerifyKnowledgeImportActor(
	serviceClient: KnowledgeDbClient,
	actorId: string
): Promise<boolean> {
	const { data, error } = await serviceClient.rpc('verify_knowledge_import_actor', {
		p_actor_id: actorId
	});
	if (error) throw mapKnowledgeRpcError(error);
	return data === true;
}

export async function dbImportKnowledgePage(
	serviceClient: KnowledgeDbClient,
	params: {
		actorId: string;
		operationId: string;
		requestId: string;
		sourceKey: string;
		sourceSha256: string;
		sourceUpdatedOn: string | null;
		pageId: string;
		title: string;
		titleKey: string;
		slug: string;
		bodyMarkdown: string;
		tags: string[];
		sections: readonly PreparedKnowledgeSection[];
	}
): Promise<KnowledgeImportReceipt> {
	try {
		const { data, error } = await serviceClient.rpc('import_knowledge_page', {
			p_actor_id: params.actorId,
			p_operation_id: params.operationId,
			p_request_id: params.requestId,
			p_source_key: params.sourceKey,
			p_source_sha256: params.sourceSha256,
			p_source_updated_on: params.sourceUpdatedOn,
			p_page_id: params.pageId,
			p_title: params.title,
			p_title_key: params.titleKey,
			p_slug: params.slug,
			p_body_markdown: params.bodyMarkdown,
			p_tags: params.tags,
			p_sections: serializePreparedSections(params.sections)
		});
		if (error) {
			if (isKnowledgeTransportError(error)) handleWriteCallException(error);
			throw mapKnowledgeRpcError(error);
		}
		if (!data || typeof data !== 'object' || Array.isArray(data)) {
			throw new KnowledgeServiceError(
				500,
				'database_error',
				'Unexpected response from Knowledge Base import.'
			);
		}
		const obj = data as Record<string, unknown>;
		return {
			status: obj.status === 'skipped_existing' ? 'skipped_existing' : 'imported',
			page_id: String(obj.page_id),
			revision_id: typeof obj.revision_id === 'string' ? obj.revision_id : null,
			...(typeof obj.revision_no === 'number' ? { revision_no: obj.revision_no } : {}),
			slug: String(obj.slug),
			path: String(obj.path),
			updated_at: String(obj.updated_at)
		};
	} catch (err) {
		handleWriteCallException(err);
	}
}
