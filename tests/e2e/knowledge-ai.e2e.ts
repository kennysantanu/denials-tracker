import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { buildApiMessages, type AiChatMessage } from '../../src/lib/ai/messages';
import { test, expect } from './fixtures';
import { runTestDbSql } from './dbSql';
import {
	startKnowledgeOpenAIStub,
	type KnowledgeOpenAIStub
} from './fixtures/knowledge-openai-stub';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TempStaffUser {
	userId: string;
	roleId: number;
	email: string;
	password: string;
}

interface ParsedSseEvent {
	event: string;
	data: Record<string, unknown>;
}

function parseSse(body: string): ParsedSseEvent[] {
	const events: ParsedSseEvent[] = [];
	for (const block of body.split('\n\n')) {
		if (!block.trim()) continue;
		const evMatch = block.match(/^event: (.+)$/m);
		const dataMatch = block.match(/^data: (.+)$/m);
		if (!evMatch || !dataMatch) continue;
		try {
			events.push({ event: evMatch[1], data: JSON.parse(dataMatch[1]) });
		} catch {
			// skip non-JSON
		}
	}
	return events;
}

async function createStaffUser(
	dbAdmin: SupabaseClient<Database>,
	label: string,
	permissions: string[]
): Promise<TempStaffUser> {
	const suffix = randomUUID();
	const { data: role, error: roleError } = await dbAdmin
		.from('roles')
		.insert({ role_name: `kb-ai-${label}-${suffix}` })
		.select('id')
		.single();
	if (roleError) throw roleError;

	if (permissions.length > 0) {
		const { error: rpError } = await dbAdmin
			.from('role_permissions')
			.insert(permissions.map((permission_key) => ({ role_id: role.id, permission_key })));
		if (rpError) throw rpError;
	}

	const email = `kb-ai-${label}-${suffix}@example.test`;
	const password = `KbAi!9-${randomUUID()}`;
	const { data: created, error: userError } = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true,
		user_metadata: { username: `kb-ai-${label}` }
	});
	if (userError) throw userError;

	const { error: assignError } = await dbAdmin.from('user_role_assignments').insert({
		user_id: created.user.id,
		role_id: role.id,
		reason: 'Synthetic knowledge AI e2e fixture'
	});
	if (assignError) throw assignError;

	return {
		userId: created.user.id,
		roleId: role.id,
		email,
		password
	};
}

async function signInAs(page: Page, creds: { email: string; password: string }) {
	await page.goto('/signin');
	await page.locator('input[name="email"]').fill(creds.email);
	await page.locator('input[name="password"]').fill(creds.password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await expect(page).toHaveURL(/\/(record|setting\/manage\/account)/);
}

async function postChatStream(
	request: APIRequestContext,
	body: Record<string, unknown>
): Promise<{ status: number; raw: string; events: ParsedSseEvent[] }> {
	const res = await request.post('/api/v1/ai/chat?stream=true', {
		headers: {
			'content-type': 'application/json',
			accept: 'text/event-stream'
		},
		data: body
	});
	const raw = await res.text();
	return { status: res.status(), raw, events: parseSse(raw) };
}

function purgeKnowledgePagesByIds(pageIds: string[]) {
	if (pageIds.length === 0) return;
	const uuidList = pageIds.map((id) => `'${id}'::uuid`).join(', ');
	const textList = pageIds.map((id) => `'${id}'`).join(', ');
	runTestDbSql(`
		DELETE FROM public.knowledge_sections WHERE page_id IN (${uuidList});
		DELETE FROM public.knowledge_import_sources WHERE page_id IN (${uuidList});
		DELETE FROM public.knowledge_aliases WHERE page_id IN (${uuidList});
		DELETE FROM public.knowledge_revisions WHERE page_id IN (${uuidList}) AND operation = 'restore';
		DELETE FROM public.knowledge_revisions WHERE page_id IN (${uuidList});
		DELETE FROM public.knowledge_pages WHERE id IN (${uuidList});
		DELETE FROM public.audit_log WHERE resource_type = 'knowledge_page' AND resource_id IN (${textList});
	`);
}

async function cleanupUsers(dbAdmin: SupabaseClient<Database>, users: TempStaffUser[]) {
	for (const user of users) {
		await dbAdmin.from('conversations').delete().eq('user_id', user.userId);
		await dbAdmin.from('chat_threads').delete().eq('user_id', user.userId);
		await dbAdmin.from('ai_interactions').delete().eq('user_id', user.userId);
		await dbAdmin.from('user_role_assignments').delete().eq('user_id', user.userId);
		await dbAdmin.auth.admin.deleteUser(user.userId);
		await dbAdmin.from('role_permissions').delete().eq('role_id', user.roleId);
		await dbAdmin.from('roles').delete().eq('id', user.roleId);
	}
}

test.describe('Knowledge Base AI tools, redaction, PHI guard, and replay', () => {
	test.describe.configure({ mode: 'serial' });

	let stub: KnowledgeOpenAIStub;

	test.beforeAll(async () => {
		stub = await startKnowledgeOpenAIStub();
	});

	test.afterAll(async () => {
		await stub.close();
	});

	test('streams search, exact read, write, redaction, empty/reused IDs, two-turn PHI rejection, reauth, and finalization', async ({
		browser,
		dbAdmin
	}) => {
		const createdUsers: TempStaffUser[] = [];
		const createdPageIds: string[] = [];
		const createdPatientIds: number[] = [];
		const runTag = `aie2e-${randomUUID().slice(0, 8)}`;

		// Capture prior AI preferences so we always restore them.
		const { data: priorPrefs } = await dbAdmin
			.from('preferences')
			.select('name, value, data_type')
			.in('name', ['ai_enabled', 'ai_base_url', 'ai_model_name']);

		try {
			await dbAdmin.from('preferences').upsert(
				[
					{ name: 'ai_enabled', data_type: 'boolean', value: 'true' },
					{ name: 'ai_base_url', data_type: 'string', value: stub.baseUrl },
					{ name: 'ai_model_name', data_type: 'string', value: 'stub-model-8k' }
				],
				{ onConflict: 'name' }
			);

			const aiWriter = await createStaffUser(dbAdmin, 'writer', [
				'dashboard.read',
				'patient.read',
				'denial.read',
				'ai.chat',
				'ai.query_denials',
				'knowledge.read',
				'knowledge.write'
			]);
			createdUsers.push(aiWriter);

			// Seed a synthetic patient + denial for two-turn PHI tests.
			const uniqueLast = `Synthetic-${randomUUID().slice(0, 8)}`;
			const { data: patient, error: patErr } = await dbAdmin
				.from('patients')
				.insert({
					first_name: 'Elena',
					last_name: uniqueLast,
					date_of_birth: '1984-07-09'
				})
				.select()
				.single();
			if (patErr) throw patErr;
			createdPatientIds.push(patient.id);

			const { data: denial, error: denErr } = await dbAdmin
				.from('denials')
				.insert({
					patient_id: patient.id,
					service_start_date: '2026-03-01',
					billed_amount: 420.0,
					paid_amount: 0,
					is_closed: false
				})
				.select()
				.single();
			if (denErr) throw denErr;

			const context = await browser.newContext();
			const page = await context.newPage();

			try {
				await signInAs(page, aiWriter);

				// 1. Streamed create via write_knowledge with EMPTY provider tool-call ID
				//    plus redaction check, browser drawer persistence, and reload verification.
				stub.reset();
				const draftTitle = `Aetna Appeal SOP ${runTag}`;
				const draftSecretBody = `# ${draftTitle}\n\n## Filing deadlines\n\nSubmit within 180 days using UNIQUE_DRAFT_MARKER_${runTag}.`;
				stub.enqueue(
					{
						kind: 'tool_calls',
						calls: [
							{
								id: '',
								name: 'write_knowledge',
								arguments: {
									operation: 'create',
									title: draftTitle,
									body_markdown: draftSecretBody,
									tags: ['aetna', runTag]
								}
							}
						]
					},
					{
						kind: 'text',
						content: `Created ${draftTitle} in the Knowledge Base.`
					}
				);

				await page.goto('/knowledge');
				await page.getByRole('button', { name: 'AI Chat', exact: true }).click();
				const chatInput = page.locator('#ai-chat-dialog textarea');
				await chatInput.fill('Create the Aetna Appeal SOP page.');
				await chatInput.press('Enter');

				await expect(page.getByText('Knowledge Base write committed')).toBeVisible({
					timeout: 15_000
				});
				const committedLink = page.locator('#ai-chat-dialog a', { hasText: draftTitle });
				await expect(committedLink).toBeVisible();
				const canonicalPath = await committedLink.getAttribute('href');
				expect(canonicalPath).toMatch(/^\/knowledge\/aetna-appeal-sop-/);

				// Verify normalized non-empty UUID across model round trip (stub request #2).
				expect(stub.requests).toHaveLength(2);
				const round2Assistant = stub.requests[1].messages.find(
					(m) => m.role === 'assistant' && Array.isArray(m.tool_calls)
				) as { tool_calls?: Array<{ id: string }> } | undefined;
				const normalizedId = round2Assistant?.tool_calls?.[0]?.id ?? '';
				expect(normalizedId).toMatch(UUID_RE);
				const round2Tool = stub.requests[1].messages.find(
					(m) => m.role === 'tool' && m.tool_call_id === normalizedId
				);
				expect(round2Tool).toBeDefined();

				// Verify stored conversation row redacted raw draft body and kept normalized ID.
				const { data: convRows } = await dbAdmin
					.from('conversations')
					.select('role, tool_name, tool_call_id, tool_args, content, tool_result')
					.eq('user_id', aiWriter.userId)
					.eq('role', 'tool');
				const writeConv = convRows?.find((r) => r.tool_name === 'write_knowledge');
				expect(writeConv?.tool_call_id).toBe(normalizedId);
				expect(JSON.stringify(writeConv)).not.toContain(`UNIQUE_DRAFT_MARKER_${runTag}`);
				const createdReceipt = JSON.parse(writeConv!.content);
				createdPageIds.push(createdReceipt.page_id);

				// Reload the page, reopen the drawer, and verify the receipt still displays!
				await page.reload();
				await page.getByRole('button', { name: 'AI Chat', exact: true }).click();
				await expect(page.getByText('Knowledge Base write committed')).toBeVisible({
					timeout: 15_000
				});
				await expect(page.locator('#ai-chat-dialog a', { hasText: draftTitle })).toBeVisible();

				// Verify metadata-only ai_interactions row with NULL summaries.
				const { data: writeInteractions } = await dbAdmin
					.from('ai_interactions')
					.select('interaction_type, tool_name, prompt_summary, response_summary')
					.eq('user_id', aiWriter.userId)
					.eq('interaction_type', 'knowledge_write_tool');
				expect(writeInteractions?.length).toBe(1);
				expect(writeInteractions?.[0]).toEqual({
					interaction_type: 'knowledge_write_tool',
					tool_name: 'write_knowledge',
					prompt_summary: null,
					response_summary: null
				});

				// 2. Streamed search_knowledge (query mode) + exact read + replace + redaction.
				stub.reset();
				const slug = createdReceipt.slug as string;
				const updatedAtToken = createdReceipt.updated_at as string;
				const updatedBody = `# ${draftTitle}\n\n## Filing deadlines\n\nSubmit within 180 days. Updated SOP marker REPLACE_${runTag}.`;
				stub.enqueue(
					{
						kind: 'tool_calls',
						calls: [
							{
								id: 'call_0',
								name: 'search_knowledge',
								arguments: { query: `Filing deadlines ${runTag}`, limit: 4 }
							}
						]
					},
					{
						kind: 'tool_calls',
						calls: [
							{
								id: 'call_0',
								name: 'search_knowledge',
								arguments: { page_slug: slug }
							}
						]
					},
					{
						kind: 'tool_calls',
						calls: [
							{
								id: 'call_0',
								name: 'write_knowledge',
								arguments: {
									operation: 'replace',
									slug,
									title: draftTitle,
									body_markdown: updatedBody,
									tags: ['aetna', runTag],
									expected_updated_at: updatedAtToken
								}
							}
						]
					},
					{ kind: 'text', content: 'Updated the page.' }
				);

				const replaceStream = await postChatStream(page.request, {
					messages: [{ role: 'user', content: 'Read and update Aetna Appeal SOP' }],
					context: { route: '/knowledge' }
				});
				expect(replaceStream.status).toBe(200);
				// Raw replacement draft must NEVER appear anywhere in SSE.
				expect(replaceStream.raw).not.toContain(`REPLACE_${runTag}`);

				// Reused 'call_0' across rounds produced distinct normalized IDs.
				const startEvents = replaceStream.events.filter((e) => e.event === 'tool_call_start');
				const resultEvents = replaceStream.events.filter((e) => e.event === 'tool_call_result');
				const startIds = startEvents.map((e) => String(e.data.id));
				expect(startIds).toHaveLength(3);
				expect(new Set(startIds).size).toBe(3);
				expect(resultEvents).toHaveLength(3);

				// Round 0: query search returns normal search mode payload (snippets may include marker).
				expect(startEvents[0].data.name).toBe('search_knowledge');
				expect(resultEvents[0].data.id).toBe(startIds[0]);
				expect(JSON.parse(String(resultEvents[0].data.result))).toMatchObject({
					mode: 'search'
				});

				// Round 1: exact read (page_slug) tool_call_result must redact raw page body.
				expect(startEvents[1].data.name).toBe('search_knowledge');
				expect(JSON.parse(String(startEvents[1].data.args))).toEqual({ page_slug: slug });
				expect(resultEvents[1].data.id).toBe(startIds[1]);
				const exactReadResultRaw = String(resultEvents[1].data.result);
				expect(exactReadResultRaw).not.toContain(`UNIQUE_DRAFT_MARKER_${runTag}`);
				expect(exactReadResultRaw).not.toContain('body_markdown');
				expect(JSON.parse(exactReadResultRaw)).toMatchObject({
					mode: 'exact_read',
					redacted: true,
					available: true,
					page: {
						id: createdReceipt.page_id,
						slug,
						path: `/knowledge/${slug}`
					}
				});

				// Round 2: write_knowledge tool_call_start args must redact body/draft and result must be a safe receipt.
				expect(startEvents[2].data.name).toBe('write_knowledge');
				const writeStartArgsRaw = String(startEvents[2].data.args);
				expect(writeStartArgsRaw).not.toContain(`REPLACE_${runTag}`);
				expect(writeStartArgsRaw).not.toContain('body_markdown');
				expect(JSON.parse(writeStartArgsRaw)).toEqual({
					redacted: true,
					operation: 'replace',
					slug
				});
				expect(resultEvents[2].data.id).toBe(startIds[2]);
				const writeResultRaw = String(resultEvents[2].data.result);
				expect(writeResultRaw).not.toContain(`REPLACE_${runTag}`);
				expect(writeResultRaw).not.toContain('body_markdown');
				expect(JSON.parse(writeResultRaw)).toMatchObject({
					status: 'committed',
					operation: 'update',
					page_id: createdReceipt.page_id,
					revision_no: 2,
					slug,
					path: `/knowledge/${slug}`
				});

				// SSE done event toolCalls log must also keep round 1 exact read and round 2 write redacted.
				const doneEvent = replaceStream.events.find((e) => e.event === 'done');
				const doneToolCalls = (doneEvent?.data.toolCalls ?? []) as Array<{
					id: string;
					name: string;
					args?: Record<string, unknown>;
					argsText?: string;
					result: string;
				}>;
				expect(doneToolCalls).toHaveLength(3);
				expect(doneToolCalls[1].result).not.toContain(`UNIQUE_DRAFT_MARKER_${runTag}`);
				expect(doneToolCalls[1].result).not.toContain('body_markdown');
				expect(JSON.parse(doneToolCalls[1].result)).toMatchObject({
					mode: 'exact_read',
					redacted: true,
					available: true
				});
				expect(JSON.stringify(doneToolCalls[2])).not.toContain(`REPLACE_${runTag}`);
				expect(JSON.stringify(doneToolCalls[2])).not.toContain('body_markdown');
				expect(doneToolCalls[2].args).toEqual({
					redacted: true,
					operation: 'replace',
					slug
				});
				expect(JSON.parse(doneToolCalls[2].result)).toMatchObject({
					status: 'committed',
					operation: 'update',
					page_id: createdReceipt.page_id,
					revision_no: 2,
					slug,
					path: `/knowledge/${slug}`
				});

				// Verify revision 2 exists with source='ai' and actor_ref=aiWriter.userId.
				const { data: revisions } = await dbAdmin
					.from('knowledge_revisions')
					.select('revision_no, operation, source, actor_ref')
					.eq('page_id', createdReceipt.page_id)
					.order('revision_no', { ascending: true });
				expect(revisions?.map((r) => [r.revision_no, r.operation, r.source])).toEqual([
					[1, 'create', 'ai'],
					[2, 'update', 'ai']
				]);

				// 3. Two-turn PHI rejection:
				//    Turn 1 looks up patient & denial; Turn 2 submits via buildApiMessages with
				//    enough filler to force summarization to drop turn 1 tool results from model input.
				stub.reset();
				stub.enqueue(
					{
						kind: 'tool_calls',
						calls: [
							{ id: 't1_pat', name: 'search_patients', arguments: { name: uniqueLast } },
							{ id: 't1_den_list', name: 'search_denials', arguments: { patient_id: patient.id } },
							{ id: 't1_den_det', name: 'search_denials', arguments: { denial_id: denial.id } }
						]
					},
					{ kind: 'text', content: 'Found patient and denial details.' }
				);
				const turn1 = await postChatStream(page.request, {
					messages: [{ role: 'user', content: `Check ${uniqueLast}` }],
					context: { route: '/dashboard' }
				});
				expect(turn1.status).toBe(200);
				const turn1ToolResults = turn1.events.filter((e) => e.event === 'tool_call_result');
				expect(turn1ToolResults).toHaveLength(3);

				// Build a long history using the real buildApiMessages serializer so
				// prepareLongThreadMessages summarizes and drops turn 1 tool results.
				const chatHistory: AiChatMessage[] = [
					{
						id: randomUUID(),
						role: 'user',
						content: `Check ${uniqueLast}`,
						createdAt: '2026-12-30T10:00:00.000Z'
					},
					...turn1ToolResults.map((ev) => ({
						id: randomUUID(),
						role: 'tool' as const,
						toolName: String(ev.data.name),
						toolCallId: String(ev.data.id),
						content: String(ev.data.result),
						round: 0,
						createdAt: '2026-12-30T10:00:01.000Z'
					})),
					{
						id: randomUUID(),
						role: 'assistant',
						content: 'Found patient and denial details.',
						toolCalls: turn1.events
							.filter((e) => e.event === 'tool_call_start')
							.map((ev) => ({
								id: String(ev.data.id),
								name: String(ev.data.name),
								args: String(ev.data.args ?? '{}')
							})),
						createdAt: '2026-12-30T10:00:02.000Z'
					},
					...Array.from({ length: 32 }, (_, idx) => ({
						id: randomUUID(),
						role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
						content: `Follow-up discussion turn ${idx}`,
						createdAt: '2026-12-30T10:01:00.000Z'
					})),
					{
						id: randomUUID(),
						role: 'user',
						content: 'Save an appeal checklist page.'
					} as AiChatMessage
				];

				const serializedTurn2Messages = buildApiMessages(chatHistory);
				stub.reset();
				stub.enqueue(
					{
						kind: 'tool_calls',
						calls: [
							{
								id: 't2_phi_write',
								name: 'write_knowledge',
								arguments: {
									operation: 'create',
									title: `Checklist ${runTag}`,
									body_markdown: `Use steps observed for Elena ${uniqueLast}.`,
									tags: ['appeals']
								}
							}
						]
					},
					{ kind: 'text', content: 'Write was blocked due to patient identifier.' }
				);

				const turn2Phi = await postChatStream(page.request, {
					messages: serializedTurn2Messages,
					context: { route: '/knowledge' }
				});
				expect(turn2Phi.status).toBe(200);
				// Confirm summarization dropped turn-1 tool messages from model input.
				expect(
					stub.requests[0].messages.some((m) => m.role === 'tool' && m.tool_call_id === 't1_pat')
				).toBe(false);
				const phiResult = turn2Phi.events.find(
					(e) => e.event === 'tool_call_result' && e.data.name === 'write_knowledge'
				);
				expect(JSON.parse(String(phiResult?.data.result))).toMatchObject({
					status: 'error',
					error: 'turn_identifier_match'
				});
				// Zero new pages or revisions created for that draft.
				const { data: phiPages } = await dbAdmin
					.from('knowledge_pages')
					.select('id')
					.eq('title', `Checklist ${runTag}`);
				expect(phiPages).toHaveLength(0);

				// 4. Two-turn PHI rejection with NO tool call in turn 1 (via contextSnapshots).
				stub.reset();
				stub.enqueue(
					{
						kind: 'tool_calls',
						calls: [
							{
								id: 't2_snap_write',
								name: 'write_knowledge',
								arguments: {
									operation: 'create',
									title: `Snapshot Guard ${runTag}`,
									body_markdown: `Refer to Elena ${uniqueLast} timeline.`,
									tags: ['appeals']
								}
							}
						]
					},
					{ kind: 'text', content: 'Blocked.' }
				);

				const snapPhi = await postChatStream(page.request, {
					messages: [{ role: 'user', content: 'Save a general timeline page.' }],
					context: { route: '/knowledge' },
					contextSnapshots: [
						{
							patientId: patient.id,
							pageData: {
								patient: {
									id: patient.id,
									first_name: 'Elena',
									last_name: uniqueLast,
									date_of_birth: '1984-07-09'
								}
							}
						}
					]
				});
				expect(snapPhi.status).toBe(200);
				// contextSnapshots never reached the model.
				expect(JSON.stringify(stub.requests[0].messages)).not.toContain(uniqueLast);
				const snapResult = snapPhi.events.find(
					(e) => e.event === 'tool_call_result' && e.data.name === 'write_knowledge'
				);
				expect(JSON.parse(String(snapResult?.data.result))).toMatchObject({
					status: 'error',
					error: 'turn_identifier_match'
				});

				// 5. Context-limit failure after commit MUST NOT replay with summarized context.
				stub.reset();
				const noReplayTitle = `No Replay ${runTag}`;
				stub.enqueue(
					{
						kind: 'tool_calls',
						calls: [
							{
								id: 'commit_then_ctx_err',
								name: 'write_knowledge',
								arguments: {
									operation: 'create',
									title: noReplayTitle,
									body_markdown: '# No Replay\n\nOperational guidance only.',
									tags: ['ops']
								}
							}
						]
					},
					{
						kind: 'http_error',
						status: 400,
						message: 'maximum context length exceeded'
					}
				);

				const ctxErrStream = await postChatStream(page.request, {
					messages: [{ role: 'user', content: 'Save No Replay page' }],
					context: { route: '/knowledge' }
				});
				expect(ctxErrStream.status).toBe(200);
				expect(stub.requests).toHaveLength(2); // No third retry request!
				const { data: noReplayPages } = await dbAdmin
					.from('knowledge_pages')
					.select('id')
					.eq('title', noReplayTitle);
				expect(noReplayPages).toHaveLength(1);
				createdPageIds.push(noReplayPages![0].id);

				// 6. Returned ai_interactions insert error does not roll back committed KB write.
				const faultTrigger = `e2e_kb_ai_int_fail_${randomUUID().slice(0, 8).replace(/-/g, '')}`;
				runTestDbSql(`
					CREATE OR REPLACE FUNCTION public.${faultTrigger}_fn()
					RETURNS trigger LANGUAGE plpgsql AS $$
					BEGIN
						IF NEW.user_id = '${aiWriter.userId}'::uuid THEN
							RAISE EXCEPTION 'simulated ai_interactions insert failure' USING ERRCODE = 'P0001';
						END IF;
						RETURN NEW;
					END;
					$$;
					CREATE TRIGGER ${faultTrigger}
					BEFORE INSERT ON public.ai_interactions
					FOR EACH ROW EXECUTE FUNCTION public.${faultTrigger}_fn();
				`);
				try {
					stub.reset();
					const faultTitle = `Audit Survives ${runTag}`;
					stub.enqueue(
						{
							kind: 'tool_calls',
							calls: [
								{
									id: 'commit_with_int_err',
									name: 'write_knowledge',
									arguments: {
										operation: 'create',
										title: faultTitle,
										body_markdown: '# Audit Survives\n\nOperational guidance only.',
										tags: ['ops']
									}
								}
							]
						},
						{ kind: 'text', content: 'Created page even when interaction insert failed.' }
					);
					const faultStream = await postChatStream(page.request, {
						messages: [{ role: 'user', content: 'Create Audit Survives page' }],
						context: { route: '/knowledge' }
					});
					expect(faultStream.status).toBe(200);
					const { data: faultPages } = await dbAdmin
						.from('knowledge_pages')
						.select('id')
						.eq('title', faultTitle);
					expect(faultPages).toHaveLength(1);
					createdPageIds.push(faultPages![0].id);
				} finally {
					runTestDbSql(`
						DROP TRIGGER IF EXISTS ${faultTrigger} ON public.ai_interactions;
						DROP FUNCTION IF EXISTS public.${faultTrigger}_fn();
					`);
				}

				// 7. Reauthorization: revoking knowledge.write blocks write_knowledge mid-session.
				await dbAdmin
					.from('role_permissions')
					.delete()
					.eq('role_id', aiWriter.roleId)
					.eq('permission_key', 'knowledge.write');

				stub.reset();
				stub.enqueue(
					{
						kind: 'tool_calls',
						calls: [
							{
								id: 'revoked_write',
								name: 'write_knowledge',
								arguments: {
									operation: 'create',
									title: `Should Fail ${runTag}`,
									body_markdown: '# Should Fail\n\nBody.',
									tags: []
								}
							}
						]
					},
					{ kind: 'text', content: 'Not authorized.' }
				);
				const revokedStream = await postChatStream(page.request, {
					messages: [{ role: 'user', content: 'Try writing after revoke' }],
					context: { route: '/knowledge' }
				});
				expect(revokedStream.status).toBe(200);
				// Tool was not even exposed in allowedTools after revoke!
				const exposedNames = (stub.requests[0].tools ?? []).map((t) => t.function?.name);
				expect(exposedNames).not.toContain('write_knowledge');
				expect(exposedNames).toContain('search_knowledge');
				const revokedRes = revokedStream.events.find(
					(e) => e.event === 'tool_call_result' && e.data.name === 'write_knowledge'
				);
				expect(JSON.parse(String(revokedRes?.data.result))).toMatchObject({
					status: 'error',
					error: 'forbidden'
				});
			} finally {
				await context.close();
			}
		} finally {
			if (priorPrefs && priorPrefs.length > 0) {
				await dbAdmin.from('preferences').upsert(priorPrefs, { onConflict: 'name' });
			}
			purgeKnowledgePagesByIds(createdPageIds);
			for (const pid of createdPatientIds) {
				await dbAdmin.from('patients').delete().eq('id', pid);
			}
			await cleanupUsers(dbAdmin, createdUsers);
		}
	});
});
