import type { RequestEvent } from '@sveltejs/kit';
import type { ZodError } from 'zod';
import { logAppEvent } from '$lib/server/appEvents';
import { logAudit } from '$lib/server/audit';
import { buildEventContext } from '$lib/server/auditContext';
import { authorize, requirePermission } from '$lib/server/authz';
import {
	historyInputSchema,
	knowledgeDraftSchema,
	knowledgeSlugSchema,
	knowledgeUuidSchema,
	knowledgeVersionInputSchema,
	listKnowledgeInputSchema,
	normalizeKnowledgeTag,
	normalizeKnowledgeTitleKey,
	resolveTitlesInputSchema,
	searchKnowledgeInputSchema,
	suggestKnowledgeInputSchema,
	tagListInputSchema,
	versionedKnowledgeDraftSchema
} from '$lib/knowledge/contracts.mjs';
import {
	prepareKnowledgePageContent,
	type PreparedKnowledgeSection
} from '$lib/knowledge/content.mjs';
import { knowledgeExcerpt } from '$lib/knowledge/excerpt';
import { prepareKnowledgeSearchQuery } from '$lib/knowledge/search.mjs';
import {
	KnowledgeServiceError,
	dbCreateKnowledgePage,
	dbDeleteKnowledgePage,
	dbGetKnowledgeActorUsernames,
	dbGetKnowledgePageBySlug,
	dbGetKnowledgeRecoveryPage,
	dbGetKnowledgeRevision,
	dbGetKnowledgeRevisionMetadata,
	dbImportKnowledgePage,
	dbListKnowledgeExcerptSources,
	dbListKnowledgePages,
	dbListKnowledgeRevisions,
	dbListKnowledgeTags,
	dbListRecentKnowledgePages,
	dbReplaceKnowledgePage,
	dbResolveKnowledgeTitles,
	dbRestoreKnowledgeRevision,
	dbSearchKnowledgeSections,
	dbSuggestKnowledgeTags,
	dbSuggestKnowledgeTitles,
	dbVerifyKnowledgeImportActor,
	getKnowledgeServiceClient,
	type KnowledgeDbClient,
	type KnowledgeFieldError,
	type KnowledgeImportReceipt,
	type KnowledgeLinkMap,
	type KnowledgeMutationReceipt,
	type KnowledgePageDetail,
	type KnowledgePageList,
	type KnowledgePageLookup,
	type KnowledgePageSummary,
	type KnowledgeRecoveryPage,
	type KnowledgeRevisionDetail,
	type KnowledgeRevisionMetadata,
	type KnowledgeRevisionSummary,
	type KnowledgeSearchSectionResult,
	type KnowledgeTagEntry,
	type KnowledgeTagSuggestion,
	type KnowledgeTitleSuggestion
} from '$lib/server/db/knowledge';

export type KnowledgeInteractiveSource = 'ui' | 'api' | 'ai';

export interface KnowledgeReader {
	event: RequestEvent;
	source: KnowledgeInteractiveSource;
	endpoint?: string;
}

export interface KnowledgeRequest extends KnowledgeReader {
	/** Server-generated operation UUID reused only for transport retries of the same call. */
	operationId?: string;
	/** Optional service-role client override for isolated server tests. */
	serviceClient?: KnowledgeDbClient;
	/** Optional abort signal checked immediately before RPC dispatch. */
	abortSignal?: AbortSignal;
}

export interface KnowledgeImportOperator {
	actorId: string;
	serviceClient: KnowledgeDbClient;
	requestId?: string;
}

export interface ListKnowledgeInput {
	tag?: string | null;
	limit?: number;
	cursor?: string | null;
}

export interface SearchKnowledgeInput {
	q: string;
	tag?: string | null;
	limit?: number;
}

export interface TagListInput {
	limit?: number;
}

export interface SuggestInput {
	kind: 'title' | 'tag';
	prefix: string;
	limit?: number;
}

export interface HistoryInput {
	limit?: number;
	cursor?: string | null;
}

export interface KnowledgeDraft {
	title: string;
	body_markdown: string;
	tags?: string[];
}

export interface VersionedKnowledgeDraft extends KnowledgeDraft {
	expected_updated_at: string;
}

export interface VersionInput {
	expected_updated_at: string;
}

export interface ImportKnowledgeInput {
	operationId?: string;
	sourceKey: string;
	sourceSha256: string;
	sourceUpdatedOn: string | null;
	pageId: string;
	title: string;
	slug: string;
	body_markdown: string;
	tags: string[];
	sectionIds?: readonly string[];
}

/** UI-only list enrichment, kept apart from the validated list input. */
export interface ListKnowledgePresentation {
	/** Add a bounded plain-text excerpt per listed page. */
	excerpts?: boolean;
	/** Add the shared Recent pages on the unfiltered first page. */
	recent?: boolean;
}

export type PageList = KnowledgePageList & {
	recent?: KnowledgePageSummary[];
	excerpts?: Map<string, string>;
};
export interface KnowledgeAttribution {
	author: string | null;
	editor: string | null;
	editorDiffers: boolean;
}
export type PageLookup = KnowledgePageLookup;
export type TagList = { tags: KnowledgeTagEntry[] };
export type Suggestions =
	| { kind: 'title'; suggestions: KnowledgeTitleSuggestion[] }
	| { kind: 'tag'; suggestions: KnowledgeTagSuggestion[] };
export type KnowledgeHistory = {
	page: KnowledgePageDetail;
	isHistoricalSlug: boolean;
	revisions: KnowledgeRevisionSummary[];
	next_cursor: string | null;
};
export type KnowledgeRevision = KnowledgeRevisionDetail;
export type SectionResults = {
	sections: KnowledgeSearchSectionResult[];
	count: number;
	retrieved_at: string;
};
export type KnowledgeMutationResult = KnowledgeMutationReceipt;
export type ImportResult = KnowledgeImportReceipt;

export type ValidatedKnowledgeMutation =
	| {
			operation: 'create';
			source: KnowledgeInteractiveSource;
			operationId?: string;
			serviceClient?: KnowledgeDbClient;
			abortSignal?: AbortSignal;
			pageId?: string;
			title: string;
			titleKey: string;
			slugBase: string;
			bodyMarkdown: string;
			tags: string[];
			sections: PreparedKnowledgeSection[];
	  }
	| {
			operation: 'replace';
			source: KnowledgeInteractiveSource;
			operationId?: string;
			serviceClient?: KnowledgeDbClient;
			abortSignal?: AbortSignal;
			slug: string;
			expectedUpdatedAt: string;
			title: string;
			titleKey: string;
			slugBase: string;
			bodyMarkdown: string;
			tags: string[];
			sections: PreparedKnowledgeSection[];
	  }
	| {
			operation: 'delete';
			source: 'ui' | 'api';
			operationId?: string;
			serviceClient?: KnowledgeDbClient;
			abortSignal?: AbortSignal;
			slug: string;
			expectedUpdatedAt: string;
	  }
	| {
			operation: 'restore';
			source: 'ui' | 'api';
			operationId?: string;
			serviceClient?: KnowledgeDbClient;
			abortSignal?: AbortSignal;
			pageId: string;
			revisionId: string;
			expectedUpdatedAt: string;
			titleKey: string;
			snapshotTitle: string;
			snapshotSlug: string;
			snapshotBodyMarkdown: string;
			snapshotTags: string[];
			sections: PreparedKnowledgeSection[];
	  };

// ---------------------------------------------------------------------------
// Internal validation & authorization helpers
// ---------------------------------------------------------------------------

function zodToServiceError(
	err: ZodError,
	fallbackMessage = 'Invalid input.'
): KnowledgeServiceError {
	const fields: KnowledgeFieldError[] = err.issues.map((issue) => ({
		field: issue.path.length > 0 ? issue.path.join('.') : 'body',
		code: 'invalid',
		message: issue.message
	}));
	const message = err.issues[0]?.message ?? fallbackMessage;
	return new KnowledgeServiceError(400, 'validation_error', message, { fields });
}

function parseOrThrow<T>(
	schema: {
		safeParse: (input: unknown) => { success: true; data: T } | { success: false; error: ZodError };
	},
	input: unknown,
	fallbackMessage?: string
): T {
	const result = schema.safeParse(input);
	if (!result.success) {
		throw zodToServiceError(result.error, fallbackMessage);
	}
	return result.data;
}

async function requireAuthenticatedUser(event: RequestEvent): Promise<string> {
	const user = await event.locals.getUser();
	if (!user) {
		throw new KnowledgeServiceError(401, 'unauthenticated', 'Authentication required.');
	}
	return user.id;
}

/**
 * Resolves explicit canonical permissions for a user without break-glass override.
 * Reads `user_role_assignments -> role_permissions -> permission_catalog` via caller client.
 */
async function getExplicitPermissionGrants(
	supabase: KnowledgeDbClient,
	userId: string,
	keys: readonly string[]
): Promise<{ granted: Set<string>; roleIds: number[] }> {
	const { data: assignments } = await supabase
		.from('user_role_assignments')
		.select('role_id')
		.eq('user_id', userId)
		.is('revoked_at', null);

	const roleIds = (assignments ?? []).map((row) => row.role_id);
	if (roleIds.length === 0) {
		return { granted: new Set(), roleIds };
	}

	const [{ data: rps }, { data: activeCatalog }] = await Promise.all([
		supabase
			.from('role_permissions')
			.select('permission_key')
			.in('role_id', roleIds)
			.in('permission_key', [...keys]),
		supabase
			.from('permission_catalog')
			.select('key')
			.in('key', [...keys])
			.eq('is_active', true)
			.is('deprecated_at', null)
	]);

	const activeKeys = new Set((activeCatalog ?? []).map((row) => row.key));
	const granted = new Set<string>();
	for (const row of rps ?? []) {
		if (activeKeys.has(row.permission_key)) {
			granted.add(row.permission_key);
		}
	}

	return { granted, roleIds };
}

async function requireExplicitPermissions(
	event: RequestEvent,
	userId: string,
	requiredKeys: readonly string[],
	resourceId?: string | null
): Promise<void> {
	const { granted, roleIds } = await getExplicitPermissionGrants(
		event.locals.supabase,
		userId,
		requiredKeys
	);

	for (const key of requiredKeys) {
		if (!granted.has(key)) {
			logAppEvent(buildEventContext(event.locals, userId), {
				eventName: 'authorization.denied',
				featureArea: 'authz',
				outcome: 'denied',
				actorRoleIds: roleIds,
				permissionKey: key,
				permissionSource: 'none',
				resourceType: 'knowledge_page',
				resourceId: resourceId ?? null,
				metadata: { reason: `no explicit grant for ${key}` }
			});
			throw new KnowledgeServiceError(
				403,
				'forbidden',
				'You do not have permission to perform this Knowledge Base action.'
			);
		}
	}
}

async function requireReadAccess(
	reader: KnowledgeReader,
	resourceId?: string | null
): Promise<string> {
	const userId = await requireAuthenticatedUser(reader.event);

	if (reader.source === 'ai') {
		await requireExplicitPermissions(
			reader.event,
			userId,
			['ai.chat', 'knowledge.read'],
			resourceId
		);
		return userId;
	}

	await requirePermission(reader.event, 'knowledge.read', {
		resourceType: 'knowledge_page',
		resourceId: resourceId ?? undefined
	});
	return userId;
}

async function requireWriteAccess(
	event: RequestEvent,
	source: KnowledgeInteractiveSource,
	resourceId?: string | null
): Promise<string> {
	const userId = await requireAuthenticatedUser(event);

	if (source === 'ai') {
		await requireExplicitPermissions(
			event,
			userId,
			['ai.chat', 'knowledge.read', 'knowledge.write'],
			resourceId
		);
		return userId;
	}

	await requirePermission(event, 'knowledge.read', {
		resourceType: 'knowledge_page',
		resourceId: resourceId ?? undefined
	});
	await requirePermission(event, 'knowledge.write', {
		resourceType: 'knowledge_page',
		resourceId: resourceId ?? undefined
	});
	return userId;
}

export async function requireKnowledgeRecoveryAccess(
	event: RequestEvent,
	resourceId?: string | null
): Promise<string> {
	const userId = await requireAuthenticatedUser(event);
	await requireExplicitPermissions(event, userId, ['knowledge.manage'], resourceId);
	await requirePermission(event, 'knowledge.read', {
		resourceType: 'knowledge_page',
		resourceId: resourceId ?? undefined
	});
	await requirePermission(event, 'admin.read', {
		resourceType: 'knowledge_page',
		resourceId: resourceId ?? undefined
	});
	return userId;
}

const requireRecoveryAccess = requireKnowledgeRecoveryAccess;

function buildReadAuditDetails(
	reader: KnowledgeReader,
	extra?: Record<string, string | number>
): Record<string, string | number> {
	const details: Record<string, string | number> = {
		source: reader.source
	};
	if (reader.endpoint) {
		details.endpoint = reader.endpoint;
	}
	if (extra) {
		Object.assign(details, extra);
	}
	return details;
}

function assertPreparedContentSafe(prepared: ReturnType<typeof prepareKnowledgePageContent>): void {
	if (!prepared.lint.ok) {
		throw new KnowledgeServiceError(
			400,
			'phi_lint_failed',
			'Knowledge Base pages are for operational workflows only and cannot contain patient identifiers or record links.',
			{
				fields: prepared.lint.issues.map((issue) => ({
					field: issue.field,
					code: issue.rule
				}))
			}
		);
	}

	if (prepared.errors.length > 0) {
		throw new KnowledgeServiceError(400, 'validation_error', prepared.errors[0].message, {
			fields: prepared.errors.map((err) => ({
				field: err.field,
				code: 'invalid',
				message: err.message
			}))
		});
	}
}

// ---------------------------------------------------------------------------
// Read operations (caller client + RLS)
// ---------------------------------------------------------------------------

const KNOWLEDGE_RECENT_LIMIT = 5;

/**
 * Builds plain-text excerpts for an already paginated list. Excerpts are optional
 * decoration, so a failed read leaves rows without one instead of failing the list.
 */
async function readExcerpts(
	client: KnowledgeDbClient,
	pageIds: string[]
): Promise<Map<string, string>> {
	const excerpts = new Map<string, string>();
	try {
		for (const [pageId, sources] of await dbListKnowledgeExcerptSources(client, pageIds)) {
			for (const source of sources) {
				const excerpt = knowledgeExcerpt(source);
				if (excerpt) {
					excerpts.set(pageId, excerpt);
					break;
				}
			}
		}
	} catch (err) {
		console.error(
			'[knowledge] excerpt read failed:',
			err instanceof KnowledgeServiceError ? err.code : 'unknown'
		);
	}
	return excerpts;
}

export async function listKnowledgePages(
	reader: KnowledgeReader,
	input: ListKnowledgeInput = {},
	presentation: ListKnowledgePresentation = {}
): Promise<PageList> {
	const userId = await requireReadAccess(reader);
	const parsed = parseOrThrow(listKnowledgeInputSchema, input, 'Invalid list parameters.');

	const client = reader.event.locals.supabase;
	const includeRecent = presentation.recent === true && !parsed.tag && !parsed.cursor;
	const [list, recent] = await Promise.all([
		dbListKnowledgePages(client, {
			tag: parsed.tag,
			limit: parsed.limit,
			cursor: parsed.cursor,
			deleted: false
		}),
		includeRecent ? dbListRecentKnowledgePages(client, KNOWLEDGE_RECENT_LIMIT) : undefined
	]);

	const result: PageList = { ...list };
	if (recent) result.recent = recent;
	if (presentation.excerpts === true) {
		result.excerpts = await readExcerpts(
			client,
			[...list.pages, ...(recent ?? [])].map((page) => page.id)
		);
	}

	logAudit(
		buildEventContext(reader.event.locals, userId),
		'list',
		'knowledge_page',
		null,
		buildReadAuditDetails(reader, { resultCount: result.pages.length })
	);

	return result;
}

export async function searchKnowledge(
	reader: KnowledgeReader,
	input: SearchKnowledgeInput
): Promise<SectionResults> {
	const userId = await requireReadAccess(reader);
	const parsed = parseOrThrow(searchKnowledgeInputSchema, input, 'Invalid search query.');

	const prepared = prepareKnowledgeSearchQuery(parsed.q);
	const sections =
		prepared.terms.length === 0
			? []
			: await dbSearchKnowledgeSections(reader.event.locals.supabase, {
					normalizedQuery: prepared.normalizedQuery,
					terms: prepared.terms,
					codePhrases: prepared.codePhrases,
					tag: parsed.tag,
					limit: parsed.limit
				});

	logAudit(
		buildEventContext(reader.event.locals, userId),
		'search',
		'knowledge_page',
		null,
		buildReadAuditDetails(reader, { resultCount: sections.length })
	);

	return {
		sections,
		count: sections.length,
		retrieved_at: new Date().toISOString()
	};
}

export async function getKnowledgePage(reader: KnowledgeReader, slug: string): Promise<PageLookup> {
	const userId = await requireReadAccess(reader);
	const normalizedSlug = parseOrThrow(knowledgeSlugSchema, slug, 'Invalid page slug.');

	const lookup = await dbGetKnowledgePageBySlug(
		reader.event.locals.supabase,
		normalizedSlug,
		false
	);
	if (!lookup) {
		throw new KnowledgeServiceError(404, 'not_found', 'Knowledge page not found.');
	}

	logAudit(
		buildEventContext(reader.event.locals, userId),
		'view',
		'knowledge_page',
		lookup.page.id,
		buildReadAuditDetails(reader)
	);

	return lookup;
}

/**
 * Reads display labels for an already loaded page. The database rechecks page
 * visibility; labels are optional, so an unavailable read yields nulls.
 */
export async function getKnowledgeAttribution(
	reader: KnowledgeReader,
	page: Pick<KnowledgePageDetail, 'id' | 'created_by' | 'updated_by'>
): Promise<KnowledgeAttribution> {
	const editorDiffers = page.created_by !== page.updated_by;
	try {
		const labels = await dbGetKnowledgeActorUsernames(reader.event.locals.supabase, page.id);
		return { author: labels.author, editor: labels.editor, editorDiffers };
	} catch {
		return { author: null, editor: null, editorDiffers };
	}
}

export async function listKnowledgeTags(
	reader: KnowledgeReader,
	input: TagListInput = {}
): Promise<TagList> {
	const userId = await requireReadAccess(reader);
	const parsed = parseOrThrow(tagListInputSchema, input, 'Invalid tag list parameters.');
	const tags = await dbListKnowledgeTags(reader.event.locals.supabase, parsed.limit);

	logAudit(
		buildEventContext(reader.event.locals, userId),
		'list',
		'knowledge_page',
		null,
		buildReadAuditDetails(reader, { resultCount: tags.length })
	);

	return { tags };
}

/**
 * Background title/tag autocomplete. Intentionally excluded from audit logging.
 */
export async function suggestKnowledge(
	reader: KnowledgeReader,
	input: SuggestInput
): Promise<Suggestions> {
	await requireReadAccess(reader);
	const parsed = parseOrThrow(suggestKnowledgeInputSchema, input, 'Invalid suggestion input.');

	if (parsed.kind === 'title') {
		const prefixKey =
			parsed.prefix.trim().length === 0 ? '' : normalizeKnowledgeTitleKey(parsed.prefix);
		const suggestions = await dbSuggestKnowledgeTitles(
			reader.event.locals.supabase,
			prefixKey,
			parsed.limit
		);
		return { kind: 'title', suggestions };
	}

	const normalizedPrefix =
		parsed.prefix.trim().length === 0 ? '' : (normalizeKnowledgeTag(parsed.prefix) ?? '');
	if (parsed.prefix.trim().length > 0 && normalizedPrefix === '') {
		return { kind: 'tag', suggestions: [] };
	}

	const suggestions = await dbSuggestKnowledgeTags(
		reader.event.locals.supabase,
		normalizedPrefix,
		parsed.limit
	);
	return { kind: 'tag', suggestions };
}

/**
 * Batch note-link title resolution. Intentionally excluded from audit logging.
 */
export async function resolveKnowledgeTitles(
	reader: KnowledgeReader,
	keys: readonly string[]
): Promise<KnowledgeLinkMap> {
	await requireReadAccess(reader);
	const parsed = parseOrThrow(resolveTitlesInputSchema, keys, 'Invalid title lookup batch.');

	const normalizedKeys = [
		...new Set(parsed.map((raw) => normalizeKnowledgeTitleKey(raw)).filter((key) => key.length > 0))
	];
	if (normalizedKeys.length === 0) return Object.create(null) as KnowledgeLinkMap;

	return dbResolveKnowledgeTitles(reader.event.locals.supabase, normalizedKeys);
}

export async function canWriteKnowledge(reader: KnowledgeReader): Promise<boolean> {
	const [readAuth, writeAuth] = await Promise.all([
		authorize(reader.event, 'knowledge.read'),
		authorize(reader.event, 'knowledge.write')
	]);
	return readAuth.allowed && writeAuth.allowed;
}

// ---------------------------------------------------------------------------
// Recovery read operations (explicit knowledge.manage + knowledge.read + admin.read)
// ---------------------------------------------------------------------------

export async function canManageKnowledge(reader: KnowledgeReader): Promise<boolean> {
	const user = await reader.event.locals.getUser();
	if (!user) return false;

	const { granted } = await getExplicitPermissionGrants(reader.event.locals.supabase, user.id, [
		'knowledge.manage'
	]);
	if (!granted.has('knowledge.manage')) return false;

	const [readAuth, adminAuth] = await Promise.all([
		authorize(reader.event, 'knowledge.read'),
		authorize(reader.event, 'admin.read')
	]);

	return readAuth.allowed && adminAuth.allowed;
}

export async function listDeletedKnowledgePages(
	reader: KnowledgeReader,
	input: ListKnowledgeInput = {}
): Promise<PageList> {
	const userId = await requireRecoveryAccess(reader.event);
	const parsed = parseOrThrow(listKnowledgeInputSchema, input, 'Invalid list parameters.');

	const result = await dbListKnowledgePages(reader.event.locals.supabase, {
		tag: parsed.tag,
		limit: parsed.limit,
		cursor: parsed.cursor,
		deleted: true
	});

	logAudit(
		buildEventContext(reader.event.locals, userId),
		'view',
		'knowledge_history',
		null,
		buildReadAuditDetails(reader, { resultCount: result.pages.length })
	);

	return result;
}

export async function listKnowledgeHistory(
	reader: KnowledgeReader,
	slug: string,
	input: HistoryInput = {}
): Promise<KnowledgeHistory> {
	const userId = await requireRecoveryAccess(reader.event);
	const normalizedSlug = parseOrThrow(knowledgeSlugSchema, slug, 'Invalid page slug.');
	const parsed = parseOrThrow(historyInputSchema, input, 'Invalid history parameters.');

	const lookup = await dbGetKnowledgePageBySlug(reader.event.locals.supabase, normalizedSlug, true);
	if (!lookup) {
		throw new KnowledgeServiceError(404, 'not_found', 'Knowledge page not found.');
	}

	const { revisions, next_cursor } = await dbListKnowledgeRevisions(
		reader.event.locals.supabase,
		lookup.page.id,
		{
			limit: parsed.limit,
			cursor: parsed.cursor
		}
	);

	logAudit(
		buildEventContext(reader.event.locals, userId),
		'view',
		'knowledge_history',
		lookup.page.id,
		buildReadAuditDetails(reader, { resultCount: revisions.length })
	);

	return {
		page: lookup.page,
		isHistoricalSlug: lookup.isHistoricalSlug,
		revisions,
		next_cursor
	};
}

export async function getKnowledgeRevision(
	reader: KnowledgeReader,
	pageId: string,
	revisionId: string
): Promise<KnowledgeRevision> {
	const validPageId = parseOrThrow(knowledgeUuidSchema, pageId, 'Invalid page ID.');
	const validRevisionId = parseOrThrow(knowledgeUuidSchema, revisionId, 'Invalid revision ID.');
	const userId = await requireRecoveryAccess(reader.event, validPageId);

	const revision = await dbGetKnowledgeRevision(
		reader.event.locals.supabase,
		validPageId,
		validRevisionId
	);
	if (!revision) {
		throw new KnowledgeServiceError(404, 'not_found', 'Knowledge revision not found.');
	}

	logAudit(
		buildEventContext(reader.event.locals, userId),
		'view',
		'knowledge_history',
		validPageId,
		buildReadAuditDetails(reader, { revisionId: validRevisionId })
	);

	return revision;
}

/** Reads display labels for one history page of revisions in a single batch. */
export async function getKnowledgeRevisionActors(
	reader: KnowledgeReader,
	pageId: string,
	revisionIds: readonly string[]
): Promise<Map<string, string | null>> {
	await requireRecoveryAccess(reader.event, pageId);
	try {
		const labels = await dbGetKnowledgeActorUsernames(
			reader.event.locals.supabase,
			pageId,
			revisionIds
		);
		return labels.revisions;
	} catch {
		return new Map();
	}
}

/**
 * Pre-check reads for recovery actions. They return only the state needed to
 * validate a submission, never page content, and are intentionally excluded from
 * view audits; the mutation itself is audited.
 */
export async function getKnowledgeRecoveryPage(
	reader: KnowledgeReader,
	slug: string
): Promise<KnowledgeRecoveryPage> {
	await requireRecoveryAccess(reader.event);
	const normalizedSlug = parseOrThrow(knowledgeSlugSchema, slug, 'Invalid page slug.');
	const page = await dbGetKnowledgeRecoveryPage(reader.event.locals.supabase, normalizedSlug);
	if (!page) {
		throw new KnowledgeServiceError(404, 'not_found', 'Knowledge page not found.');
	}
	return page;
}

export async function getKnowledgeRevisionMetadata(
	reader: KnowledgeReader,
	pageId: string,
	revisionId: string
): Promise<KnowledgeRevisionMetadata> {
	const validPageId = parseOrThrow(knowledgeUuidSchema, pageId, 'Invalid page ID.');
	const validRevisionId = parseOrThrow(knowledgeUuidSchema, revisionId, 'Invalid revision ID.');
	await requireRecoveryAccess(reader.event, validPageId);
	const revision = await dbGetKnowledgeRevisionMetadata(
		reader.event.locals.supabase,
		validPageId,
		validRevisionId
	);
	if (!revision) {
		throw new KnowledgeServiceError(404, 'not_found', 'Knowledge revision not found.');
	}
	return revision;
}

// ---------------------------------------------------------------------------
// Sole UI, JSON, and AI service-role mutation gateway
// ---------------------------------------------------------------------------

/**
 * Sole service-role gateway for interactive (UI, JSON API, AI) Knowledge Base
 * mutations. Derives actor, request correlation, and IP exclusively from the
 * verified SvelteKit RequestEvent; request and tool bodies can never supply them.
 */
export async function runKnowledgeMutation(
	event: RequestEvent,
	operation: ValidatedKnowledgeMutation['operation'],
	validatedInput: ValidatedKnowledgeMutation
): Promise<KnowledgeMutationResult> {
	if (validatedInput.operation !== operation) {
		throw new KnowledgeServiceError(400, 'validation_error', 'Mismatched mutation operation.');
	}

	const user = await event.locals.getUser();
	if (!user) {
		throw new KnowledgeServiceError(401, 'unauthenticated', 'Authentication required.');
	}

	const eventContext = buildEventContext(event.locals, user.id);
	const requestId = eventContext.requestId ?? globalThis.crypto.randomUUID();
	const operationId = validatedInput.operationId ?? globalThis.crypto.randomUUID();
	const serviceClient = validatedInput.serviceClient ?? getKnowledgeServiceClient();

	// Final pre-dispatch cancellation check immediately before the RPC call.
	if (validatedInput.abortSignal?.aborted || event.request?.signal?.aborted) {
		throw new KnowledgeServiceError(409, 'cancelled', 'Write cancelled before dispatch.');
	}

	switch (validatedInput.operation) {
		case 'create':
			return dbCreateKnowledgePage(serviceClient, {
				actorId: user.id,
				source: validatedInput.source,
				operationId,
				requestId,
				pageId: validatedInput.pageId,
				title: validatedInput.title,
				titleKey: validatedInput.titleKey,
				slugBase: validatedInput.slugBase,
				bodyMarkdown: validatedInput.bodyMarkdown,
				tags: validatedInput.tags,
				sections: validatedInput.sections,
				ipAddress: eventContext.ipAddress
			});

		case 'replace':
			return dbReplaceKnowledgePage(serviceClient, {
				actorId: user.id,
				source: validatedInput.source,
				operationId,
				requestId,
				slug: validatedInput.slug,
				expectedUpdatedAt: validatedInput.expectedUpdatedAt,
				title: validatedInput.title,
				titleKey: validatedInput.titleKey,
				slugBase: validatedInput.slugBase,
				bodyMarkdown: validatedInput.bodyMarkdown,
				tags: validatedInput.tags,
				sections: validatedInput.sections,
				ipAddress: eventContext.ipAddress
			});

		case 'delete':
			return dbDeleteKnowledgePage(serviceClient, {
				actorId: user.id,
				source: validatedInput.source,
				operationId,
				requestId,
				slug: validatedInput.slug,
				expectedUpdatedAt: validatedInput.expectedUpdatedAt,
				ipAddress: eventContext.ipAddress
			});

		case 'restore':
			return dbRestoreKnowledgeRevision(serviceClient, {
				actorId: user.id,
				source: validatedInput.source,
				operationId,
				requestId,
				pageId: validatedInput.pageId,
				revisionId: validatedInput.revisionId,
				expectedUpdatedAt: validatedInput.expectedUpdatedAt,
				titleKey: validatedInput.titleKey,
				snapshotTitle: validatedInput.snapshotTitle,
				snapshotSlug: validatedInput.snapshotSlug,
				snapshotBodyMarkdown: validatedInput.snapshotBodyMarkdown,
				snapshotTags: validatedInput.snapshotTags,
				sections: validatedInput.sections,
				ipAddress: eventContext.ipAddress
			});
	}
}

// ---------------------------------------------------------------------------
// High-level mutation operations
// ---------------------------------------------------------------------------

export async function createKnowledgePage(
	request: KnowledgeRequest,
	draft: KnowledgeDraft
): Promise<KnowledgeMutationResult> {
	await requireWriteAccess(request.event, request.source);
	const parsed = parseOrThrow(knowledgeDraftSchema, draft, 'Invalid Knowledge Base draft.');

	const pageId = globalThis.crypto.randomUUID();
	const prepared = prepareKnowledgePageContent({
		title: parsed.title,
		body_markdown: parsed.body_markdown,
		tags: parsed.tags,
		pageId
	});
	assertPreparedContentSafe(prepared);

	return runKnowledgeMutation(request.event, 'create', {
		operation: 'create',
		source: request.source,
		operationId: request.operationId,
		serviceClient: request.serviceClient,
		abortSignal: request.abortSignal,
		pageId,
		title: prepared.title,
		titleKey: prepared.title_key,
		slugBase: prepared.slug_base,
		bodyMarkdown: prepared.body_markdown,
		tags: prepared.tags,
		sections: prepared.sections
	});
}

export async function replaceKnowledgePage(
	request: KnowledgeRequest,
	slug: string,
	draft: VersionedKnowledgeDraft
): Promise<KnowledgeMutationResult> {
	await requireWriteAccess(request.event, request.source);
	const normalizedSlug = parseOrThrow(knowledgeSlugSchema, slug, 'Invalid page slug.');
	const parsed = parseOrThrow(
		versionedKnowledgeDraftSchema,
		draft,
		'Invalid Knowledge Base update draft.'
	);

	// Load existing sections via caller client so unchanged and uniquely matched headings keep stable IDs.
	const existing = await dbGetKnowledgePageBySlug(
		request.event.locals.supabase,
		normalizedSlug,
		false
	);
	if (!existing) {
		throw new KnowledgeServiceError(404, 'not_found', 'Knowledge page not found.');
	}

	const prepared = prepareKnowledgePageContent({
		title: parsed.title,
		body_markdown: parsed.body_markdown,
		tags: parsed.tags,
		pageId: existing.page.id,
		existingSections: existing.page.sections
	});
	assertPreparedContentSafe(prepared);

	return runKnowledgeMutation(request.event, 'replace', {
		operation: 'replace',
		source: request.source,
		operationId: request.operationId,
		serviceClient: request.serviceClient,
		abortSignal: request.abortSignal,
		slug: normalizedSlug,
		expectedUpdatedAt: parsed.expected_updated_at,
		title: prepared.title,
		titleKey: prepared.title_key,
		slugBase: prepared.slug_base,
		bodyMarkdown: prepared.body_markdown,
		tags: prepared.tags,
		sections: prepared.sections
	});
}

export async function deleteKnowledgePage(
	request: KnowledgeRequest,
	slug: string,
	version: VersionInput
): Promise<KnowledgeMutationResult> {
	if (request.source === 'ai') {
		throw new KnowledgeServiceError(403, 'forbidden', 'AI cannot delete Knowledge Base pages.');
	}

	await requireRecoveryAccess(request.event);
	const normalizedSlug = parseOrThrow(knowledgeSlugSchema, slug, 'Invalid page slug.');
	const parsed = parseOrThrow(knowledgeVersionInputSchema, version, 'Invalid concurrency token.');

	return runKnowledgeMutation(request.event, 'delete', {
		operation: 'delete',
		source: request.source,
		operationId: request.operationId,
		serviceClient: request.serviceClient,
		abortSignal: request.abortSignal,
		slug: normalizedSlug,
		expectedUpdatedAt: parsed.expected_updated_at
	});
}

export async function restoreKnowledgeRevision(
	request: KnowledgeRequest,
	pageId: string,
	revisionId: string,
	version: VersionInput
): Promise<KnowledgeMutationResult> {
	if (request.source === 'ai') {
		throw new KnowledgeServiceError(
			403,
			'forbidden',
			'AI cannot restore Knowledge Base revisions.'
		);
	}

	const validPageId = parseOrThrow(knowledgeUuidSchema, pageId, 'Invalid page ID.');
	const validRevisionId = parseOrThrow(knowledgeUuidSchema, revisionId, 'Invalid revision ID.');
	const parsed = parseOrThrow(knowledgeVersionInputSchema, version, 'Invalid concurrency token.');

	await requireRecoveryAccess(request.event, validPageId);

	const targetRevision = await dbGetKnowledgeRevision(
		request.event.locals.supabase,
		validPageId,
		validRevisionId
	);
	if (!targetRevision) {
		throw new KnowledgeServiceError(404, 'not_found', 'Knowledge revision not found.');
	}
	if (targetRevision.is_deleted) {
		throw new KnowledgeServiceError(
			400,
			'validation_error',
			'Delete snapshots cannot be restored.',
			{ fields: [{ field: 'revision_id', code: 'delete_snapshot_not_restorable' }] }
		);
	}

	// Rebuild search text from the selected snapshot using the shared preparation code
	// and restore original section anchors from its saved section_manifest.
	const prepared = prepareKnowledgePageContent({
		title: targetRevision.title,
		body_markdown: targetRevision.body_markdown,
		tags: targetRevision.tags,
		pageId: validPageId,
		restoredSectionManifest: targetRevision.section_manifest
	});
	assertPreparedContentSafe(prepared);

	return runKnowledgeMutation(request.event, 'restore', {
		operation: 'restore',
		source: request.source,
		operationId: request.operationId,
		serviceClient: request.serviceClient,
		abortSignal: request.abortSignal,
		pageId: validPageId,
		revisionId: validRevisionId,
		expectedUpdatedAt: parsed.expected_updated_at,
		titleKey: prepared.title_key,
		snapshotTitle: targetRevision.title,
		snapshotSlug: targetRevision.slug,
		snapshotBodyMarkdown: targetRevision.body_markdown,
		snapshotTags: targetRevision.tags,
		sections: prepared.sections
	});
}

/**
 * Trusted operator import entry point. Uses explicit actor permission verification
 * (no break-glass override) and prepares content via the shared validation/PHI pipeline.
 */
export async function importKnowledgePage(
	operator: KnowledgeImportOperator,
	input: ImportKnowledgeInput
): Promise<ImportResult> {
	const actorId = parseOrThrow(knowledgeUuidSchema, operator.actorId, 'Invalid operator actor ID.');
	const pageId = parseOrThrow(knowledgeUuidSchema, input.pageId, 'Invalid planned page ID.');
	const slug = parseOrThrow(knowledgeSlugSchema, input.slug, 'Invalid planned slug.');
	const draft = parseOrThrow(
		knowledgeDraftSchema,
		{
			title: input.title,
			body_markdown: input.body_markdown,
			tags: input.tags
		},
		'Invalid imported page content.'
	);

	const authorized = await dbVerifyKnowledgeImportActor(operator.serviceClient, actorId);
	if (!authorized) {
		throw new KnowledgeServiceError(
			403,
			'forbidden',
			'Import actor lacks explicit knowledge.manage, knowledge.read, knowledge.write, and admin.read permissions.'
		);
	}

	const restoredSectionManifest =
		Array.isArray(input.sectionIds) && input.sectionIds.length > 0
			? input.sectionIds.map((id, ordinal) => ({ id, ordinal, heading: null }))
			: undefined;

	const prepared = prepareKnowledgePageContent({
		title: draft.title,
		body_markdown: draft.body_markdown,
		tags: draft.tags,
		pageId,
		restoredSectionManifest
	});
	assertPreparedContentSafe(prepared);

	return dbImportKnowledgePage(operator.serviceClient, {
		actorId,
		operationId: input.operationId ?? globalThis.crypto.randomUUID(),
		requestId: operator.requestId ?? globalThis.crypto.randomUUID(),
		sourceKey: input.sourceKey,
		sourceSha256: input.sourceSha256,
		sourceUpdatedOn: input.sourceUpdatedOn,
		pageId,
		title: prepared.title,
		titleKey: prepared.title_key,
		slug,
		bodyMarkdown: prepared.body_markdown,
		tags: prepared.tags,
		sections: prepared.sections
	});
}
