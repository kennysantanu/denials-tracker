import { randomUUID } from 'node:crypto';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '../../src/lib/supabase';
import { prepareKnowledgePageContent } from '../../src/lib/knowledge/content.mjs';
import { test, expect } from './fixtures';
import { runTestDbSql } from './dbSql';

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

interface StaffUser {
	userId: string;
	roleId: number;
	username: string;
	email: string;
	password: string;
}

interface SeededPage {
	id: string;
	slug: string;
	path: string;
	title: string;
	updatedAt: string;
}

/** Users and pages created by one test, removed again when it ends. */
interface Tracked {
	users: StaffUser[];
	pageIds: string[];
}

/** A letters-only word that no other page contains. */
function uniqueWord(): string {
	return `zq${randomUUID()
		.replace(/-/g, '')
		.replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)])}`.slice(0, 14);
}

async function createStaffUser(
	dbAdmin: SupabaseClient<Database>,
	tracked: Tracked,
	label: string,
	permissions: string[]
): Promise<StaffUser> {
	const suffix = randomUUID();
	const username = `kb-ux-${label}`;
	const { data: role, error: roleError } = await dbAdmin
		.from('roles')
		.insert({ role_name: `kb-ux-${label}-${suffix}` })
		.select('id')
		.single();
	if (roleError) throw roleError;

	if (permissions.length > 0) {
		const { error } = await dbAdmin
			.from('role_permissions')
			.insert(permissions.map((permission_key) => ({ role_id: role.id, permission_key })));
		if (error) throw error;
	}

	const email = `kb-ux-${label}-${suffix}@example.test`;
	const password = `KbUx!9-${randomUUID()}`;
	const { data: created, error: userError } = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true,
		user_metadata: { username }
	});
	if (userError) throw userError;

	const user = { userId: created.user.id, roleId: role.id, username, email, password };
	tracked.users.push(user);

	const { error: assignError } = await dbAdmin.from('user_role_assignments').insert({
		user_id: user.userId,
		role_id: role.id,
		reason: 'Synthetic knowledge UX fixture'
	});
	if (assignError) throw assignError;
	return user;
}

async function cleanup(dbAdmin: SupabaseClient<Database>, tracked: Tracked) {
	if (tracked.pageIds.length > 0) {
		const uuids = tracked.pageIds.map((id) => `'${id}'::uuid`).join(', ');
		const texts = tracked.pageIds.map((id) => `'${id}'`).join(', ');
		runTestDbSql(`
			DELETE FROM public.knowledge_sections WHERE page_id IN (${uuids});
			DELETE FROM public.knowledge_aliases WHERE page_id IN (${uuids});
			DELETE FROM public.knowledge_revisions WHERE page_id IN (${uuids}) AND operation = 'restore';
			DELETE FROM public.knowledge_revisions WHERE page_id IN (${uuids});
			DELETE FROM public.knowledge_pages WHERE id IN (${uuids});
			DELETE FROM public.audit_log WHERE resource_type = 'knowledge_page' AND resource_id IN (${texts});
		`);
	}
	for (const user of tracked.users) {
		await dbAdmin.from('user_role_assignments').delete().eq('user_id', user.userId);
		await dbAdmin.auth.admin.deleteUser(user.userId);
		await dbAdmin.from('role_permissions').delete().eq('role_id', user.roleId);
		await dbAdmin.from('roles').delete().eq('id', user.roleId);
	}
}

function anonymousClient() {
	return createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{ auth: { persistSession: false, autoRefreshToken: false } }
	);
}

async function clientFor(user: StaffUser) {
	const client = anonymousClient();
	const { error } = await client.auth.signInWithPassword({
		email: user.email,
		password: user.password
	});
	if (error) throw error;
	return client;
}

function sectionsForRpc(prepared: ReturnType<typeof prepareKnowledgePageContent>): Json {
	return prepared.sections.map((section) => ({
		id: section.id,
		ordinal: section.ordinal,
		heading: section.heading,
		content_markdown: section.content_markdown,
		title_search_text: section.title_search_text,
		heading_search_text: section.heading_search_text,
		tag_search_text: section.tag_search_text,
		body_search_text: section.body_search_text
	}));
}

function toSeededPage(title: string, receipt: Json): SeededPage {
	const row = receipt as Record<string, string>;
	return {
		id: row.page_id,
		slug: row.slug,
		path: `/knowledge/${row.slug}`,
		title,
		updatedAt: row.updated_at
	};
}

async function seedPage(
	dbAdmin: SupabaseClient<Database>,
	tracked: Tracked,
	actor: StaffUser,
	content: { title: string; body: string; tags?: string[] }
): Promise<SeededPage> {
	const prepared = prepareKnowledgePageContent({
		title: content.title,
		body_markdown: content.body,
		tags: content.tags ?? []
	});
	const { data, error } = await dbAdmin.rpc('create_knowledge_page', {
		p_actor_id: actor.userId,
		p_source: 'ui',
		p_operation_id: randomUUID(),
		p_request_id: randomUUID(),
		p_title: prepared.title,
		p_title_key: prepared.title_key,
		p_slug_base: prepared.slug_base,
		p_body_markdown: prepared.body_markdown,
		p_tags: prepared.tags,
		p_sections: sectionsForRpc(prepared),
		p_ip_address: '127.0.0.1'
	});
	if (error) throw error;
	const page = toSeededPage(content.title, data);
	tracked.pageIds.push(page.id);
	return page;
}

async function editPage(
	dbAdmin: SupabaseClient<Database>,
	actor: StaffUser,
	page: SeededPage,
	body: string
): Promise<SeededPage> {
	const prepared = prepareKnowledgePageContent({
		title: page.title,
		body_markdown: body,
		tags: [],
		pageId: page.id
	});
	const { data, error } = await dbAdmin.rpc('replace_knowledge_page', {
		p_actor_id: actor.userId,
		p_source: 'ui',
		p_operation_id: randomUUID(),
		p_request_id: randomUUID(),
		p_slug: page.slug,
		p_expected_updated_at: page.updatedAt,
		p_title: prepared.title,
		p_title_key: prepared.title_key,
		p_slug_base: prepared.slug_base,
		p_body_markdown: prepared.body_markdown,
		p_tags: prepared.tags,
		p_sections: sectionsForRpc(prepared),
		p_ip_address: '127.0.0.1'
	});
	if (error) throw error;
	return toSeededPage(page.title, data);
}

async function deletePage(dbAdmin: SupabaseClient<Database>, actor: StaffUser, page: SeededPage) {
	const { error } = await dbAdmin.rpc('delete_knowledge_page', {
		p_actor_id: actor.userId,
		p_source: 'ui',
		p_operation_id: randomUUID(),
		p_request_id: randomUUID(),
		p_slug: page.slug,
		p_expected_updated_at: page.updatedAt,
		p_ip_address: '127.0.0.1'
	});
	if (error) throw error;
}

async function revisionIds(dbAdmin: SupabaseClient<Database>, pageId: string): Promise<string[]> {
	const { data, error } = await dbAdmin
		.from('knowledge_revisions')
		.select('id, revision_no')
		.eq('page_id', pageId)
		.order('revision_no');
	if (error) throw error;
	return data.map((row) => row.id);
}

async function signInAs(page: Page, user: StaffUser) {
	await page.goto('/signin');
	await page.locator('input[name="email"]').fill(user.email);
	await page.locator('input[name="password"]').fill(user.password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await expect(page).toHaveURL(/\/record$/);
}

/** Horizontal overflow of the document or the scrolling main region, in pixels. */
function horizontalOverflow(page: Page) {
	return page.evaluate(() => {
		const root = document.documentElement;
		const main = document.querySelector('main')!;
		return Math.max(root.scrollWidth - root.clientWidth, main.scrollWidth - main.clientWidth);
	});
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
	await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

/** Captures a view after checking that it fits the screen. */
async function settle(page: Page, testInfo: TestInfo, name: string) {
	expect(await horizontalOverflow(page), name).toBeLessThanOrEqual(1);
	await capture(page, testInfo, name);
}

/** Opens AI chat from the phone menu and checks that it takes clicks over `covered`. */
async function expectChatAbove(page: Page, testInfo: TestInfo, covered: Locator, name: string) {
	const box = (await covered.boundingBox())!;
	await page.getByRole('button', { name: 'User menu' }).click();
	await page.getByRole('menuitem', { name: 'AI Chat' }).click();
	const chat = page.getByRole('dialog', { name: 'AI Assistant' });
	await expect(chat).toBeVisible();
	// The chat fills the phone screen, so page and chat coordinates match. A trial
	// click fails when anything outside the chat would receive it.
	await chat.click({
		trial: true,
		position: { x: box.x + box.width / 2, y: box.y + box.height / 2 }
	});
	await chat.locator('textarea').click();
	await expect(chat.locator('textarea')).toBeFocused();
	await capture(page, testInfo, name);
	await chat.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(chat).toBeHidden();
}

const BODY = {
	eligibility: 'Check eligibility.',
	appeal: 'File the appeal.'
};

function workflowBody({ eligibility, appeal }: typeof BODY = BODY): string {
	return [
		'## First step',
		eligibility,
		'## Second step',
		'Call the payer.',
		'## Third step',
		appeal
	].join('\n\n');
}

test.describe('Knowledge Base read helpers', () => {
	test('attribution returns only usernames for pages and revisions the caller may see', async ({
		dbAdmin
	}) => {
		const tracked: Tracked = { users: [], pageIds: [] };
		try {
			const reader = await createStaffUser(dbAdmin, tracked, 'reader', ['knowledge.read']);
			const writer = await createStaffUser(dbAdmin, tracked, 'writer', [
				'knowledge.read',
				'knowledge.write'
			]);
			const manager = await createStaffUser(dbAdmin, tracked, 'manager', [
				'knowledge.read',
				'knowledge.write',
				'knowledge.manage',
				'admin.read'
			]);
			const manageOnly = await createStaffUser(dbAdmin, tracked, 'manageonly', [
				'knowledge.read',
				'knowledge.manage'
			]);
			const breakGlass = await createStaffUser(dbAdmin, tracked, 'breakglass', [
				'break_glass.admin'
			]);
			const breakGlassManager = await createStaffUser(dbAdmin, tracked, 'breakglassmgr', [
				'break_glass.admin',
				'knowledge.manage'
			]);
			const noAccess = await createStaffUser(dbAdmin, tracked, 'noaccess', ['patient.read']);

			const created = await seedPage(dbAdmin, tracked, writer, {
				title: `Attribution ${uniqueWord()}`,
				body: 'Original text.'
			});
			const live = await editPage(dbAdmin, manager, created, 'Edited text.');
			const other = await seedPage(dbAdmin, tracked, writer, {
				title: `Other ${uniqueWord()}`,
				body: 'Other text.'
			});
			const removed = await seedPage(dbAdmin, tracked, writer, {
				title: `Removed ${uniqueWord()}`,
				body: 'Removed text.'
			});
			await deletePage(dbAdmin, manager, removed);

			const [firstRevision, secondRevision] = await revisionIds(dbAdmin, live.id);
			const [otherRevision] = await revisionIds(dbAdmin, other.id);
			const removedRevisions = await revisionIds(dbAdmin, removed.id);

			const pageLabels = {
				author_username: writer.username,
				editor_username: manager.username,
				revision_usernames: {}
			};

			// Execution belongs to signed-in staff only.
			const grants = runTestDbSql(`
				SELECT concat_ws(',',
					has_function_privilege('anon', 'public.get_knowledge_actor_usernames(uuid, uuid[])', 'EXECUTE')::text,
					has_function_privilege('authenticated', 'public.get_knowledge_actor_usernames(uuid, uuid[])', 'EXECUTE')::text,
					has_function_privilege('service_role', 'public.get_knowledge_actor_usernames(uuid, uuid[])', 'EXECUTE')::text,
					has_function_privilege('anon', 'public.knowledge_excerpt_source(public.knowledge_sections)', 'EXECUTE')::text,
					has_function_privilege('authenticated', 'public.knowledge_excerpt_source(public.knowledge_sections)', 'EXECUTE')::text,
					has_function_privilege('service_role', 'public.knowledge_excerpt_source(public.knowledge_sections)', 'EXECUTE')::text
				);
			`);
			expect(grants.trim().split(/\r?\n/).pop()?.trim()).toBe('false,true,false,false,true,false');

			const anonCall = await anonymousClient().rpc('get_knowledge_actor_usernames', {
				p_page_id: live.id
			});
			expect(anonCall.error?.code).toBe('42501');

			// Ordinary readers get coworker labels without being able to read coworkers.
			const readerDb = await clientFor(reader);
			const coworker = await readerDb.from('users').select('username').eq('id', writer.userId);
			expect(coworker.data ?? []).toEqual([]);
			for (const user of [reader, writer, manager, breakGlass]) {
				const client = await clientFor(user);
				const labels = await client.rpc('get_knowledge_actor_usernames', { p_page_id: live.id });
				expect(labels.error, user.username).toBeNull();
				expect(labels.data, user.username).toEqual(pageLabels);
				expect(JSON.stringify(labels.data)).not.toContain(writer.userId);
			}

			const noAccessDb = await clientFor(noAccess);
			const denied = await noAccessDb.rpc('get_knowledge_actor_usernames', { p_page_id: live.id });
			expect(denied.error?.code).toBe('42501');

			// Revision labels and deleted pages need the full recovery permission set.
			for (const user of [reader, writer, manageOnly, breakGlass]) {
				const client = await clientFor(user);
				const revisions = await client.rpc('get_knowledge_actor_usernames', {
					p_page_id: live.id,
					p_revision_ids: [firstRevision]
				});
				expect(revisions.error?.code, user.username).toBe('42501');
				const deleted = await client.rpc('get_knowledge_actor_usernames', {
					p_page_id: removed.id
				});
				expect(deleted.error?.code, user.username).toBe('P0002');
			}

			for (const user of [manager, breakGlassManager]) {
				const client = await clientFor(user);
				// A revision that belongs to another page is left out, not resolved.
				const revisions = await client.rpc('get_knowledge_actor_usernames', {
					p_page_id: live.id,
					p_revision_ids: [firstRevision, secondRevision, otherRevision]
				});
				expect(revisions.error, user.username).toBeNull();
				expect(revisions.data, user.username).toEqual({
					...pageLabels,
					revision_usernames: {
						[firstRevision]: writer.username,
						[secondRevision]: manager.username
					}
				});
				const deleted = await client.rpc('get_knowledge_actor_usernames', {
					p_page_id: removed.id,
					p_revision_ids: removedRevisions
				});
				expect(deleted.error, user.username).toBeNull();
			}

			const managerDb = await clientFor(manager);
			const call = (pageId: string, ids: string[]) =>
				managerDb.rpc('get_knowledge_actor_usernames', { p_page_id: pageId, p_revision_ids: ids });
			const randomIds = (count: number) => Array.from({ length: count }, () => randomUUID());

			expect((await call(live.id, randomIds(26))).data).toEqual(pageLabels);
			expect((await call(live.id, randomIds(27))).error?.code).toBe('22023');
			expect((await call(live.id, [null as unknown as string])).error?.code).toBe('22023');
			expect((await call(null as unknown as string, [])).error?.code).toBe('22023');
			expect((await call(randomUUID(), [])).error?.code).toBe('P0002');

			// Accounts without a usable name produce null, never an identifier.
			for (const [user, username] of [
				[writer, null],
				[manager, '   ']
			] as const) {
				const { error } = await dbAdmin.from('users').update({ username }).eq('id', user.userId);
				expect(error).toBeNull();
			}
			expect((await call(live.id, [firstRevision])).data).toEqual({
				author_username: null,
				editor_username: null,
				revision_usernames: { [firstRevision]: null }
			});
		} finally {
			await cleanup(dbAdmin, tracked);
		}
	});

	test('excerpt reads are capped and follow section visibility, and staff payloads carry no actor ids', async ({
		browser,
		dbAdmin
	}) => {
		const tracked: Tracked = { users: [], pageIds: [] };
		try {
			const writer = await createStaffUser(dbAdmin, tracked, 'writer', [
				'knowledge.read',
				'knowledge.write'
			]);
			const manager = await createStaffUser(dbAdmin, tracked, 'manager', [
				'knowledge.read',
				'knowledge.manage',
				'admin.read',
				'patient.read'
			]);
			const noAccess = await createStaffUser(dbAdmin, tracked, 'noaccess', ['patient.read']);

			const tail = uniqueWord();
			const page = await seedPage(dbAdmin, tracked, writer, {
				title: `Long page ${uniqueWord()}`,
				body: `${'Confirm the payer portal entry before filing. '.repeat(80)}${tail}`
			});

			const managerDb = await clientFor(manager);
			const excerptOf = (client: SupabaseClient<Database>) =>
				client
					.from('knowledge_sections')
					.select('ordinal, knowledge_excerpt_source')
					.eq('page_id', page.id)
					.order('ordinal')
					.limit(1);

			const stored = await dbAdmin
				.from('knowledge_sections')
				.select('content_markdown')
				.eq('page_id', page.id)
				.order('ordinal')
				.limit(1)
				.single();
			expect(stored.error).toBeNull();
			expect(stored.data!.content_markdown.length).toBeGreaterThan(1024);

			const visible = await excerptOf(managerDb);
			expect(visible.error).toBeNull();
			expect(visible.data?.[0]?.knowledge_excerpt_source).toBe(
				stored.data!.content_markdown.slice(0, 1024)
			);
			expect((await excerptOf(await clientFor(noAccess))).data ?? []).toEqual([]);
			expect((await excerptOf(anonymousClient())).data ?? []).toEqual([]);

			const context = await browser.newContext({ viewport: DESKTOP });
			try {
				const p = await context.newPage();
				await signInAs(p, manager);
				for (const path of [
					'/knowledge/_browse',
					'/knowledge/__data.json',
					`${page.path}/__data.json`,
					`${page.path}/history/__data.json`
				]) {
					const response = await context.request.get(path);
					expect(response.status(), path).toBe(200);
					expect(response.headers()['cache-control'], path).toContain('no-store');
					expect(await response.text(), path).not.toContain(writer.userId);
				}
				// The landing payload holds a short excerpt instead of the page body.
				const landing = await (await context.request.get('/knowledge/_browse')).text();
				expect(landing).toContain(page.title);
				expect(landing).not.toContain(tail);
			} finally {
				await context.close();
			}

			await deletePage(dbAdmin, manager, page);
			expect((await excerptOf(await clientFor(writer))).data ?? []).toEqual([]);
		} finally {
			await cleanup(dbAdmin, tracked);
		}
	});
});

test.describe('Knowledge Base staff workflows', () => {
	test('search updates in place, keeps a shareable URL, and survives Back and clearing', async ({
		browser,
		dbAdmin
	}) => {
		const tracked: Tracked = { users: [], pageIds: [] };
		try {
			const reader = await createStaffUser(dbAdmin, tracked, 'searcher', [
				'knowledge.read',
				'patient.read'
			]);
			const word = uniqueWord();
			const tag = `tag-${word}`;
			const writer = await createStaffUser(dbAdmin, tracked, 'author', [
				'knowledge.read',
				'knowledge.write'
			]);
			const first = await seedPage(dbAdmin, tracked, writer, {
				title: `Tagged guide ${uniqueWord()}`,
				body: `## Deadlines\n\nThe ${word} rule applies.`,
				tags: [tag]
			});
			const second = await seedPage(dbAdmin, tracked, writer, {
				title: `Untagged guide ${uniqueWord()}`,
				body: `## Contacts\n\nAsk about ${word} here.`
			});

			const auditCount = async (action: string) => {
				const { count, error } = await dbAdmin
					.from('audit_log')
					.select('id', { count: 'exact', head: true })
					.eq('actor_ref', reader.userId)
					.eq('resource_type', 'knowledge_page')
					.eq('action', action);
				if (error) throw error;
				return count;
			};

			const context = await browser.newContext({ viewport: DESKTOP });
			try {
				const p = await context.newPage();
				await signInAs(p, reader);
				await p.mouse.move(0, 0);
				await p.goto('/knowledge');
				const search = p.getByRole('searchbox', { name: 'Search Knowledge Base' });
				const status = p.getByTestId('kb-search-status');
				const firstResult = p.getByRole('link', { name: new RegExp(first.title) });
				const secondResult = p.getByRole('link', { name: new RegExp(second.title) });

				// The page list and the tag list are read once each.
				await expect.poll(() => auditCount('list')).toBe(2);

				await expect(async () => {
					await p.keyboard.press('/');
					await expect(search).toBeFocused({ timeout: 500 });
				}).toPass();
				await expect(search).toHaveValue('');

				await search.fill(word);
				await expect(status).toContainText('2 matching sections shown');
				await expect(p).toHaveURL(`/knowledge?q=${word}`);
				await expect.poll(() => auditCount('search')).toBe(1);

				await search.fill('');
				await expect(p).toHaveURL('/knowledge');
				await expect(p.getByRole('region', { name: 'Knowledge Base pages' })).toBeVisible();
				await expect.poll(() => auditCount('list')).toBe(3);
				expect(await auditCount('search')).toBe(1);

				// Back from a result returns to the same query and results.
				await search.fill(word);
				await expect(p).toHaveURL(`/knowledge?q=${word}`);
				await p.getByRole('region', { name: 'Search results' }).locator(firstResult).click();
				await expect(p).toHaveURL(new RegExp(`${first.path}#kb-`));
				await p.goBack();
				await expect(p).toHaveURL(`/knowledge?q=${word}`);
				await expect(search).toHaveValue(word);
				await expect(status).toContainText('2 matching sections shown');

				// A tag narrows the search, and removing it keeps the query.
				await p.goto(`/knowledge?tag=${tag}`);
				await expect(p.getByTestId('kb-active-tag')).toContainText(tag);
				await search.fill(word);
				await expect(status).toContainText('1 matching section shown');
				await expect(p).toHaveURL(`/knowledge?q=${word}&tag=${tag}`);
				const results = p.getByRole('region', { name: 'Search results' });
				await expect(results.locator(secondResult)).toHaveCount(0);
				await p.getByTestId('kb-active-tag').click();
				await expect(p).toHaveURL(`/knowledge?q=${word}`);
				await expect(results.locator(secondResult)).toBeVisible();
			} finally {
				await context.close();
			}
		} finally {
			await cleanup(dbAdmin, tracked);
		}
	});

	test('two editors combine separate and overlapping changes with one revision per save', async ({
		browser,
		dbAdmin
	}) => {
		const tracked: Tracked = { users: [], pageIds: [] };
		try {
			const permissions = ['knowledge.read', 'knowledge.write', 'patient.read'];
			const ana = await createStaffUser(dbAdmin, tracked, 'ana', permissions);
			const ben = await createStaffUser(dbAdmin, tracked, 'ben', permissions);
			const page = await seedPage(dbAdmin, tracked, ana, {
				title: `Shared workflow ${uniqueWord()}`,
				body: workflowBody()
			});

			const anaContext = await browser.newContext({ viewport: DESKTOP });
			const benContext = await browser.newContext({ viewport: DESKTOP });
			try {
				const a = await anaContext.newPage();
				const b = await benContext.newPage();
				await signInAs(a, ana);
				await signInAs(b, ben);
				await a.goto(`${page.path}/edit`);
				await b.goto(`${page.path}/edit`);

				const bodyOf = (p: Page) => p.locator('textarea[name="body_markdown"]');
				const save = (p: Page) => p.getByRole('button', { name: 'Save changes' }).click();
				const online = 'Check eligibility online.';
				const byFax = 'File the appeal by fax.';
				const inPortal = 'File the appeal in the portal.';

				await bodyOf(a).fill(workflowBody({ ...BODY, eligibility: online }));
				await save(a);
				await expect(a).toHaveURL(page.path);

				// Separate changes combine without a choice.
				await bodyOf(b).fill(workflowBody({ ...BODY, appeal: byFax }));
				await expect(b.getByTestId('kb-editor-status')).toContainText('Unsaved changes');
				await save(b);
				const review = b.getByTestId('kb-conflict-review');
				await expect(review).toContainText('do not overlap');
				expect(await revisionIds(dbAdmin, page.id)).toHaveLength(2);
				await review.getByRole('button', { name: 'Use combined version' }).click();
				await expect(bodyOf(b)).toHaveValue(workflowBody({ eligibility: online, appeal: byFax }));

				// Another save lands after the merge was accepted and before it was saved.
				await a.goto(`${page.path}/edit`);
				await bodyOf(a).fill(workflowBody({ eligibility: online, appeal: inPortal }));
				await save(a);
				await expect(a).toHaveURL(page.path);

				await save(b);
				await expect(review).toContainText('Overlap 1 of 1');
				const accept = review.getByRole('button', { name: 'Use combined version' });
				await expect(accept).toBeDisabled();
				await expect(bodyOf(b)).toHaveValue(workflowBody({ eligibility: online, appeal: byFax }));
				await review.getByRole('radio', { name: 'Keep both, latest first' }).check();
				await accept.click();
				await save(b);
				await expect(b).toHaveURL(page.path);

				expect(await revisionIds(dbAdmin, page.id)).toHaveLength(4);
				const { data: saved, error } = await dbAdmin
					.from('knowledge_pages')
					.select('body_markdown')
					.eq('id', page.id)
					.single();
				if (error) throw error;
				expect(saved.body_markdown).toContain(online);
				expect(saved.body_markdown).toContain(`${inPortal}\n${byFax}`);
				await expect(b.getByTestId('kb-attribution')).toContainText(ana.username);
				await expect(b.getByTestId('kb-attribution')).toContainText(ben.username);

				// Leaving with unsaved text asks first.
				await b.goto(`${page.path}/edit`);
				await bodyOf(b).fill('Unsaved text.');
				await expect(b.getByTestId('kb-editor-status')).toContainText('Unsaved changes');
				// The prompt opens some time after the click, so each click waits for its own
				// prompt. Answering inside the wait keeps an open prompt from blocking the click.
				const cancelAndAnswer = (answer: 'accept' | 'dismiss') =>
					Promise.all([
						b.waitForEvent('dialog').then((dialog) => dialog[answer]()),
						b.getByRole('link', { name: 'Cancel' }).click()
					]);
				await cancelAndAnswer('dismiss');
				await expect(b).toHaveURL(`${page.path}/edit`);
				await expect(bodyOf(b)).toHaveValue('Unsaved text.');
				await cancelAndAnswer('accept');
				await expect(b).toHaveURL(page.path);
				expect(await revisionIds(dbAdmin, page.id)).toHaveLength(4);
			} finally {
				await anaContext.close();
				await benContext.close();
			}
		} finally {
			await cleanup(dbAdmin, tracked);
		}
	});

	test('search, filters, preview, conflict, typed delete, and restore work without scripting', async ({
		browser,
		dbAdmin
	}) => {
		const tracked: Tracked = { users: [], pageIds: [] };
		try {
			const manager = await createStaffUser(dbAdmin, tracked, 'manager', [
				'knowledge.read',
				'knowledge.write',
				'knowledge.manage',
				'admin.read',
				'patient.read'
			]);
			const word = uniqueWord();
			const tag = `tag-${word}`;
			const page = await seedPage(dbAdmin, tracked, manager, {
				title: `Plain form guide ${uniqueWord()}`,
				body: `## Deadlines\n\nThe ${word} rule applies.`,
				tags: [tag]
			});

			const context = await browser.newContext({ javaScriptEnabled: false, viewport: DESKTOP });
			try {
				const p = await context.newPage();
				await signInAs(p, manager);

				await p.goto('/knowledge');
				await p.getByRole('searchbox', { name: 'Search Knowledge Base' }).fill(word);
				await p.getByRole('button', { name: 'Search', exact: true }).click();
				await expect(p).toHaveURL(`/knowledge?q=${word}`);
				await expect(p.getByTestId('kb-search-status')).toContainText('1 matching section shown');

				await p.goto('/knowledge/tags');
				await p
					.getByRole('link', { name: new RegExp(tag) })
					.first()
					.click();
				await expect(p.getByTestId('kb-active-tag')).toContainText(tag);
				await expect(p.getByRole('link', { name: page.title }).first()).toBeVisible();

				// Preview renders without saving; a stale save shows the latest text beside the draft.
				const stale = await context.newPage();
				await stale.goto(`${page.path}/edit`);
				await p.goto(`${page.path}/edit`);
				const body = p.locator('textarea[name="body_markdown"]');
				await body.fill('## Deadlines\n\nPreviewed text.');
				await p.getByRole('button', { name: 'Preview' }).click();
				await expect(p.getByTestId('kb-preview')).toContainText('Previewed text.');
				expect(await revisionIds(dbAdmin, page.id)).toHaveLength(1);
				await p.getByRole('button', { name: 'Save changes' }).click();
				await expect(p).toHaveURL(page.path);
				await expect(p.getByRole('article')).toContainText('Previewed text.');

				await stale.locator('textarea[name="body_markdown"]').fill('Stale draft.');
				await stale.getByRole('button', { name: 'Save changes' }).click();
				await expect(stale.getByTestId('kb-version-conflict')).toBeVisible();
				await expect(stale.locator('#kb-latest-body')).toHaveValue(/Previewed text\./);
				await expect(stale.locator('textarea[name="body_markdown"]')).toHaveValue('Stale draft.');
				await stale.close();
				expect(await revisionIds(dbAdmin, page.id)).toHaveLength(2);

				// Deleting needs the exact title.
				await p.goto(`${page.path}/history`);
				await p.locator('summary', { hasText: 'Actions' }).click();
				await p.locator('input[name="confirm_title"]').fill('Some other title');
				await p.getByRole('button', { name: 'Delete this page' }).click();
				await expect(p.getByTestId('kb-action-error')).toBeVisible();
				expect(await revisionIds(dbAdmin, page.id)).toHaveLength(2);
				await p.locator('input[name="confirm_title"]').fill(page.title);
				await p.getByRole('button', { name: 'Delete this page' }).click();
				await expect(p.getByTestId('kb-deleted-banner')).toBeVisible();

				await p.goto('/knowledge/history');
				await p.getByRole('link', { name: page.title }).click();
				await p.getByRole('link', { name: 'View snapshot' }).last().click();
				await expect(p.getByTestId('kb-selected-revision')).toContainText('Revision 1');
				await expect(p.getByTestId('kb-comparison')).toBeVisible();
				await p.getByRole('button', { name: 'Restore this revision' }).click();
				await expect(p).toHaveURL(page.path);
				await expect(p.getByRole('article')).toContainText(word);
				expect(await revisionIds(dbAdmin, page.id)).toHaveLength(4);
			} finally {
				await context.close();
			}
		} finally {
			await cleanup(dbAdmin, tracked);
		}
	});

	test('layouts and overlays fit desktop and phone screens', async ({
		browser,
		dbAdmin
	}, testInfo) => {
		const tracked: Tracked = { users: [], pageIds: [] };
		const { data: priorAi, error: priorAiError } = await dbAdmin
			.from('preferences')
			.select('name, value, data_type')
			.eq('name', 'ai_enabled')
			.single();
		if (priorAiError) throw priorAiError;
		try {
			const { error: aiError } = await dbAdmin
				.from('preferences')
				.update({ value: 'true' })
				.eq('name', 'ai_enabled');
			if (aiError) throw aiError;
			const manager = await createStaffUser(dbAdmin, tracked, 'layout', [
				'knowledge.read',
				'knowledge.write',
				'knowledge.manage',
				'admin.read',
				'patient.read',
				'ai.chat'
			]);
			const word = uniqueWord();
			const longBody = [
				...Array.from(
					{ length: 8 },
					(_, index) =>
						`## Part ${index + 1}\n\n${`Confirm the ${word} entry in the payer portal. `.repeat(12)}`
				),
				'| Payer | Address | Phone | Notes |\n| --- | --- | --- | --- |\n| Example Payer | 100 Example Avenue Suite 200 | 555-0100 | Appeals department |'
			].join('\n\n');
			const page = await seedPage(dbAdmin, tracked, manager, {
				title: `Layout guide ${uniqueWord()}`,
				body: longBody,
				tags: [`tag-${word}`]
			});

			for (const [size, viewport] of [
				['1440', DESKTOP],
				['390', MOBILE]
			] as const) {
				const mobile = size === '390';
				const context = await browser.newContext({ viewport });
				try {
					const p = await context.newPage();
					const settleAs = (name: string) => settle(p, testInfo, `${name}-${size}`);
					await signInAs(p, manager);

					// Landing: the sticky search stays below the shell's own menus.
					await p.goto('/knowledge');
					await expect(p.getByRole('region', { name: 'Knowledge Base pages' })).toBeVisible();
					await settleAs('landing');
					if (mobile) {
						await p.getByRole('button', { name: 'User menu' }).click();
						await p.getByRole('menuitem', { name: 'Sign Out' }).click({ trial: true });
					}
					await p.goto(`/knowledge?q=${word}`);
					await expect(p.getByTestId('kb-search-status')).toContainText('shown');
					await settleAs('search');
					if (mobile) {
						// Scrolled results leave the search bar stuck to the top of the page.
						const scrolled = await p.locator('main').evaluate((main) => {
							main.scrollTo(0, main.scrollHeight);
							return main.scrollTop;
						});
						expect(scrolled).toBeGreaterThan(200);
						const search = p.getByRole('search', { name: 'Search Knowledge Base' });
						await expect(search).toBeInViewport({ ratio: 0.9 });
						await expectChatAbove(p, testInfo, search, `chat-search-${size}`);
					}
					await p.goto('/knowledge/tags');
					await settleAs('tags');

					// Reader: contents on the left on desktop, above the article on a phone.
					await p.goto(page.path);
					const article = p.getByRole('article');
					const contents = p.getByTestId(mobile ? 'kb-toc-mobile' : 'kb-toc');
					await expect(contents).toBeVisible();
					await expect(p.getByTestId(mobile ? 'kb-toc' : 'kb-toc-mobile')).toBeHidden();
					const contentsBox = (await contents.boundingBox())!;
					const articleBox = (await article.boundingBox())!;
					if (mobile) {
						expect(contentsBox.y + contentsBox.height).toBeLessThanOrEqual(articleBox.y);
					} else {
						expect(contentsBox.x + contentsBox.width).toBeLessThanOrEqual(articleBox.x);
					}
					await settleAs('reader');

					const actions = p.getByTestId('kb-mobile-actions');
					if (mobile) {
						await p.locator('main').evaluate((main) => main.scrollTo(0, main.scrollHeight));
						const bar = (await actions.boundingBox())!;
						const end = (await article.boundingBox())!;
						expect(end.y + end.height).toBeLessThanOrEqual(bar.y);
						await p.getByRole('button', { name: 'Open navigation' }).click();
						await expect(p.getByRole('dialog', { name: 'Navigation menu' })).toBeVisible();
						const barOnTop = await p.evaluate(
							([x, y]) =>
								document.elementFromPoint(x, y)?.closest('[data-testid="kb-mobile-actions"]') !=
								null,
							[bar.x + bar.width / 2, bar.y + bar.height / 2]
						);
						expect(barOnTop).toBe(false);
						await capture(p, testInfo, `navigation-${size}`);
						await p.getByRole('button', { name: 'Close menu' }).click();
						await expectChatAbove(p, testInfo, actions, `chat-reader-${size}`);
					} else {
						await expect(actions).toBeHidden();
						await contents.getByRole('link', { name: 'Part 5', exact: true }).click();
						await expect(p).toHaveURL(/#kb-/);
						await expect(
							contents.getByRole('link', { name: 'Part 5', exact: true })
						).toHaveAttribute('aria-current', 'location');
					}

					// Editor with a rendered preview.
					await p.goto(`${page.path}/edit`);
					await expect(p.getByRole('group', { name: 'Formatting' })).toBeVisible();
					await settleAs('editor');
					await p.getByRole('button', { name: 'Preview' }).click();
					await expect(p.getByTestId('kb-preview')).toBeVisible();
					await settleAs('preview');

					// History with the confirmation dialog open.
					await p.goto(`${page.path}/history`);
					await settleAs('history');
					const deleteButton = p.getByRole('button', { name: 'Delete page' });
					await expect(async () => {
						if (!(await deleteButton.isVisible())) {
							await p.locator('summary', { hasText: 'Actions' }).click();
						}
						await expect(deleteButton).toBeVisible({ timeout: 500 });
					}).toPass();
					await deleteButton.click();
					const dialog = p.getByRole('dialog', { name: 'Delete page' });
					await expect(dialog).toBeVisible();
					const box = (await dialog.boundingBox())!;
					expect(box.x).toBeGreaterThanOrEqual(0);
					expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
					await settleAs('delete');
					await p.keyboard.press('Escape');
					await expect(dialog).toBeHidden();
				} finally {
					await context.close();
				}
			}
		} finally {
			await dbAdmin.from('preferences').upsert(priorAi, { onConflict: 'name' });
			await cleanup(dbAdmin, tracked);
		}
	});

	test('conflict review, deleted pages, suggestions, and long tag lists fit both screens', async ({
		browser,
		dbAdmin
	}, testInfo) => {
		const tracked: Tracked = { users: [], pageIds: [] };
		try {
			const manager = await createStaffUser(dbAdmin, tracked, 'evidence', [
				'knowledge.read',
				'knowledge.write',
				'knowledge.manage',
				'admin.read',
				'patient.read'
			]);
			const word = uniqueWord();
			// The most tags a page may have, half of them at the longest allowed length.
			// Seeding skips the app's tag sorting, and the database only accepts sorted tags.
			const tags = Array.from({ length: 12 }, (_, index) => {
				const tag = `${word}-${index}`;
				return index % 2 === 0 ? tag : tag.padEnd(40, 'x');
			}).sort();
			const tagged = await seedPage(dbAdmin, tracked, manager, {
				title: `Tagged guide ${word}`,
				body: workflowBody(),
				tags
			});
			const removed = await seedPage(dbAdmin, tracked, manager, {
				title: `Removed guide ${word}`,
				body: workflowBody()
			});
			await deletePage(dbAdmin, manager, removed);
			let contested = await seedPage(dbAdmin, tracked, manager, {
				title: `Contested guide ${word}`,
				body: workflowBody()
			});

			for (const [size, viewport] of [
				['1440', DESKTOP],
				['390', MOBILE]
			] as const) {
				const context = await browser.newContext({ viewport });
				try {
					const p = await context.newPage();
					const settleAs = (name: string) => settle(p, testInfo, `${name}-${size}`);
					await signInAs(p, manager);

					await p.goto('/knowledge/history');
					await expect(p.getByRole('link', { name: removed.title })).toBeVisible();
					await settleAs('deleted-pages');

					await p.goto(tagged.path);
					await expect(
						p.getByRole('list', { name: 'Tags', exact: true }).getByRole('link')
					).toHaveCount(tags.length);
					await settleAs('many-tags');
					if (size === '390') {
						const contents = p.getByTestId('kb-toc-mobile');
						await contents.locator('summary').click();
						await expect(contents.getByRole('link', { name: 'Third step' })).toBeVisible();
						await contents.evaluate((element) => element.scrollIntoView());
						await settleAs('toc-open');
					}

					// Another save lands while this draft is open.
					const body = p.locator('textarea[name="body_markdown"]');
					await p.goto(`${contested.path}/edit`);
					await expect(p.getByRole('group', { name: 'Formatting' })).toBeVisible();
					contested = await editPage(
						dbAdmin,
						manager,
						contested,
						workflowBody({ ...BODY, appeal: `File the appeal in the portal (${size}).` })
					);
					await body.fill(workflowBody({ ...BODY, appeal: 'File the appeal by fax.' }));
					await p.getByRole('button', { name: 'Save changes' }).click();
					const review = p.getByTestId('kb-conflict-review');
					await expect(review).toContainText('Overlap 1 of 1');
					await review.evaluate((element) => element.scrollIntoView());
					await settleAs('conflict');

					// A fresh tab, because the draft above is still unsaved.
					const editor = await context.newPage();
					await editor.goto('/knowledge/new');
					await expect(editor.getByRole('group', { name: 'Formatting' })).toBeVisible();
					await editor.locator('textarea[name="body_markdown"]').fill(`See [[${tagged.title}`);
					const menu = editor.getByRole('listbox', { name: 'Knowledge Base page suggestions' });
					await expect(menu.getByRole('option', { name: tagged.title })).toBeInViewport();
					await settle(editor, testInfo, `suggestions-${size}`);
				} finally {
					await context.close();
				}
			}
		} finally {
			await cleanup(dbAdmin, tracked);
		}
	});
});
