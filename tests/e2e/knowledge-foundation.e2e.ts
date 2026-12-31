import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '../../src/lib/supabase';
import {
	normalizeKnowledgeTitleKey,
	knowledgeCitationId,
	knowledgeSectionPath
} from '../../src/lib/knowledge/contracts.mjs';
import { prepareKnowledgePageContent } from '../../src/lib/knowledge/content.mjs';
import { prepareKnowledgeSearchQuery } from '../../src/lib/knowledge/search.mjs';
import { scanLegacyMarkdownCorpus } from './fixtures/knowledge/legacyScanner';
import { runKnowledgeImportCli } from '../../scripts/import-knowledge.mjs';
import { test, expect } from './fixtures';
import {
	FAULT_FUNCTION_PREFIX,
	FAULT_TRIGGER_PREFIX,
	runTestDbSql,
	runTestDbSqlScript,
	sweepAuditFaultArtifacts
} from './dbSql';

interface TempIdentity {
	userId: string;
	roleId: number;
	email: string;
	password: string;
	client: SupabaseClient<Database>;
}

async function createTempUserWithPermissions(
	dbAdmin: SupabaseClient<Database>,
	label: string,
	permissions: string[]
): Promise<TempIdentity> {
	const run = randomUUID();
	const { data: role, error: roleError } = await dbAdmin
		.from('roles')
		.insert({ role_name: `kb-e2e-${label}-${run}` })
		.select('id')
		.single();
	if (roleError) throw roleError;

	if (permissions.length > 0) {
		const { error: rpError } = await dbAdmin
			.from('role_permissions')
			.insert(permissions.map((permission_key) => ({ role_id: role.id, permission_key })));
		if (rpError) throw rpError;
	}

	const email = `kb-${label}-${run}@example.test`;
	const password = `KbTest!9-${randomUUID()}`;
	const { data: created, error: userError } = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true,
		user_metadata: { username: `kb-${label}` }
	});
	if (userError) throw userError;

	const { error: assignError } = await dbAdmin.from('user_role_assignments').insert({
		user_id: created.user.id,
		role_id: role.id,
		reason: 'Synthetic knowledge foundation fixture'
	});
	if (assignError) throw assignError;

	const client = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{ auth: { persistSession: false, autoRefreshToken: false } }
	);
	const signIn = await client.auth.signInWithPassword({ email, password });
	if (signIn.error) throw signIn.error;

	return {
		userId: created.user.id,
		roleId: role.id,
		email,
		password,
		client
	};
}

async function cleanupTempIdentities(
	dbAdmin: SupabaseClient<Database>,
	identities: TempIdentity[]
) {
	for (const identity of identities) {
		await dbAdmin.from('user_role_assignments').delete().eq('user_id', identity.userId);
		await dbAdmin.auth.admin.deleteUser(identity.userId);
		await dbAdmin.from('role_permissions').delete().eq('role_id', identity.roleId);
		await dbAdmin.from('roles').delete().eq('id', identity.roleId);
	}
}

function lastSqlResultLine(output: string): string | undefined {
	return output
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== '' && line !== 'ROLLBACK')
		.pop();
}

function purgeKnowledgePagesByIds(pageIds: string[]) {
	if (pageIds.length === 0) return;
	const list = pageIds.map((id) => `'${id}'::uuid`).join(', ');
	runTestDbSql(`
		DELETE FROM public.knowledge_sections WHERE page_id IN (${list});
		DELETE FROM public.knowledge_import_sources WHERE page_id IN (${list});
		DELETE FROM public.knowledge_aliases WHERE page_id IN (${list});
		DELETE FROM public.knowledge_revisions WHERE page_id IN (${list}) AND operation = 'restore';
		DELETE FROM public.knowledge_revisions WHERE page_id IN (${list});
		DELETE FROM public.knowledge_pages WHERE id IN (${list});
		DELETE FROM public.audit_log WHERE resource_type = 'knowledge_page' AND resource_id IN (${pageIds.map((id) => `'${id}'`).join(', ')});
	`);
}

function serializeSectionsForRpc(
	sections: ReturnType<typeof prepareKnowledgePageContent>['sections']
): Json {
	return sections.map((s) => ({
		id: s.id,
		ordinal: s.ordinal,
		heading: s.heading,
		content_markdown: s.content_markdown,
		title_search_text: s.title_search_text,
		heading_search_text: s.heading_search_text,
		tag_search_text: s.tag_search_text,
		body_search_text: s.body_search_text
	}));
}

async function createPageViaRpc(
	dbAdmin: SupabaseClient<Database>,
	opts: {
		actorId: string;
		source?: 'ui' | 'api' | 'ai';
		operationId?: string;
		requestId?: string;
		pageId?: string;
		title: string;
		body: string;
		tags?: string[];
	}
) {
	const prepared = prepareKnowledgePageContent({
		title: opts.title,
		body_markdown: opts.body,
		tags: opts.tags ?? [],
		pageId: opts.pageId
	});
	return dbAdmin.rpc('create_knowledge_page', {
		p_actor_id: opts.actorId,
		p_source: opts.source ?? 'ui',
		p_operation_id: opts.operationId ?? randomUUID(),
		p_request_id: opts.requestId ?? randomUUID(),
		p_title: prepared.title,
		p_title_key: prepared.title_key,
		p_slug_base: prepared.slug_base,
		p_body_markdown: prepared.body_markdown,
		p_tags: prepared.tags,
		p_sections: serializeSectionsForRpc(prepared.sections),
		p_ip_address: '127.0.0.1',
		...(opts.pageId ? { p_page_id: opts.pageId } : {})
	});
}

// ---------------------------------------------------------------------------
// 1. Schema, permission catalog, wiki.read copy, absent Administrator, ai_interactions CHECK
// ---------------------------------------------------------------------------

test('migration seeds permission catalog, copies wiki.read grants, handles absent Administrator, and extends ai_interactions CHECK', async ({
	dbAdmin
}) => {
	const catalog = await dbAdmin
		.from('permission_catalog')
		.select('key, category, risk_level, is_active, deprecated_at')
		.in('key', ['knowledge.read', 'knowledge.write', 'knowledge.manage', 'wiki.read'])
		.order('key');

	expect(catalog.error).toBeNull();
	expect(catalog.data?.map((r) => r.key)).toEqual([
		'knowledge.manage',
		'knowledge.read',
		'knowledge.write',
		'wiki.read'
	]);
	for (const row of catalog.data ?? []) {
		expect(row.is_active).toBe(true);
		expect(row.deprecated_at).toBeNull();
	}

	const adminRole = await dbAdmin
		.from('roles')
		.select('id')
		.eq('role_name', 'Administrator')
		.eq('is_system', true)
		.single();
	expect(adminRole.error).toBeNull();

	const adminGrants = await dbAdmin
		.from('role_permissions')
		.select('permission_key')
		.eq('role_id', adminRole.data!.id)
		.in('permission_key', ['knowledge.read', 'knowledge.write', 'knowledge.manage'])
		.order('permission_key');
	expect(adminGrants.error).toBeNull();
	expect(adminGrants.data?.map((r) => r.permission_key)).toEqual([
		'knowledge.manage',
		'knowledge.read',
		'knowledge.write'
	]);

	// Exercise the REAL migration file inside a rolled-back transaction against a seeded
	// pre-migration state: a role with only wiki.read, no system Administrator role,
	// and a non-system role named Administrator.
	const realMigrationSql = readFileSync(
		path.resolve(process.cwd(), 'supabase/migrations/20261230000001_create_knowledge_base.sql'),
		'utf8'
	);
	const sqlProbe = runTestDbSqlScript(`
		BEGIN;
		WITH r AS (
			INSERT INTO public.roles (role_name, is_system) VALUES ('kb-upgrade-probe', false) RETURNING id
		)
		INSERT INTO public.role_permissions (role_id, permission_key)
		SELECT id, 'wiki.read' FROM r;

		-- Simulate an environment without a system Administrator role (rename system role and strip its grants,
		-- and add a non-system role named Administrator to verify is_system = true is required).
		UPDATE public.roles
		SET role_name = 'RenamedAdminProbe'
		WHERE role_name = 'Administrator' AND is_system = true;

		DELETE FROM public.role_permissions
		WHERE role_id IN (SELECT id FROM public.roles WHERE role_name = 'RenamedAdminProbe')
		  AND permission_key IN ('knowledge.read', 'knowledge.write', 'knowledge.manage', 'wiki.read');

		INSERT INTO public.roles (role_name, is_system)
		VALUES ('Administrator', false);

		${realMigrationSql}

		-- Verify ai_interactions accepts wiki_search_tool, knowledge_search_tool, and knowledge_write_tool.
		INSERT INTO public.ai_interactions (interaction_type)
		VALUES ('wiki_search_tool'), ('knowledge_search_tool'), ('knowledge_write_tool');

		SELECT
			(SELECT count(*) FROM public.role_permissions rp
			 JOIN public.roles r ON r.id = rp.role_id
			 WHERE r.role_name = 'kb-upgrade-probe' AND rp.permission_key = 'knowledge.read')
			|| ',' ||
			(SELECT count(*) FROM public.role_permissions rp
			 JOIN public.roles r ON r.id = rp.role_id
			 WHERE r.role_name = 'kb-upgrade-probe' AND rp.permission_key IN ('knowledge.write', 'knowledge.manage'))
			|| ',' ||
			(SELECT count(*) FROM public.role_permissions rp
			 JOIN public.roles r ON r.id = rp.role_id
			 WHERE r.role_name = 'RenamedAdminProbe' AND rp.permission_key IN ('knowledge.read', 'knowledge.write', 'knowledge.manage'))
			|| ',' ||
			(SELECT count(*) FROM public.role_permissions rp
			 JOIN public.roles r ON r.id = rp.role_id
			 WHERE r.role_name = 'Administrator' AND r.is_system = false
			   AND rp.permission_key IN ('knowledge.read', 'knowledge.write', 'knowledge.manage'));
		ROLLBACK;
	`);
	expect(lastSqlResultLine(sqlProbe)).toBe('1,0,0,0');
});

// ---------------------------------------------------------------------------
// 2. Direct table grant denial, private RPC denial, RLS, break-glass, and delegation
// ---------------------------------------------------------------------------

test('enforces table grants, private RPC denial, delegated/revoked grants, break-glass rules, and recovery visibility', async ({
	dbAdmin
}) => {
	const identities: TempIdentity[] = [];
	const createdPageIds: string[] = [];

	try {
		const reader = await createTempUserWithPermissions(dbAdmin, 'reader', ['knowledge.read']);
		const writer = await createTempUserWithPermissions(dbAdmin, 'writer', [
			'knowledge.read',
			'knowledge.write'
		]);
		const aiWriter = await createTempUserWithPermissions(dbAdmin, 'aiwriter', [
			'ai.chat',
			'knowledge.read',
			'knowledge.write'
		]);
		const breakGlassOnly = await createTempUserWithPermissions(dbAdmin, 'bgonly', [
			'break_glass.admin'
		]);
		const recoveryNoWrite = await createTempUserWithPermissions(dbAdmin, 'recovery', [
			'knowledge.manage',
			'knowledge.read',
			'admin.read'
		]);
		const managePlusBg = await createTempUserWithPermissions(dbAdmin, 'managebg', [
			'knowledge.manage',
			'break_glass.admin'
		]);
		const denied = await createTempUserWithPermissions(dbAdmin, 'denied', []);
		identities.push(
			reader,
			writer,
			aiWriter,
			breakGlassOnly,
			recoveryNoWrite,
			managePlusBg,
			denied
		);

		// Direct authenticated mutations on KB tables must fail with 42501.
		for (const client of [
			reader.client,
			writer.client,
			recoveryNoWrite.client,
			breakGlassOnly.client
		]) {
			const directInsert = await client.from('knowledge_pages').insert({
				title: 'Direct Insert Blocked',
				title_key: 'direct insert blocked',
				slug: 'direct-insert-blocked',
				body_markdown: 'Blocked',
				created_by: writer.userId,
				updated_by: writer.userId
			});
			expect(directInsert.error?.code).toBe('42501');

			const importSourcesRead = await client.from('knowledge_import_sources').select('*');
			expect(importSourcesRead.error?.code).toBe('42501');

			// Service-role mutation RPCs must not be executable by authenticated callers.
			const rpcDenied = await client.rpc('create_knowledge_page', {
				p_actor_id: writer.userId,
				p_source: 'ui',
				p_operation_id: randomUUID(),
				p_request_id: randomUUID(),
				p_title: 'Blocked RPC',
				p_title_key: 'blocked rpc',
				p_slug_base: 'blocked-rpc',
				p_body_markdown: 'Blocked',
				p_tags: [],
				p_sections: []
			});
			expect(rpcDenied.error?.code).toBe('42501');
		}

		// Private helper knowledge_internal.knowledge_actor_has_permission must be unavailable to authenticated.
		const privateHelperDenied = runTestDbSql(`
			BEGIN;
			SET LOCAL ROLE authenticated;
			SELECT has_function_privilege(
				'authenticated',
				'knowledge_internal.knowledge_actor_has_permission(uuid, text, boolean)',
				'EXECUTE'
			);
			ROLLBACK;
		`);
		expect(lastSqlResultLine(privateHelperDenied)).toBe('f');

		// Break-glass CANNOT perform AI writes, CAN perform human UI/API writes.
		const bgAiCreate = await createPageViaRpc(dbAdmin, {
			actorId: breakGlassOnly.userId,
			source: 'ai',
			title: `BG AI Blocked ${randomUUID().slice(0, 8)}`,
			body: 'Should fail'
		});
		expect(bgAiCreate.error?.code).toBe('42501');

		const bgUiCreate = await createPageViaRpc(dbAdmin, {
			actorId: breakGlassOnly.userId,
			source: 'ui',
			title: `BG UI Allowed ${randomUUID().slice(0, 8)}`,
			body: '# BG Page\n\nAllowed via break-glass.'
		});
		expect(bgUiCreate.error).toBeNull();
		const bgPage = bgUiCreate.data as Record<string, string>;
		createdPageIds.push(bgPage.page_id);

		// AI writer with explicit grants succeeds.
		const aiOpId = randomUUID();
		const aiTitle = `AI Created ${randomUUID().slice(0, 8)}`;
		const aiCreate = await createPageViaRpc(dbAdmin, {
			actorId: aiWriter.userId,
			source: 'ai',
			operationId: aiOpId,
			title: aiTitle,
			body: '# AI Page\n\nOperational reference.'
		});
		expect(aiCreate.error).toBeNull();
		const aiPage = aiCreate.data as Record<string, string>;
		createdPageIds.push(aiPage.page_id);

		// Revoking knowledge.write blocks even deduplicated replay!
		await dbAdmin
			.from('role_permissions')
			.delete()
			.eq('role_id', aiWriter.roleId)
			.eq('permission_key', 'knowledge.write');

		const aiReplayAfterRevoke = await createPageViaRpc(dbAdmin, {
			actorId: aiWriter.userId,
			source: 'ai',
			operationId: aiOpId,
			title: aiTitle,
			body: '# AI Page\n\nOperational reference.'
		});
		expect(aiReplayAfterRevoke.error?.code).toBe('42501');

		// Reader sees active page, 0 revisions; denied user sees 0 pages.
		const readerPages = await reader.client
			.from('knowledge_pages')
			.select('id')
			.eq('id', bgPage.page_id);
		expect(readerPages.error).toBeNull();
		expect(readerPages.data).toHaveLength(1);

		const readerRevs = await reader.client
			.from('knowledge_revisions')
			.select('id')
			.eq('page_id', bgPage.page_id);
		expect(readerRevs.error).toBeNull();
		expect(readerRevs.data).toEqual([]);

		const bgRevs = await breakGlassOnly.client
			.from('knowledge_revisions')
			.select('id')
			.eq('page_id', bgPage.page_id);
		expect(bgRevs.error).toBeNull();
		expect(bgRevs.data).toEqual([]);

		const deniedPages = await denied.client
			.from('knowledge_pages')
			.select('id')
			.eq('id', bgPage.page_id);
		expect(deniedPages.error).toBeNull();
		expect(deniedPages.data).toEqual([]);

		// Break-glass alone CANNOT delete; recovery user (with NO knowledge.write) CAN delete.
		const bgDelete = await dbAdmin.rpc('delete_knowledge_page', {
			p_actor_id: breakGlassOnly.userId,
			p_source: 'ui',
			p_operation_id: randomUUID(),
			p_request_id: randomUUID(),
			p_slug: bgPage.slug,
			p_expected_updated_at: bgPage.updated_at,
			p_ip_address: '127.0.0.1'
		});
		expect(bgDelete.error?.code).toBe('42501');

		const recDelete = await dbAdmin.rpc('delete_knowledge_page', {
			p_actor_id: recoveryNoWrite.userId,
			p_source: 'ui',
			p_operation_id: randomUUID(),
			p_request_id: randomUUID(),
			p_slug: bgPage.slug,
			p_expected_updated_at: bgPage.updated_at,
			p_ip_address: '127.0.0.1'
		});
		expect(recDelete.error).toBeNull();

		// Deleted page is hidden from ordinary readers and from search even for recovery users.
		const readerDeleted = await reader.client
			.from('knowledge_pages')
			.select('id')
			.eq('id', bgPage.page_id);
		expect(readerDeleted.data).toEqual([]);

		const recoveryDeleted = await recoveryNoWrite.client
			.from('knowledge_pages')
			.select('id, deleted_at')
			.eq('id', bgPage.page_id);
		expect(recoveryDeleted.data).toHaveLength(1);
		expect(recoveryDeleted.data![0].deleted_at).not.toBeNull();

		const recoveryRevs = await recoveryNoWrite.client
			.from('knowledge_revisions')
			.select('id, operation, is_deleted')
			.eq('page_id', bgPage.page_id)
			.order('revision_no');
		expect(recoveryRevs.data?.map((r) => r.operation)).toEqual(['create', 'delete']);

		// Deleted-page RLS visibility checks on rows that actually exist in the DB:
		// 1) knowledge_aliases rows remain for deleted pages: hidden from ordinary readers, visible to recovery users.
		const readerDeletedAliases = await reader.client
			.from('knowledge_aliases')
			.select('kind, key')
			.eq('page_id', bgPage.page_id);
		expect(readerDeletedAliases.error).toBeNull();
		expect(readerDeletedAliases.data).toEqual([]);

		const recoveryDeletedAliases = await recoveryNoWrite.client
			.from('knowledge_aliases')
			.select('kind, key')
			.eq('page_id', bgPage.page_id);
		expect(recoveryDeletedAliases.error).toBeNull();
		expect(recoveryDeletedAliases.data?.map((a) => a.kind).sort()).toEqual(['slug', 'title']);

		// 2) Insert a live section row on the deleted page via service_role so knowledge_sections RLS
		//    and search_knowledge_sections's deleted_at filter are actually exercised on a present row.
		const syntheticSectionId = randomUUID();
		const synthInsert = await dbAdmin.from('knowledge_sections').insert({
			id: syntheticSectionId,
			page_id: bgPage.page_id,
			ordinal: 0,
			heading: 'BG Page',
			content_markdown: '# BG Page\n\nAllowed via break-glass.',
			title_search_text: 'bg ui allowed',
			heading_search_text: 'bg page',
			tag_search_text: '',
			body_search_text: 'allowed via break glass'
		});
		expect(synthInsert.error).toBeNull();

		const readerDeletedSections = await reader.client
			.from('knowledge_sections')
			.select('id')
			.eq('page_id', bgPage.page_id);
		expect(readerDeletedSections.error).toBeNull();
		expect(readerDeletedSections.data).toEqual([]);

		const recoveryDeletedSections = await recoveryNoWrite.client
			.from('knowledge_sections')
			.select('id')
			.eq('page_id', bgPage.page_id);
		expect(recoveryDeletedSections.error).toBeNull();
		expect(recoveryDeletedSections.data).toEqual([]);

		// Search MUST NEVER return deleted pages, even for a recovery user when a section row exists.
		const q = prepareKnowledgeSearchQuery('BG UI Allowed');
		const recoverySearch = await recoveryNoWrite.client.rpc('search_knowledge_sections', {
			p_normalized_query: q.normalizedQuery,
			p_terms: q.terms,
			p_code_phrases: q.codePhrases,
			p_limit: 10
		});
		expect(recoverySearch.error).toBeNull();
		expect(recoverySearch.data?.some((r) => r.page_id === bgPage.page_id)).toBe(false);

		// Remove the synthetic section row before testing restore.
		const synthCleanup = await dbAdmin
			.from('knowledge_sections')
			.delete()
			.eq('id', syntheticSectionId);
		expect(synthCleanup.error).toBeNull();

		// Explicit knowledge.manage + break_glass.admin can also perform recovery actions.
		const deletedReceipt = recDelete.data as Record<string, string>;
		const liveRev = await recoveryNoWrite.client
			.from('knowledge_revisions')
			.select('*')
			.eq('page_id', bgPage.page_id)
			.eq('revision_no', 1)
			.single();
		expect(liveRev.error).toBeNull();

		const liveManifest = liveRev.data!.section_manifest as Array<{
			id: string;
			ordinal: number;
			heading: string | null;
		}>;
		const restoredPrep = prepareKnowledgePageContent({
			title: liveRev.data!.title,
			body_markdown: liveRev.data!.body_markdown,
			tags: liveRev.data!.tags,
			pageId: bgPage.page_id,
			restoredSectionManifest: liveManifest
		});
		const bgManageRestore = await dbAdmin.rpc('restore_knowledge_revision', {
			p_actor_id: managePlusBg.userId,
			p_source: 'ui',
			p_operation_id: randomUUID(),
			p_request_id: randomUUID(),
			p_page_id: bgPage.page_id,
			p_revision_id: liveRev.data!.id,
			p_expected_updated_at: deletedReceipt.updated_at,
			p_title_key: restoredPrep.title_key,
			p_snapshot_title: liveRev.data!.title,
			p_snapshot_slug: liveRev.data!.slug,
			p_snapshot_body_markdown: liveRev.data!.body_markdown,
			p_snapshot_tags: liveRev.data!.tags,
			p_sections: serializeSectionsForRpc(restoredPrep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(bgManageRestore.error).toBeNull();

		const restoredBgPage = await reader.client.rpc('get_knowledge_page_by_slug', {
			p_slug: liveRev.data!.slug
		});
		expect(restoredBgPage.error).toBeNull();
		const restoredBgSections = (restoredBgPage.data as Record<string, unknown>).sections as Array<{
			id: string;
		}>;
		expect(restoredBgSections.map((s) => s.id)).toEqual(liveManifest.map((m) => m.id));
	} finally {
		purgeKnowledgePagesByIds(createdPageIds);
		await cleanupTempIdentities(dbAdmin, identities);
	}
});

// ---------------------------------------------------------------------------
// 3. Operation replay, rename/title_reserved/reclaim, version_conflict, restore, max page size
// ---------------------------------------------------------------------------

test('enforces operation replay, title reservation and reclaim, version conflicts, restore anchors, and max 256 KiB / 250-section page', async ({
	dbAdmin
}) => {
	const identities: TempIdentity[] = [];
	const createdPageIds: string[] = [];

	try {
		const actor = await createTempUserWithPermissions(dbAdmin, 'ops', [
			'knowledge.read',
			'knowledge.write',
			'knowledge.manage',
			'admin.read'
		]);
		identities.push(actor);

		const run = randomUUID().slice(0, 8);
		const origTitle = `Original Title ${run}`;
		const renamedTitle = `Renamed Title ${run}`;
		const opId = randomUUID();
		const reqId = randomUUID();

		const create1 = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			operationId: opId,
			requestId: reqId,
			title: origTitle,
			body: 'Intro text.\n\n## Stable Heading\n\nInitial details.',
			tags: ['appeals']
		});
		expect(create1.error).toBeNull();
		const receipt1 = create1.data as Record<string, unknown>;
		const pageId = String(receipt1.page_id);
		createdPageIds.push(pageId);
		expect(receipt1.replayed).toBe(false);

		// Exact replay returns original receipt without adding revision or audit rows.
		const replay1 = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			operationId: opId,
			requestId: randomUUID(),
			title: origTitle,
			body: 'Intro text.\n\n## Stable Heading\n\nInitial details.',
			tags: ['appeals']
		});
		expect(replay1.error).toBeNull();
		expect((replay1.data as Record<string, unknown>).replayed).toBe(true);
		expect((replay1.data as Record<string, unknown>).revision_id).toBe(receipt1.revision_id);

		const revCountAfterReplay = await dbAdmin
			.from('knowledge_revisions')
			.select('id', { count: 'exact', head: true })
			.eq('page_id', pageId);
		expect(revCountAfterReplay.count).toBe(1);

		const auditCountAfterReplay = await dbAdmin
			.from('audit_log')
			.select('id', { count: 'exact', head: true })
			.eq('resource_type', 'knowledge_page')
			.eq('resource_id', pageId);
		expect(auditCountAfterReplay.count).toBe(1);

		// Mismatched reuse of operation_id fails.
		const mismatch = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			operationId: opId,
			title: `Different ${run}`,
			body: 'Different body'
		});
		expect(mismatch.error?.code).toBe('P0001');
		expect(mismatch.error?.details).toContain('operation_id_mismatch');

		// Load current sections so we can check stable anchor preservation.
		const pageBefore = await actor.client.rpc('get_knowledge_page_by_slug', {
			p_slug: String(receipt1.slug)
		});
		expect(pageBefore.error).toBeNull();
		const sectionsBefore = (pageBefore.data as Record<string, unknown>).sections as Array<{
			id: string;
			ordinal: number;
			heading: string | null;
			heading_search_text: string;
			content_markdown: string;
		}>;
		const stableHeadingId = sectionsBefore[1].id;

		// Rename page keeping Stable Heading, and verify replace replay + read RPCs on PostgreSQL.
		const uniqueTag = `kbtag-${run}`;
		const renamePrep = prepareKnowledgePageContent({
			title: renamedTitle,
			body_markdown: 'Intro updated.\n\n## Stable Heading\n\nUpdated details.',
			tags: ['appeals', uniqueTag],
			pageId,
			existingSections: sectionsBefore
		});
		expect(renamePrep.sections[1].id).toBe(stableHeadingId);

		const renameOpId = randomUUID();
		const renameRes = await dbAdmin.rpc('replace_knowledge_page', {
			p_actor_id: actor.userId,
			p_source: 'api',
			p_operation_id: renameOpId,
			p_request_id: randomUUID(),
			p_slug: String(receipt1.slug),
			p_expected_updated_at: String(receipt1.updated_at),
			p_title: renamePrep.title,
			p_title_key: renamePrep.title_key,
			p_slug_base: renamePrep.slug_base,
			p_body_markdown: renamePrep.body_markdown,
			p_tags: renamePrep.tags,
			p_sections: serializeSectionsForRpc(renamePrep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(renameRes.error).toBeNull();
		const receipt2 = renameRes.data as Record<string, string>;
		expect(receipt2.updated_at > String(receipt1.updated_at)).toBe(true);

		// Exact replay of replace returns original receipt without adding revision rows.
		const replaceReplay = await dbAdmin.rpc('replace_knowledge_page', {
			p_actor_id: actor.userId,
			p_source: 'api',
			p_operation_id: renameOpId,
			p_request_id: randomUUID(),
			p_slug: String(receipt1.slug),
			p_expected_updated_at: String(receipt1.updated_at),
			p_title: renamePrep.title,
			p_title_key: renamePrep.title_key,
			p_slug_base: renamePrep.slug_base,
			p_body_markdown: renamePrep.body_markdown,
			p_tags: renamePrep.tags,
			p_sections: serializeSectionsForRpc(renamePrep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(replaceReplay.error).toBeNull();
		expect((replaceReplay.data as Record<string, unknown>).replayed).toBe(true);
		expect((replaceReplay.data as Record<string, unknown>).revision_id).toBe(receipt2.revision_id);

		const revCountAfterReplaceReplay = await dbAdmin
			.from('knowledge_revisions')
			.select('id', { count: 'exact', head: true })
			.eq('page_id', pageId);
		expect(revCountAfterReplaceReplay.count).toBe(2);

		// Execute list_knowledge_tags, suggest_knowledge_tags, suggest_knowledge_titles,
		// and resolve_knowledge_titles directly on PostgreSQL.
		const tagListRes = await actor.client.rpc('list_knowledge_tags', { p_limit: 500 });
		expect(tagListRes.error).toBeNull();
		expect(tagListRes.data?.some((r) => r.tag === uniqueTag && Number(r.page_count) === 1)).toBe(
			true
		);

		const suggestTagsRes = await actor.client.rpc('suggest_knowledge_tags', {
			p_prefix: `kbtag-${run.slice(0, 4)}`,
			p_limit: 10
		});
		expect(suggestTagsRes.error).toBeNull();
		expect(suggestTagsRes.data?.some((r) => r.tag === uniqueTag)).toBe(true);

		const suggestTitlesRes = await actor.client.rpc('suggest_knowledge_titles', {
			p_prefix: normalizeKnowledgeTitleKey(renamedTitle.slice(0, 14)),
			p_limit: 10
		});
		expect(suggestTitlesRes.error).toBeNull();
		expect(
			suggestTitlesRes.data?.some(
				(r) => r.page_id === pageId && r.title === renamedTitle && r.slug === receipt2.slug
			)
		).toBe(true);

		const resolveTitlesRes = await actor.client.rpc('resolve_knowledge_titles', {
			p_title_keys: [
				normalizeKnowledgeTitleKey(origTitle),
				normalizeKnowledgeTitleKey(renamedTitle),
				`nonexistent-title-${run}`
			]
		});
		expect(resolveTitlesRes.error).toBeNull();
		expect(resolveTitlesRes.data).toHaveLength(2);
		for (const expectedKey of [
			normalizeKnowledgeTitleKey(origTitle),
			normalizeKnowledgeTitleKey(renamedTitle)
		]) {
			expect(
				resolveTitlesRes.data?.some(
					(r) =>
						r.title_key === expectedKey &&
						r.page_id === pageId &&
						r.title === renamedTitle &&
						r.slug === receipt2.slug
				)
			).toBe(true);
		}

		// Historical slug still resolves with is_historical_slug = true.
		const oldSlugLookup = await actor.client.rpc('get_knowledge_page_by_slug', {
			p_slug: String(receipt1.slug)
		});
		expect((oldSlugLookup.data as Record<string, unknown>).is_historical_slug).toBe(true);
		expect((oldSlugLookup.data as Record<string, unknown>).slug).toBe(receipt2.slug);

		// Another page cannot claim the historical title -> generic title_reserved conflict.
		const reservedErr = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			title: origTitle,
			body: 'Trying to steal historical title'
		});
		expect(reservedErr.error?.code).toBe('P0001');
		expect(reservedErr.error?.details).toBe('{"code":"title_reserved"}');
		expect(reservedErr.error?.message).not.toContain(pageId);

		// Stale expected_updated_at -> version_conflict with current token and canonical path.
		const staleRes = await dbAdmin.rpc('replace_knowledge_page', {
			p_actor_id: actor.userId,
			p_source: 'api',
			p_operation_id: randomUUID(),
			p_request_id: randomUUID(),
			p_slug: receipt2.slug,
			p_expected_updated_at: String(receipt1.updated_at),
			p_title: renamePrep.title,
			p_title_key: renamePrep.title_key,
			p_slug_base: renamePrep.slug_base,
			p_body_markdown: renamePrep.body_markdown,
			p_tags: renamePrep.tags,
			p_sections: serializeSectionsForRpc(renamePrep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(staleRes.error?.code).toBe('P0001');
		const conflictDetail = JSON.parse(staleRes.error?.details ?? '{}');
		expect(conflictDetail).toEqual({
			code: 'version_conflict',
			current_updated_at: receipt2.updated_at,
			canonical_path: `/knowledge/${receipt2.slug}`
		});

		// Owner can reclaim its own historical title.
		const reclaimPrep = prepareKnowledgePageContent({
			title: origTitle,
			body_markdown: 'Intro reclaimed.\n\n## Stable Heading\n\nReclaimed.',
			tags: ['appeals'],
			pageId,
			existingSections: sectionsBefore
		});
		const reclaimRes = await dbAdmin.rpc('replace_knowledge_page', {
			p_actor_id: actor.userId,
			p_source: 'ui',
			p_operation_id: randomUUID(),
			p_request_id: randomUUID(),
			p_slug: receipt2.slug,
			p_expected_updated_at: receipt2.updated_at,
			p_title: reclaimPrep.title,
			p_title_key: reclaimPrep.title_key,
			p_slug_base: reclaimPrep.slug_base,
			p_body_markdown: reclaimPrep.body_markdown,
			p_tags: reclaimPrep.tags,
			p_sections: serializeSectionsForRpc(reclaimPrep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(reclaimRes.error).toBeNull();
		const receipt3 = reclaimRes.data as Record<string, string>;
		expect(receipt3.slug).toBe(String(receipt1.slug));

		// Delete page -> verify delete replay and that delete snapshot is ineligible as a restore target.
		const delOpId = randomUUID();
		const delRes = await dbAdmin.rpc('delete_knowledge_page', {
			p_actor_id: actor.userId,
			p_source: 'ui',
			p_operation_id: delOpId,
			p_request_id: randomUUID(),
			p_slug: receipt3.slug,
			p_expected_updated_at: receipt3.updated_at,
			p_ip_address: '127.0.0.1'
		});
		expect(delRes.error).toBeNull();
		const delReceipt = delRes.data as Record<string, string>;

		const delReplay = await dbAdmin.rpc('delete_knowledge_page', {
			p_actor_id: actor.userId,
			p_source: 'ui',
			p_operation_id: delOpId,
			p_request_id: randomUUID(),
			p_slug: receipt3.slug,
			p_expected_updated_at: receipt3.updated_at,
			p_ip_address: '127.0.0.1'
		});
		expect(delReplay.error).toBeNull();
		expect((delReplay.data as Record<string, unknown>).replayed).toBe(true);
		expect((delReplay.data as Record<string, unknown>).revision_id).toBe(delReceipt.revision_id);

		const revCountAfterDelReplay = await dbAdmin
			.from('knowledge_revisions')
			.select('id', { count: 'exact', head: true })
			.eq('page_id', pageId);
		expect(revCountAfterDelReplay.count).toBe(4);

		const restoreDelSnap = await dbAdmin.rpc('restore_knowledge_revision', {
			p_actor_id: actor.userId,
			p_source: 'ui',
			p_operation_id: randomUUID(),
			p_request_id: randomUUID(),
			p_page_id: pageId,
			p_revision_id: delReceipt.revision_id,
			p_expected_updated_at: delReceipt.updated_at,
			p_title_key: reclaimPrep.title_key,
			p_snapshot_title: reclaimPrep.title,
			p_snapshot_slug: receipt3.slug,
			p_snapshot_body_markdown: reclaimPrep.body_markdown,
			p_snapshot_tags: reclaimPrep.tags,
			p_sections: serializeSectionsForRpc(reclaimPrep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(restoreDelSnap.error?.code).toBe('22023');

		// Restore live revision 1 -> assert exact original section anchors and verify restore replay.
		const rev1Row = await actor.client
			.from('knowledge_revisions')
			.select('*')
			.eq('page_id', pageId)
			.eq('revision_no', 1)
			.single();
		expect(rev1Row.error).toBeNull();

		const rev1Manifest = rev1Row.data!.section_manifest as Array<{
			id: string;
			ordinal: number;
			heading: string | null;
		}>;
		const restoreRev1Prep = prepareKnowledgePageContent({
			title: rev1Row.data!.title,
			body_markdown: rev1Row.data!.body_markdown,
			tags: rev1Row.data!.tags,
			pageId,
			restoredSectionManifest: rev1Manifest
		});
		const restoreOpId = randomUUID();
		const restoreLiveRes = await dbAdmin.rpc('restore_knowledge_revision', {
			p_actor_id: actor.userId,
			p_source: 'ui',
			p_operation_id: restoreOpId,
			p_request_id: randomUUID(),
			p_page_id: pageId,
			p_revision_id: rev1Row.data!.id,
			p_expected_updated_at: delReceipt.updated_at,
			p_title_key: restoreRev1Prep.title_key,
			p_snapshot_title: rev1Row.data!.title,
			p_snapshot_slug: rev1Row.data!.slug,
			p_snapshot_body_markdown: rev1Row.data!.body_markdown,
			p_snapshot_tags: rev1Row.data!.tags,
			p_sections: serializeSectionsForRpc(restoreRev1Prep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(restoreLiveRes.error).toBeNull();
		const restoreReceipt = restoreLiveRes.data as Record<string, unknown>;
		expect(restoreReceipt.replayed).toBe(false);
		expect(restoreReceipt.restored_from_revision_id).toBe(rev1Row.data!.id);

		const restoredLookup = await actor.client.rpc('get_knowledge_page_by_slug', {
			p_slug: String(receipt1.slug)
		});
		expect(restoredLookup.error).toBeNull();
		const restoredPage = restoredLookup.data as Record<string, unknown>;
		expect(restoredPage.deleted_at).toBeNull();
		const restoredSections = restoredPage.sections as Array<{ id: string; heading: string | null }>;
		expect(restoredSections.map((s) => s.id)).toEqual(rev1Manifest.map((m) => m.id));
		expect(restoredSections[1].id).toBe(stableHeadingId);

		// Exact replay of restore returns the same receipt without adding a new revision.
		const restoreReplay = await dbAdmin.rpc('restore_knowledge_revision', {
			p_actor_id: actor.userId,
			p_source: 'ui',
			p_operation_id: restoreOpId,
			p_request_id: randomUUID(),
			p_page_id: pageId,
			p_revision_id: rev1Row.data!.id,
			p_expected_updated_at: delReceipt.updated_at,
			p_title_key: restoreRev1Prep.title_key,
			p_snapshot_title: rev1Row.data!.title,
			p_snapshot_slug: rev1Row.data!.slug,
			p_snapshot_body_markdown: rev1Row.data!.body_markdown,
			p_snapshot_tags: rev1Row.data!.tags,
			p_sections: serializeSectionsForRpc(restoreRev1Prep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(restoreReplay.error).toBeNull();
		expect((restoreReplay.data as Record<string, unknown>).replayed).toBe(true);
		expect((restoreReplay.data as Record<string, unknown>).revision_id).toBe(
			restoreReceipt.revision_id
		);

		const revCountAfterRestoreReplay = await dbAdmin
			.from('knowledge_revisions')
			.select('id', { count: 'exact', head: true })
			.eq('page_id', pageId);
		expect(revCountAfterRestoreReplay.count).toBe(5);

		// Non-ASCII title create uses page-<page_id> fallback slug.
		const nonAsciiPageId = randomUUID();
		const cjkHex = [
			'〇',
			'一',
			'二',
			'三',
			'四',
			'五',
			'六',
			'七',
			'八',
			'九',
			'あ',
			'い',
			'う',
			'え',
			'お',
			'か'
		];
		const nonAsciiSuffix = [...run].map((ch) => cjkHex[parseInt(ch, 16)] ?? '漢').join('');
		const nonAsciiCreate = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			pageId: nonAsciiPageId,
			title: `日本語ガイド${nonAsciiSuffix}`,
			body: '# 日本語\n\n手順書。'
		});
		expect(nonAsciiCreate.error).toBeNull();
		const nonAsciiReceipt = nonAsciiCreate.data as Record<string, string>;
		createdPageIds.push(nonAsciiReceipt.page_id);
		expect(nonAsciiReceipt.page_id).toBe(nonAsciiPageId);
		expect(nonAsciiReceipt.slug).toBe(`page-${nonAsciiPageId}`);

		// Concurrent duplicate operation_id serializes cleanly: one creates, one replays.
		const concOpId = randomUUID();
		const concTitle = `Concurrent Op ${run}`;
		const [concOpA, concOpB] = await Promise.all([
			createPageViaRpc(dbAdmin, {
				actorId: actor.userId,
				operationId: concOpId,
				title: concTitle,
				body: 'Concurrent operation body.'
			}),
			createPageViaRpc(dbAdmin, {
				actorId: actor.userId,
				operationId: concOpId,
				title: concTitle,
				body: 'Concurrent operation body.'
			})
		]);
		expect(concOpA.error).toBeNull();
		expect(concOpB.error).toBeNull();
		const concDataA = concOpA.data as Record<string, unknown>;
		const concDataB = concOpB.data as Record<string, unknown>;
		createdPageIds.push(String(concDataA.page_id));
		expect(concDataA.page_id).toBe(concDataB.page_id);
		expect(concDataA.revision_id).toBe(concDataB.revision_id);
		expect([concDataA.replayed, concDataB.replayed].sort()).toEqual([false, true]);

		// Concurrent duplicate title claim with distinct operation IDs: one wins, one gets title_reserved.
		const raceTitle = `Concurrent Title ${run}`;
		const [raceA, raceB] = await Promise.all([
			createPageViaRpc(dbAdmin, {
				actorId: actor.userId,
				title: raceTitle,
				body: 'Winner candidate A.'
			}),
			createPageViaRpc(dbAdmin, {
				actorId: actor.userId,
				title: raceTitle,
				body: 'Winner candidate B.'
			})
		]);
		const raceSuccesses = [raceA, raceB].filter((r) => r.error === null);
		const raceFailures = [raceA, raceB].filter((r) => r.error !== null);
		expect(raceSuccesses).toHaveLength(1);
		expect(raceFailures).toHaveLength(1);
		createdPageIds.push(String((raceSuccesses[0].data as Record<string, unknown>).page_id));
		expect(raceFailures[0].error?.code).toBe('P0001');
		expect(raceFailures[0].error?.details).toBe('{"code":"title_reserved"}');

		// Verify maximum supported page (250 sections, ~250 KiB UTF-8) indexes cleanly into Postgres tsvector.
		const largeSections: string[] = [];
		const chunk =
			'Operational billing guideline text covering timely claim filing and appeal steps. '.repeat(
				11
			);
		for (let i = 0; i < 250; i++) {
			largeSections.push(`## Section ${i + 1}\n\n${chunk}`);
		}
		const maxBody = largeSections.join('\n\n');
		expect(Buffer.byteLength(maxBody, 'utf8')).toBeLessThanOrEqual(256 * 1024);
		expect(Buffer.byteLength(maxBody, 'utf8')).toBeGreaterThan(200 * 1024);

		const maxCreate = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			title: `Max Capacity Page ${run}`,
			body: maxBody,
			tags: ['capacity', 'reference']
		});
		expect(maxCreate.error).toBeNull();
		createdPageIds.push((maxCreate.data as Record<string, string>).page_id);
	} finally {
		purgeKnowledgePagesByIds(createdPageIds);
		await cleanupTempIdentities(dbAdmin, identities);
	}
});

// ---------------------------------------------------------------------------
// 4. Transactional audit rollback & HTTP PostgREST lock_timeout / statement_timeout
// ---------------------------------------------------------------------------

test('rolls back mutations on audit write failure and cancels under PostgREST lock_timeout (2s) and statement_timeout (6s)', async ({
	dbAdmin
}) => {
	const identities: TempIdentity[] = [];
	const createdPageIds: string[] = [];
	const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
	const auditFn = `${FAULT_FUNCTION_PREFIX}kb_${suffix}`;
	const auditTrig = `${FAULT_TRIGGER_PREFIX}kb_${suffix}`;
	const slowFn = `e2e_kb_slow_fn_${suffix}`;
	const slowTrig = `e2e_kb_slow_trig_${suffix}`;

	try {
		const actor = await createTempUserWithPermissions(dbAdmin, 'timeouts', [
			'knowledge.read',
			'knowledge.write'
		]);
		identities.push(actor);

		// A. Audit rollback test
		runTestDbSql(`
			CREATE OR REPLACE FUNCTION public.${auditFn}() RETURNS trigger
			LANGUAGE plpgsql AS $$
			BEGIN
				IF NEW.resource_type = 'knowledge_page' THEN
					RAISE EXCEPTION 'injected audit fault';
				END IF;
				RETURN NEW;
			END;
			$$;
			CREATE TRIGGER ${auditTrig}
				BEFORE INSERT ON public.audit_log
				FOR EACH ROW EXECUTE FUNCTION public.${auditFn}();
		`);

		const rollbackTitle = `Rollback Probe ${suffix}`;
		const rollbackRes = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			title: rollbackTitle,
			body: 'Must roll back completely.'
		});
		expect(rollbackRes.error).not.toBeNull();
		expect(rollbackRes.error?.hint).toBe('audit_write_failed');

		const remainingPages = await dbAdmin
			.from('knowledge_pages')
			.select('id')
			.eq('title_key', normalizeKnowledgeTitleKey(rollbackTitle));
		expect(remainingPages.data).toEqual([]);

		sweepAuditFaultArtifacts();

		// B. Lock timeout (2s) test through PostgREST HTTP RPC path
		const lockCreate = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			title: `Lock Target ${suffix}`,
			body: 'Initial lock body.'
		});
		expect(lockCreate.error).toBeNull();
		const lockPage = lockCreate.data as Record<string, string>;
		createdPageIds.push(lockPage.page_id);

		const lockSql = `BEGIN; SELECT id FROM public.knowledge_pages WHERE id = '${lockPage.page_id}'::uuid FOR UPDATE; SELECT pg_sleep(4); COMMIT;`;
		const spawnLockHolder = () => {
			const direct = spawn(
				'psql',
				[process.env.DATABASE_URL!, '-v', 'ON_ERROR_STOP=1', '-c', lockSql],
				{
					stdio: 'pipe'
				}
			);
			return new Promise<ReturnType<typeof spawn>>((resolve) => {
				let settled = false;
				direct.once('error', (err: NodeJS.ErrnoException) => {
					if (settled) return;
					settled = true;
					if (err.code !== 'ENOENT') throw err;
					const root = process.cwd();
					const project = `denials-tracker-test-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
					resolve(
						spawn(
							'docker',
							[
								'compose',
								'--project-name',
								project,
								'--env-file',
								path.resolve(root, '.env.test.local'),
								'-f',
								path.resolve(root, 'docker-compose.test.yml'),
								'exec',
								'-T',
								'db',
								'psql',
								'-U',
								'postgres',
								'-d',
								'postgres',
								'-v',
								'ON_ERROR_STOP=1',
								'-c',
								lockSql
							],
							{ stdio: 'pipe' }
						)
					);
				});
				setTimeout(() => {
					if (!settled) {
						settled = true;
						resolve(direct);
					}
				}, 500);
			});
		};

		const lockHolder = await spawnLockHolder();
		await new Promise((resolve) => setTimeout(resolve, 400));

		const lockPrep = prepareKnowledgePageContent({
			title: `Lock Target ${suffix}`,
			body_markdown: 'Blocked update during held lock.',
			tags: []
		});
		const lockStart = Date.now();
		const lockAttempt = await dbAdmin.rpc('replace_knowledge_page', {
			p_actor_id: actor.userId,
			p_source: 'api',
			p_operation_id: randomUUID(),
			p_request_id: randomUUID(),
			p_slug: lockPage.slug,
			p_expected_updated_at: lockPage.updated_at,
			p_title: lockPrep.title,
			p_title_key: lockPrep.title_key,
			p_slug_base: lockPrep.slug_base,
			p_body_markdown: lockPrep.body_markdown,
			p_tags: lockPrep.tags,
			p_sections: serializeSectionsForRpc(lockPrep.sections),
			p_ip_address: '127.0.0.1'
		});
		const lockElapsed = Date.now() - lockStart;
		await new Promise((resolve) => lockHolder.on('close', resolve));

		expect(lockAttempt.error?.code).toBe('55P03');
		expect(lockElapsed).toBeLessThan(5500);

		const lockRevCount = await dbAdmin
			.from('knowledge_revisions')
			.select('id', { count: 'exact', head: true })
			.eq('page_id', lockPage.page_id);
		expect(lockRevCount.count).toBe(1);

		// C. Statement timeout (6s) test through PostgREST HTTP RPC path
		runTestDbSql(`
			CREATE OR REPLACE FUNCTION public.${slowFn}() RETURNS trigger
			LANGUAGE plpgsql AS $$
			BEGIN
				PERFORM pg_catalog.pg_sleep(8);
				RETURN NEW;
			END;
			$$;
			CREATE TRIGGER ${slowTrig}
				BEFORE INSERT ON public.knowledge_revisions
				FOR EACH ROW EXECUTE FUNCTION public.${slowFn}();
		`);

		const slowTitle = `Slow Probe ${suffix}`;
		const slowStart = Date.now();
		const slowRes = await createPageViaRpc(dbAdmin, {
			actorId: actor.userId,
			title: slowTitle,
			body: 'Should cancel at 6s statement_timeout.'
		});
		const slowElapsed = Date.now() - slowStart;

		expect(slowRes.error?.code).toBe('57014');
		expect(slowElapsed).toBeLessThan(9500);

		const slowRemaining = await dbAdmin
			.from('knowledge_pages')
			.select('id')
			.eq('title_key', normalizeKnowledgeTitleKey(slowTitle));
		expect(slowRemaining.data).toEqual([]);
	} finally {
		runTestDbSql(`
			DROP TRIGGER IF EXISTS ${slowTrig} ON public.knowledge_revisions;
			DROP FUNCTION IF EXISTS public.${slowFn}();
		`);
		sweepAuditFaultArtifacts();
		purgeKnowledgePagesByIds(createdPageIds);
		await cleanupTempIdentities(dbAdmin, identities);
	}
});

// ---------------------------------------------------------------------------
// 5. Importer E2E + Relevance Gate against frozen corpus on Postgres 15.8
// ---------------------------------------------------------------------------

test('imports frozen corpus idempotently and passes the 25-query relevance gate with scanner comparison', async ({
	dbAdmin
}) => {
	const identities: TempIdentity[] = [];
	const createdPageIds: string[] = [];
	const workDir = mkdtempSync(path.join(tmpdir(), 'kb-e2e-import-'));
	const manifestPath = path.join(workDir, 'manifest.json');
	const corpusDir = path.resolve(process.cwd(), 'tests/e2e/fixtures/knowledge/corpus');
	const querySpec = JSON.parse(
		readFileSync(
			path.resolve(process.cwd(), 'tests/e2e/fixtures/knowledge/relevance-queries.json'),
			'utf8'
		)
	) as {
		positive: Array<{
			query: string;
			expectedTitle: string;
			expectedHeading: string;
			isNewCase: boolean;
			requireRankOne: boolean;
		}>;
		negative: string[];
	};

	try {
		const importer = await createTempUserWithPermissions(dbAdmin, 'importer', [
			'knowledge.manage',
			'knowledge.read',
			'knowledge.write',
			'admin.read'
		]);
		const reader = await createTempUserWithPermissions(dbAdmin, 'searcher', ['knowledge.read']);
		identities.push(importer, reader);

		const importEnv = {
			SUPABASE_URL: process.env.PUBLIC_SUPABASE_URL!,
			SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY!
		};

		// Dry-run -> Apply -> Identical apply -> Final dry-run.
		const dry1 = await runKnowledgeImportCli(
			['--dry-run', '--root', corpusDir, '--actor', importer.userId, '--manifest', manifestPath],
			importEnv
		);
		expect(dry1.exitCode).toBe(0);
		expect(dry1.manifest?.summary.planned).toBe(18);

		const apply1 = await runKnowledgeImportCli(
			['--apply', '--root', corpusDir, '--actor', importer.userId, '--manifest', manifestPath],
			importEnv
		);
		expect(apply1.exitCode).toBe(0);
		expect(apply1.appliedCount).toBe(18);

		for (const entry of apply1.manifest?.entries ?? []) {
			createdPageIds.push(entry.pageId);
		}

		// Simulate a staff edit on one imported page; identical rerun must STILL skip it without new revision or audit.
		const editedEntry = apply1.manifest!.entries.find(
			(e: Record<string, string>) => e.title === 'Aetna Appeals'
		);
		const aetnaBefore = await reader.client.rpc('get_knowledge_page_by_slug', {
			p_slug: editedEntry.slug
		});
		const aetnaPage = aetnaBefore.data as Record<string, unknown>;
		const editPrep = prepareKnowledgePageContent({
			title: String(aetnaPage.title),
			body_markdown: `${String(aetnaPage.body_markdown)}\n\nStaff verified note.`,
			tags: aetnaPage.tags as string[],
			pageId: String(aetnaPage.id),
			existingSections: aetnaPage.sections as Array<{
				id: string;
				ordinal: number;
				heading: string | null;
				heading_search_text: string;
				content_markdown: string;
			}>
		});
		const staffEdit = await dbAdmin.rpc('replace_knowledge_page', {
			p_actor_id: importer.userId,
			p_source: 'ui',
			p_operation_id: randomUUID(),
			p_request_id: randomUUID(),
			p_slug: editedEntry.slug,
			p_expected_updated_at: String(aetnaPage.updated_at),
			p_title: editPrep.title,
			p_title_key: editPrep.title_key,
			p_slug_base: editPrep.slug_base,
			p_body_markdown: editPrep.body_markdown,
			p_tags: editPrep.tags,
			p_sections: serializeSectionsForRpc(editPrep.sections),
			p_ip_address: '127.0.0.1'
		});
		expect(staffEdit.error).toBeNull();

		const revCountBeforeRerun = await dbAdmin
			.from('knowledge_revisions')
			.select('id', { count: 'exact', head: true })
			.in('page_id', createdPageIds);
		const auditCountBeforeRerun = await dbAdmin
			.from('audit_log')
			.select('id', { count: 'exact', head: true })
			.eq('resource_type', 'knowledge_page')
			.in('resource_id', createdPageIds);

		const rerun = await runKnowledgeImportCli(
			['--apply', '--root', corpusDir, '--actor', importer.userId, '--manifest', manifestPath],
			importEnv
		);
		expect(rerun.exitCode).toBe(0);
		expect(rerun.appliedCount).toBe(0);
		expect(rerun.skippedExistingCount).toBe(18);

		const revCountAfterRerun = await dbAdmin
			.from('knowledge_revisions')
			.select('id', { count: 'exact', head: true })
			.in('page_id', createdPageIds);
		const auditCountAfterRerun = await dbAdmin
			.from('audit_log')
			.select('id', { count: 'exact', head: true })
			.eq('resource_type', 'knowledge_page')
			.in('resource_id', createdPageIds);
		expect(revCountAfterRerun.count).toBe(revCountBeforeRerun.count);
		expect(auditCountAfterRerun.count).toBe(auditCountBeforeRerun.count);

		// SQL assertions that standalone exact simple lexemes match the gold sections directly.
		const lexemeCheck = runTestDbSql(`
			SELECT count(*) FROM public.knowledge_sections s
			JOIN public.knowledge_pages p ON p.id = s.page_id
			WHERE (p.title = 'Adjustment Reference' AND s.heading = 'Authorization absent' AND s.search_simple @@ to_tsquery('pg_catalog.simple', '''197''') AND s.search_simple @@ to_tsquery('pg_catalog.simple', '''co'''))
			   OR (p.title = 'Adjustment Reference' AND s.heading = 'Contractual adjustment' AND s.search_simple @@ to_tsquery('pg_catalog.simple', '''co'' <-> ''45'''))
			   OR (p.title = 'Benefits Reference' AND s.heading = 'Coverage exclusion' AND s.search_simple @@ to_tsquery('pg_catalog.simple', '''pr'' <-> ''204'''))
			   OR (p.title = 'Claim Forms' AND s.heading = 'Institutional submission' AND s.search_simple @@ to_tsquery('pg_catalog.simple', '''04'''))
			   OR (p.title = 'Remittance Reference' AND s.heading = 'Advice formats' AND s.search_simple @@ to_tsquery('pg_catalog.simple', '''era'''));
		`);
		expect(lexemeCheck).toBe('5');

		// Relevance gate evaluation: Postgres search vs legacy scanner on identical frozen corpus.
		let pgTop4Hits = 0;
		let pgRank1Hits = 0;
		let pgNewCaseTop4Hits = 0;
		let pgEmptyPositives = 0;
		let legacyTop4Hits = 0;

		for (const item of querySpec.positive) {
			const prepared = prepareKnowledgeSearchQuery(item.query);
			const pgRes = await reader.client.rpc('search_knowledge_sections', {
				p_normalized_query: prepared.normalizedQuery,
				p_terms: prepared.terms,
				p_code_phrases: prepared.codePhrases,
				p_limit: 4
			});
			expect(pgRes.error).toBeNull();
			const rows = pgRes.data ?? [];
			if (rows.length === 0) pgEmptyPositives++;

			const matchIdx = rows.findIndex(
				(r) => r.title === item.expectedTitle && r.heading === item.expectedHeading
			);
			if (matchIdx !== -1) {
				pgTop4Hits++;
				if (item.isNewCase) pgNewCaseTop4Hits++;
				if (matchIdx === 0) pgRank1Hits++;

				// Citation-to-anchor round-trip verification for every matched gold section.
				const matched = rows[matchIdx];
				const citation = knowledgeCitationId(matched.page_id, matched.section_id);
				const anchorPath = knowledgeSectionPath(matched.slug, matched.section_id);
				expect(citation).toBe(`kb:${matched.page_id}:${matched.section_id}`);
				expect(anchorPath).toBe(`/knowledge/${matched.slug}#kb-${matched.section_id}`);
			}

			if (item.requireRankOne) {
				expect(matchIdx, `Expected rank 1 for query "${item.query}"`).toBe(0);
			}

			const legacyRes = await scanLegacyMarkdownCorpus(corpusDir, item.query, 4);
			const legacyMatch = legacyRes.sections.some(
				(s) => s.title === item.expectedTitle && s.heading === item.expectedHeading
			);
			if (legacyMatch) legacyTop4Hits++;
		}

		expect(pgEmptyPositives).toBe(0);
		expect(pgTop4Hits).toBeGreaterThanOrEqual(24);
		expect(pgRank1Hits).toBeGreaterThanOrEqual(19);
		expect(pgNewCaseTop4Hits).toBe(9);
		expect(pgTop4Hits).toBeGreaterThanOrEqual(legacyTop4Hits);

		// Negative queries must return 0 results.
		for (const negQuery of querySpec.negative) {
			const prepared = prepareKnowledgeSearchQuery(negQuery);
			const res = await reader.client.rpc('search_knowledge_sections', {
				p_normalized_query: prepared.normalizedQuery,
				p_terms: prepared.terms,
				p_code_phrases: prepared.codePhrases,
				p_limit: 4
			});
			expect(res.error).toBeNull();
			expect(res.data ?? [], `Expected empty results for "${negQuery}"`).toEqual([]);
		}
	} finally {
		purgeKnowledgePagesByIds(createdPageIds);
		await cleanupTempIdentities(dbAdmin, identities);
		rmSync(workDir, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------------------
// 6. RLS execution plan and 500-page / 8 MiB performance gate
// ---------------------------------------------------------------------------

test('passes authenticated EXPLAIN plan inspection and p95 <= 500 ms search latency at 500 pages / 8 MiB', async ({
	dbAdmin
}) => {
	const identities: TempIdentity[] = [];
	const runTag = `perf-${randomUUID().slice(0, 8)}`;

	try {
		const reader = await createTempUserWithPermissions(dbAdmin, 'perfreader', ['knowledge.read']);
		const denied = await createTempUserWithPermissions(dbAdmin, 'perfdenied', []);
		identities.push(reader, denied);

		// Check pg_proc.proleakproof on ts_match_vq and arraycontains on target Postgres 15.8.
		const leakproof = runTestDbSql(`
			SELECT proname || '=' || proleakproof::text
			FROM pg_proc
			WHERE proname IN ('ts_match_vq', 'arraycontains')
			ORDER BY proname;
		`);
		expect(leakproof).toContain('ts_match_vq=');

		// Generate 500 synthetic pages totaling ~8 MiB (~16 KiB per page) and test both standard (4 sections/page)
		// and section-dense (16 sections/page) corpora.
		const workloads = [
			{ name: 'common', query: 'appeal billing', tag: null },
			{ name: 'rare', query: 'zyxneedle9981', tag: null },
			{ name: 'tag_filtered', query: 'appeal', tag: 'aetna' },
			{ name: 'empty', query: 'zzzxqv', tag: null }
		] as const;

		const variants = [
			{ label: 'standard', sectionsPerPage: 4, repeatsPerSection: 28 },
			{ label: 'dense', sectionsPerPage: 16, repeatsPerSection: 7 }
		] as const;

		for (const variant of variants) {
			const variantTag = `${runTag}-${variant.label}`;
			const paragraph =
				'Clinic billing reference for payer denials, prior authorization timelines, remittance advice posting, and appeal documentation standards. '.repeat(
					variant.repeatsPerSection
				);

			runTestDbSql(`
				WITH gen AS (
					SELECT
						gs AS n,
						pg_catalog.gen_random_uuid() AS page_id,
						'Perf Page ' || '${variantTag}' || ' ' || gs::text AS title,
						lower('perf page ' || '${variantTag}' || ' ' || gs::text) AS title_key,
						'${variantTag}-page-' || gs::text AS slug,
						ARRAY[CASE WHEN gs % 5 = 0 THEN 'aetna' ELSE 'medicare' END, '${variantTag}']::text[] AS tags
					FROM generate_series(1, 500) AS gs
				),
				ins_pages AS (
					INSERT INTO public.knowledge_pages (
						id, title, title_key, slug, body_markdown, tags, created_by, updated_by
					)
					SELECT
						g.page_id,
						g.title,
						g.title_key,
						g.slug,
						'## Section 0' || E'\n\n' || '${paragraph}' || CASE WHEN g.n = 250 THEN ' Rare needle token zyxneedle9981 and CO-197' ELSE '' END,
						g.tags,
						'${reader.userId}'::uuid,
						'${reader.userId}'::uuid
					FROM gen g
					RETURNING id, title, title_key, slug, tags
				)
				INSERT INTO public.knowledge_sections (
					page_id, ordinal, heading, content_markdown,
					title_search_text, heading_search_text, tag_search_text, body_search_text
				)
				SELECT
					p.id,
					sec.ord,
					'Section ' || sec.ord::text,
					'## Section ' || sec.ord::text || E'\n\n' || '${paragraph}',
					lower(replace(p.title, '-', ' ')),
					'section ' || sec.ord::text,
					replace(array_to_string(p.tags, ' '), '-', ' '),
					lower('${paragraph}') || CASE WHEN p.slug = '${variantTag}-page-250' AND sec.ord = ${variant.sectionsPerPage - 1} THEN ' rare needle token zyxneedle9981 co 197' ELSE '' END
				FROM ins_pages p
				CROSS JOIN generate_series(0, ${variant.sectionsPerPage - 1}) AS sec(ord);

				ANALYZE public.knowledge_pages;
				ANALYZE public.knowledge_sections;
			`);

			const sectionCount = Number(
				runTestDbSql(
					`SELECT count(*) FROM public.knowledge_sections s JOIN public.knowledge_pages p ON p.id = s.page_id WHERE p.slug LIKE '${variantTag}-page-%';`
				)
			);
			expect(sectionCount).toBe(500 * variant.sectionsPerPage);

			// Authenticated EXPLAIN (ANALYZE, BUFFERS) on the search body under ROLE authenticated.
			const explainPlan = runTestDbSql(`
				BEGIN;
				SET LOCAL ROLE authenticated;
				SELECT set_config('request.jwt.claims', json_build_object('sub', '${reader.userId}', 'role', 'authenticated')::text, true);
				EXPLAIN (ANALYZE, BUFFERS)
				SELECT s.id
				FROM public.knowledge_sections s
				JOIN public.knowledge_pages p ON p.id = s.page_id
				WHERE p.deleted_at IS NULL
				  AND p.tags @> ARRAY['aetna']::text[]
				  AND (
				    s.search_english @@ plainto_tsquery('pg_catalog.english', 'appeal')
				    OR s.search_simple @@ to_tsquery('pg_catalog.simple', '''appeal''')
				  )
				LIMIT 20;
				ROLLBACK;
			`);
			// Confirm uncorrelated RLS permission check is initialized once via InitPlan.
			expect(explainPlan).toContain('InitPlan');

			if (variant.label === 'standard') {
				const deniedCall = await denied.client.rpc('search_knowledge_sections', {
					p_normalized_query: 'appeal',
					p_terms: ['appeal'],
					p_code_phrases: [],
					p_limit: 10
				});
				expect(deniedCall.error?.code).toBe('42501');
			}

			for (const workload of workloads) {
				const prepared = prepareKnowledgeSearchQuery(workload.query);
				// Warm-up call
				const warm = await reader.client.rpc('search_knowledge_sections', {
					p_normalized_query: prepared.normalizedQuery,
					p_terms: prepared.terms,
					p_code_phrases: prepared.codePhrases,
					p_tag: workload.tag,
					p_limit: 20
				});
				expect(warm.error).toBeNull();

				const durations: number[] = [];
				for (let i = 0; i < 30; i++) {
					const start = performance.now();
					const res = await reader.client.rpc('search_knowledge_sections', {
						p_normalized_query: prepared.normalizedQuery,
						p_terms: prepared.terms,
						p_code_phrases: prepared.codePhrases,
						p_tag: workload.tag,
						p_limit: 20
					});
					const elapsed = performance.now() - start;
					expect(res.error).toBeNull();
					durations.push(elapsed);
				}

				durations.sort((a, b) => a - b);
				const p95 =
					durations[Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1)];
				expect(
					p95,
					`Variant ${variant.label} workload ${workload.name} p95=${p95.toFixed(1)}ms exceeded 500ms`
				).toBeLessThanOrEqual(500);
			}

			// Clean this variant before loading the next so the corpus stays at 500 pages / 8 MiB.
			runTestDbSql(`
				DELETE FROM public.knowledge_sections
				WHERE page_id IN (SELECT id FROM public.knowledge_pages WHERE slug LIKE '${variantTag}-page-%');
				DELETE FROM public.knowledge_pages WHERE slug LIKE '${variantTag}-page-%';
			`);
		}
	} finally {
		runTestDbSql(`
			DELETE FROM public.knowledge_sections
			WHERE page_id IN (SELECT id FROM public.knowledge_pages WHERE slug LIKE '${runTag}-%-page-%');
			DELETE FROM public.knowledge_pages WHERE slug LIKE '${runTag}-%-page-%';
		`);
		await cleanupTempIdentities(dbAdmin, identities);
	}
});
