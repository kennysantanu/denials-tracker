import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { test, expect } from './fixtures';
import { runTestDbSql } from './dbSql';

interface TempStaffUser {
	userId: string;
	roleId: number;
	email: string;
	password: string;
}

async function createStaffUser(
	dbAdmin: SupabaseClient<Database>,
	label: string,
	permissions: string[]
): Promise<TempStaffUser> {
	const suffix = randomUUID();
	const { data: role, error: roleError } = await dbAdmin
		.from('roles')
		.insert({ role_name: `kb-ui-${label}-${suffix}` })
		.select('id')
		.single();
	if (roleError) throw roleError;

	if (permissions.length > 0) {
		const { error: rpError } = await dbAdmin
			.from('role_permissions')
			.insert(permissions.map((permission_key) => ({ role_id: role.id, permission_key })));
		if (rpError) throw rpError;
	}

	const email = `kb-ui-${label}-${suffix}@example.test`;
	const password = `KbUi!9-${randomUUID()}`;
	const { data: created, error: userError } = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true,
		user_metadata: { username: `kb-ui-${label}` }
	});
	if (userError) throw userError;

	const { error: assignError } = await dbAdmin.from('user_role_assignments').insert({
		user_id: created.user.id,
		role_id: role.id,
		reason: 'Synthetic knowledge UI e2e fixture'
	});
	if (assignError) throw assignError;

	return {
		userId: created.user.id,
		roleId: role.id,
		email,
		password
	};
}

async function cleanupStaffUsers(
	dbAdmin: SupabaseClient<Database>,
	users: TempStaffUser[]
) {
	for (const user of users) {
		await dbAdmin.from('user_role_assignments').delete().eq('user_id', user.userId);
		await dbAdmin.auth.admin.deleteUser(user.userId);
		await dbAdmin.from('role_permissions').delete().eq('role_id', user.roleId);
		await dbAdmin.from('roles').delete().eq('id', user.roleId);
	}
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

async function signInAs(
	page: import('@playwright/test').Page,
	creds: { email: string; password: string }
) {
	await page.goto('/signin');
	await page.locator('input[name="email"]').fill(creds.email);
	await page.locator('input[name="password"]').fill(creds.password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await expect(page).toHaveURL(/\/(record|setting\/manage\/account)/);
}

test.describe('Knowledge Base staff UI, JSON API, and note links', () => {
	test('nav visibility, locked copy, no-store headers, JS-disabled preview/save, renames, reserved titles, conflicts, and recovery', async ({
		browser,
		dbAdmin
	}) => {
		const createdUsers: TempStaffUser[] = [];
		const createdPageIds: string[] = [];
		const tagPrefix = `e2e-${randomUUID().slice(0, 8)}`;

		try {
			const writer = await createStaffUser(dbAdmin, 'writer', [
				'knowledge.read',
				'knowledge.write',
				'patient.read'
			]);
			const manager = await createStaffUser(dbAdmin, 'manager', [
				'knowledge.read',
				'knowledge.write',
				'knowledge.manage',
				'admin.read',
				'patient.read'
			]);
			const noKbUser = await createStaffUser(dbAdmin, 'nokb', ['patient.read']);
			createdUsers.push(writer, manager, noKbUser);

			// 1. Unauthorized user does not see Knowledge nav and receives 403 on /knowledge
			const deniedCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
			try {
				const p = await deniedCtx.newPage();
				await signInAs(p, noKbUser);
				await expect(p.getByRole('link', { name: 'Knowledge', exact: true })).toHaveCount(0);
				const kbRes = await p.goto('/knowledge');
				expect(kbRes?.status()).toBe(403);
			} finally {
				await deniedCtx.close();
			}

			// 2. JS-disabled browser: native preview (no mutation) + native save + Cache-Control: no-store
			const noJsCtx = await browser.newContext({
				javaScriptEnabled: false,
				viewport: { width: 1440, height: 900 }
			});
			const originalTitle = `Aetna Appeals ${tagPrefix}`;
			const renamedTitle = `Aetna Appeals Revised ${tagPrefix}`;
			let firstPageId = '';
			let firstSlug = '';
			let renamedSlug = '';

			try {
				const p = await noJsCtx.newPage();
				await signInAs(p, writer);

				const listRes = await p.goto('/knowledge');
				expect(listRes?.status()).toBe(200);
				expect(listRes?.headers()['cache-control']).toBe('no-store');
				await expect(p.getByRole('heading', { name: 'Knowledge Base' })).toBeVisible();
				await expect(
					p.getByText('Clinic workflows, procedures, and reference — searchable by you and the AI.')
				).toBeVisible();

				const newRes = await p.goto('/knowledge/new');
				expect(newRes?.status()).toBe(200);
				expect(newRes?.headers()['cache-control']).toBe('no-store');

				await p.locator('input[name="title"]').fill(originalTitle);
				await p.locator('input[name="tags"]').fill(`Aetna, ${tagPrefix}`);
				await p
					.locator('textarea[name="body_markdown"]')
					.fill('## Filing deadlines\n\nSubmit CO-197 appeals within 180 days.');

				// Native preview does not create a page row
				await p.getByRole('button', { name: 'Preview' }).click();
				await expect(p.getByTestId('kb-preview')).toContainText('Submit CO-197 appeals within 180 days.');

				const { data: beforeSave } = await dbAdmin
					.from('knowledge_pages')
					.select('id')
					.eq('title', originalTitle);
				expect(beforeSave ?? []).toHaveLength(0);

				// Native save redirects 303 to canonical page
				await p.getByRole('button', { name: 'Create page' }).click();
				await expect(p).toHaveURL(/\/knowledge\/aetna-appeals-/);
				firstSlug = new URL(p.url()).pathname.replace('/knowledge/', '');

				const { data: savedRow } = await dbAdmin
					.from('knowledge_pages')
					.select('id, updated_at, slug')
					.eq('slug', firstSlug)
					.single();
				expect(savedRow).toBeTruthy();
				firstPageId = savedRow!.id;
				createdPageIds.push(firstPageId);

				// Verify tag index and search anchor
				const tagsRes = await p.goto('/knowledge/tags');
				expect(tagsRes?.headers()['cache-control']).toBe('no-store');
				await expect(p.getByRole('link', { name: new RegExp(tagPrefix) })).toBeVisible();

				await p.goto(`/knowledge?q=CO-197&tag=${encodeURIComponent(tagPrefix)}`);
				await expect(p.locator(`a[href^="/knowledge/${firstSlug}#kb-"]`).first()).toBeVisible();
			} finally {
				await noJsCtx.close();
			}

			// 3. Rename, historical slug redirect, title_reserved for active historical claim, owner reclaim, and stale draft conflict
			const writerCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
			try {
				const p = await writerCtx.newPage();
				// Rejected drafts are abandoned below, which asks before leaving the editor
				p.on('dialog', (dialog) => dialog.accept());
				await signInAs(p, writer);

				// Mobile nav shows Knowledge inside drawer
				await p.getByRole('button', { name: 'Open navigation' }).click();
				await expect(p.getByRole('link', { name: 'Knowledge', exact: true })).toBeVisible();
				await p.getByRole('button', { name: 'Close menu' }).click();

				// Open two edit tabs to test stale-draft conflict
				const pStale = await writerCtx.newPage();
				await pStale.goto(`/knowledge/${firstSlug}/edit`);

				const editRes = await p.goto(`/knowledge/${firstSlug}/edit`);
				expect(editRes?.headers()['cache-control']).toBe('no-store');
				await p.locator('input[name="title"]').fill(renamedTitle);
				await p
					.locator('textarea[name="body_markdown"]')
					.fill('## Filing deadlines\n\nUpdated appeal deadline guidance.');
				await p.getByRole('button', { name: 'Save changes' }).click();
				await expect(p).toHaveURL(/\/knowledge\/aetna-appeals-revised-/);
				renamedSlug = new URL(p.url()).pathname.replace('/knowledge/', '');

				// Historical slug redirects to canonical slug
				await p.goto(`/knowledge/${firstSlug}`);
				await expect(p).toHaveURL(`/knowledge/${renamedSlug}`);

				// Stale tab receives 409 version_conflict and preserves draft
				await pStale.locator('textarea[name="body_markdown"]').fill('Stale draft text kept.');
				await pStale.getByRole('button', { name: 'Save changes' }).click();
				await expect(pStale.getByTestId('kb-version-conflict')).toBeVisible();
				await expect(pStale.locator('textarea[name="body_markdown"]')).toHaveValue(
					'Stale draft text kept.'
				);
				await pStale.close();

				// Another page cannot claim the active historical title (generic message only)
				await p.goto('/knowledge/new');
				await p.locator('input[name="title"]').fill(originalTitle);
				await p.locator('textarea[name="body_markdown"]').fill('Attempting reserved title.');
				await p.getByRole('button', { name: 'Create page' }).click();
				await expect(p.getByTestId('kb-form-error')).toContainText(
					'This title is reserved. Choose another title or contact a Knowledge Base administrator.'
				);

				// Owner can reclaim its own historical title
				await p.goto(`/knowledge/${renamedSlug}/edit`);
				await p.locator('input[name="title"]').fill(originalTitle);
				await p.getByRole('button', { name: 'Save changes' }).click();
				await expect(p).toHaveURL(`/knowledge/${firstSlug}`);

				// Writer without knowledge.manage cannot access recovery routes
				const histDenied = await p.goto(`/knowledge/${firstSlug}/history`);
				expect(histDenied?.status()).toBe(403);
				const delListDenied = await p.goto('/knowledge/history');
				expect(delListDenied?.status()).toBe(403);
			} finally {
				await writerCtx.close();
			}

			// 4. Recovery admin: delete, deleted-pages list, reserved title on deleted owner, snapshot inspect, restore
			const mgrCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
			try {
				const p = await mgrCtx.newPage();
				p.on('dialog', (dialog) => dialog.accept());
				await signInAs(p, manager);

				const histRes = await p.goto(`/knowledge/${firstSlug}/history`);
				expect(histRes?.status()).toBe(200);
				expect(histRes?.headers()['cache-control']).toBe('no-store');

				// Deleting requires typing the page title in the confirmation dialog
				const deleteButton = p.getByRole('button', { name: 'Delete page' });
				await expect(async () => {
					if (!(await deleteButton.isVisible())) {
						await p.locator('summary', { hasText: 'Actions' }).click();
					}
					await expect(deleteButton).toBeVisible({ timeout: 500 });
				}).toPass();
				await deleteButton.click();
				const deleteDialog = p.getByRole('dialog', { name: 'Delete page' });
				await deleteDialog.locator('input[name="confirm_title"]').fill(originalTitle);
				await deleteDialog.getByRole('button', { name: 'Delete this page' }).click();
				await expect(p.getByTestId('kb-deleted-banner')).toBeVisible();

				// Deleted owner still reserves title with generic message
				await p.goto('/knowledge/new');
				await p.locator('input[name="title"]').fill(originalTitle);
				await p.locator('textarea[name="body_markdown"]').fill('Should fail against deleted owner.');
				await p.getByRole('button', { name: 'Create page' }).click();
				await expect(p.getByTestId('kb-form-error')).toContainText(
					'This title is reserved. Choose another title or contact a Knowledge Base administrator.'
				);

				// Deleted page appears in /knowledge/history
				const delListRes = await p.goto('/knowledge/history');
				expect(delListRes?.status()).toBe(200);
				expect(delListRes?.headers()['cache-control']).toBe('no-store');
				await expect(p.getByRole('link', { name: originalTitle })).toBeVisible();

				await p.getByRole('link', { name: originalTitle }).click();
				await expect(p).toHaveURL(new RegExp(`/knowledge/${firstSlug}/history`));

				// Inspect a live snapshot and restore it
				await p.getByRole('link', { name: 'View snapshot' }).last().click();
				await expect(p.getByTestId('kb-selected-revision')).toBeVisible();
				await p.getByRole('button', { name: 'Restore this revision' }).click();
				await expect(p).toHaveURL(`/knowledge/${firstSlug}`);
			} finally {
				await mgrCtx.close();
			}

			// 5. JSON API session auth, Origin check, Content-Type 415, and password expiry redirect
			const apiCtx = await browser.newContext();
			try {
				const p = await apiCtx.newPage();
				await signInAs(p, writer);
				const origin = new URL(p.url()).origin;

				const getRes = await apiCtx.request.get(`/api/v1/knowledge/${renamedSlug}`);
				expect(getRes.status()).toBe(200);
				expect(getRes.headers()['cache-control']).toBe('private, no-store');
				const getBody = await getRes.json();
				expect(getBody.page.path).toBe(`/knowledge/${firstSlug}`);

				const badOrigin = await apiCtx.request.post('/api/v1/knowledge/suggestions', {
					headers: {
						'content-type': 'application/json',
						origin: 'http://evil.example'
					},
					data: { kind: 'title', prefix: '' }
				});
				expect(badOrigin.status()).toBe(403);

				const badFormOriginTitle = `Cross Origin Rejected ${tagPrefix}`;
				const badFormOrigin = await apiCtx.request.post('/knowledge/new?/save', {
					headers: {
						origin: 'http://evil.example'
					},
					form: {
						title: badFormOriginTitle,
						tags: tagPrefix,
						body_markdown: 'Should be rejected by native form Origin check.'
					}
				});
				expect(badFormOrigin.status()).toBe(403);
				const { data: badOriginRows, error: badOriginCheckErr } = await dbAdmin
					.from('knowledge_pages')
					.select('id')
					.eq('title', badFormOriginTitle);
				if (badOriginCheckErr) throw badOriginCheckErr;
				expect(badOriginRows ?? []).toHaveLength(0);

				const badMime = await apiCtx.request.post('/api/v1/knowledge', {
					headers: { 'content-type': 'text/plain', origin },
					data: 'not json'
				});
				expect(badMime.status()).toBe(415);

				const okSuggest = await apiCtx.request.post('/api/v1/knowledge/suggestions', {
					headers: { 'content-type': 'application/json', origin },
					data: { kind: 'title', prefix: 'Aetna' }
				});
				expect(okSuggest.status()).toBe(200);
				expect(okSuggest.headers()['cache-control']).toBe('private, no-store');

				// Expire writer's password and verify /knowledge redirects to account settings
				const expiredDate = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
				await dbAdmin
					.from('users')
					.update({ password_changed_at: expiredDate })
					.eq('id', writer.userId);

				await p.goto('/knowledge');
				await expect(p).toHaveURL(/\/setting\/manage\/account\?expired=1/);
			} finally {
				await apiCtx.close();
			}
		} finally {
			purgeKnowledgePagesByIds(createdPageIds);
			await cleanupStaffUsers(dbAdmin, createdUsers);
		}
	});

	test('resolves [[Title]] links across denial notes and authorization notes with rename safety and permission gating', async ({
		browser,
		dbAdmin,
		testPatient
	}) => {
		const createdUsers: TempStaffUser[] = [];
		const createdPageIds: string[] = [];
		let createdDenialId: number | null = null;
		let createdAuthId: number | null = null;
		let createdFacilityId: number | null = null;
		let createdInsuranceId: number | null = null;

		try {
			const readerWriter = await createStaffUser(dbAdmin, 'notelink', [
				'knowledge.read',
				'knowledge.write',
				'patient.read',
				'denial.read',
				'denial.create',
				'note.create',
				'authorization.read',
				'authorization.create',
				'insurance.read'
			]);
			const noKbReader = await createStaffUser(dbAdmin, 'notelink-nokb', [
				'patient.read',
				'denial.read',
				'authorization.read',
				'insurance.read'
			]);
			createdUsers.push(readerWriter, noKbReader);

			const titleA = `Appeal Guide ${randomUUID().slice(0, 8)}`;
			const titleB = `Appeal Guide Renamed ${randomUUID().slice(0, 8)}`;

			const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
			let canonicalSlug = '';

			try {
				const p = await ctx.newPage();
				await signInAs(p, readerWriter);
				const origin = new URL(p.url()).origin;

				// Create KB page via session API
				const createRes = await ctx.request.post('/api/v1/knowledge', {
					headers: { 'content-type': 'application/json', origin },
					data: { title: titleA, body_markdown: 'Follow this appeal guide.', tags: ['appeals'] }
				});
				expect(createRes.status()).toBe(201);
				const created = (await createRes.json()).page;
				createdPageIds.push(created.id);

				// Rename KB page so titleA becomes a historical alias
				const patchRes = await ctx.request.patch(`/api/v1/knowledge/${created.slug}`, {
					headers: { 'content-type': 'application/json', origin },
					data: {
						title: titleB,
						body_markdown: 'Updated appeal guide.',
						tags: ['appeals'],
						expected_updated_at: created.updated_at
					}
				});
				expect(patchRes.status()).toBe(200);
				canonicalSlug = (await patchRes.json()).page.slug;

				// Seed a patient denial note referencing the historical title [[titleA]]
				const { data: denial, error: denialErr } = await dbAdmin
					.from('denials')
					.insert({
						patient_id: testPatient.id,
						service_start_date: '2026-12-01'
					})
					.select('id')
					.single();
				if (denialErr) throw denialErr;
				createdDenialId = denial.id;

				const { error: noteErr } = await dbAdmin.from('notes').insert({
					denial_id: denial.id,
					note: `Follow [[${titleA}]] and [[Unresolved Guide]].`,
					created_by: readerWriter.userId
				});
				if (noteErr) throw noteErr;

				// Verify denial note links to canonical renamed slug while keeping author's label
				await p.goto(`/record/${testPatient.id}`);
				const noteLink = p.locator(`a.knowledge-link[href="/knowledge/${canonicalSlug}"]`);
				await expect(noteLink).toHaveText(titleA);
				await expect(p.getByText('[[Unresolved Guide]]')).toBeVisible();

				// Seed facility, insurance, and authorization with [[titleA]] in notes
				const { data: fac, error: facErr } = await dbAdmin
					.from('facilities')
					.insert({ name: `KB Fac ${randomUUID().slice(0, 8)}` })
					.select('id')
					.single();
				if (facErr) throw facErr;
				createdFacilityId = fac.id;

				const { data: ins, error: insErr } = await dbAdmin
					.from('insurances')
					.insert({ name: `KB Ins ${randomUUID().slice(0, 8)}` })
					.select('id')
					.single();
				if (insErr) throw insErr;
				createdInsuranceId = ins.id;

				const { data: authRow, error: authErr } = await dbAdmin
					.from('authorizations')
					.insert({
						patient_id: testPatient.id,
						facility_id: createdFacilityId,
						insurance_id: createdInsuranceId,
						notes: `Auth note linking [[${titleA}]].`
					})
					.select('id')
					.single();
				if (authErr) throw authErr;
				createdAuthId = authRow.id;

				await p.goto(`/authorizations/${createdAuthId}`);
				const authLink = p.locator(`a.knowledge-link[href="/knowledge/${canonicalSlug}"]`);
				await expect(authLink).toHaveText(titleA);
			} finally {
				await ctx.close();
			}

			// Unauthorized user (no knowledge.read) sees literal [[titleA]] on both patient record and authorization detail
			const noKbCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
			try {
				const p = await noKbCtx.newPage();
				await signInAs(p, noKbReader);

				await p.goto(`/record/${testPatient.id}`);
				await expect(p.locator('a.knowledge-link')).toHaveCount(0);
				await expect(p.getByText(`Follow [[${titleA}]]`)).toBeVisible();

				await p.goto(`/authorizations/${createdAuthId}`);
				await expect(p.locator('a.knowledge-link')).toHaveCount(0);
				await expect(p.getByText(`Auth note linking [[${titleA}]].`)).toBeVisible();
			} finally {
				await noKbCtx.close();
			}
		} finally {
			if (createdAuthId) {
				await dbAdmin.from('authorizations').delete().eq('id', createdAuthId);
			}
			if (createdDenialId) {
				await dbAdmin.from('notes').delete().eq('denial_id', createdDenialId);
				await dbAdmin.from('denials').delete().eq('id', createdDenialId);
			}
			if (createdFacilityId) {
				await dbAdmin.from('facilities').delete().eq('id', createdFacilityId);
			}
			if (createdInsuranceId) {
				await dbAdmin.from('insurances').delete().eq('id', createdInsuranceId);
			}
			purgeKnowledgePagesByIds(createdPageIds);
			await cleanupStaffUsers(dbAdmin, createdUsers);
		}
	});
});
