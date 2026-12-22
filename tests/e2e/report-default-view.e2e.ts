import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { addCalendarDays } from '../../src/lib/authorization/dates';
import { clinicToday } from '../../src/lib/server/clinicDate';
import {
	BUILT_IN_REPORT_DEFAULT_VIEW,
	REPORT_DEFAULT_VIEW_PREFERENCE_NAME
} from '../../src/lib/report/defaultView';
import { hasRecognizedReportQuery } from '../../src/lib/report/query';
import {
	AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME,
	BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW
} from '../../src/lib/authorization/defaultView';
import { expect, signIn, test, userClient } from './fixtures';

interface CleanupTracker {
	denialIds: number[];
	patientIds: number[];
	insuranceIds: number[];
	labelIds: number[];
	userIds: string[];
	roleIds: number[];
}

function createTracker(): CleanupTracker {
	return {
		denialIds: [],
		patientIds: [],
		insuranceIds: [],
		labelIds: [],
		userIds: [],
		roleIds: []
	};
}

async function cleanupTracker(dbAdmin: SupabaseClient<Database>, tracker: CleanupTracker) {
	if (tracker.userIds.length > 0) {
		await dbAdmin.from('preference_users').delete().in('user_id', tracker.userIds);
	}
	if (tracker.denialIds.length > 0) {
		await dbAdmin.from('notes').delete().in('denial_id', tracker.denialIds);
		await dbAdmin.from('denials_insurances').delete().in('denial_id', tracker.denialIds);
		await dbAdmin.from('denials_labels').delete().in('denial_id', tracker.denialIds);
		const { error } = await dbAdmin.from('denials').delete().in('id', tracker.denialIds);
		if (error) throw error;
	}
	if (tracker.patientIds.length > 0) {
		const { error } = await dbAdmin.from('patients').delete().in('id', tracker.patientIds);
		if (error) throw error;
	}
	if (tracker.insuranceIds.length > 0) {
		const { error } = await dbAdmin.from('insurances').delete().in('id', tracker.insuranceIds);
		if (error) throw error;
	}
	if (tracker.labelIds.length > 0) {
		const { error } = await dbAdmin.from('labels').delete().in('id', tracker.labelIds);
		if (error) throw error;
	}
	for (const userId of tracker.userIds) {
		await dbAdmin.from('user_role_assignments').delete().eq('user_id', userId);
		await dbAdmin.from('users').delete().eq('id', userId);
		await dbAdmin.auth.admin.deleteUser(userId);
	}
	for (const roleId of tracker.roleIds) {
		await dbAdmin.from('role_permissions').delete().eq('role_id', roleId);
		await dbAdmin.from('roles').delete().eq('id', roleId);
	}
}

async function createUserWithPermissions(
	dbAdmin: SupabaseClient<Database>,
	tracker: CleanupTracker,
	permissions: string[]
) {
	const suffix = randomUUID().slice(0, 8);
	const email = `report-def-${suffix}@example.test`;
	const password = `TestPass!${suffix}99`;

	const roleRes = await dbAdmin
		.from('roles')
		.insert({ role_name: `ReportDefRole-${suffix}` })
		.select()
		.single();
	if (roleRes.error) throw roleRes.error;
	tracker.roleIds.push(roleRes.data.id);

	if (permissions.length > 0) {
		const permRes = await dbAdmin.from('role_permissions').insert(
			permissions.map((permission_key) => ({
				role_id: roleRes.data.id,
				permission_key
			}))
		);
		if (permRes.error) throw permRes.error;
	}

	const created = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true
	});
	if (created.error || !created.data.user) {
		throw created.error ?? new Error('Failed to create test user');
	}
	const userId = created.data.user.id;
	tracker.userIds.push(userId);

	const profileRes = await dbAdmin.from('users').upsert({
		id: userId,
		username: `report_def_${suffix}`
	});
	if (profileRes.error) throw profileRes.error;

	const assignRes = await dbAdmin.from('user_role_assignments').insert({
		user_id: userId,
		role_id: roleRes.data.id
	});
	if (assignRes.error) throw assignRes.error;

	return { id: userId, email, password };
}

async function signInCustom(page: Page, email: string, password: string) {
	await page.goto('/signin');
	await page.locator('input[name="email"]').fill(email);
	await page.locator('input[name="password"]').fill(password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await expect(page).not.toHaveURL(/\/signin/);
}

async function getSystemReportPref(dbAdmin: SupabaseClient<Database>) {
	const { data, error } = await dbAdmin
		.from('preferences')
		.select('id, value')
		.eq('name', REPORT_DEFAULT_VIEW_PREFERENCE_NAME)
		.single();
	if (error || !data) throw error ?? new Error('Missing report_default_view preference row');
	return data;
}

test.describe('Report default views & multi-page Settings > Preferences', () => {
	test('repairs a removed authorization status in both preference editors and retains the Report view', async ({
		page,
		dbAdmin
	}) => {
		const admin = await userClient('admin');
		const account = await admin.auth.getUser();
		if (account.error) throw account.error;
		const userId = account.data.user.id;
		const system = await dbAdmin
			.from('preferences')
			.select('id, value')
			.eq('name', AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME)
			.single();
		if (system.error) throw system.error;
		const prefId = system.data.id;
		const previousPersonal = await dbAdmin
			.from('preference_users')
			.select('user_value')
			.eq('preference_id', prefId)
			.eq('user_id', userId)
			.maybeSingle();
		if (previousPersonal.error) throw previousPersonal.error;

		const legacy = JSON.stringify({
			...BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			status: 'renewal_due',
			pageSize: 100
		});
		const valid = JSON.stringify({
			...BUILT_IN_AUTHORIZATIONS_DEFAULT_VIEW,
			status: 'closed',
			pageSize: 50
		});
		const setSystem = async (value: string | null) => {
			expect(
				(await dbAdmin.from('preferences').update({ value }).eq('id', prefId)).error
			).toBeNull();
		};
		const setPersonal = async (value: string | null) => {
			expect(
				(
					await dbAdmin
						.from('preference_users')
						.upsert({ preference_id: prefId, user_id: userId, user_value: value })
				).error
			).toBeNull();
		};
		const removePersonal = async () => {
			expect(
				(
					await dbAdmin
						.from('preference_users')
						.delete()
						.eq('preference_id', prefId)
						.eq('user_id', userId)
				).error
			).toBeNull();
		};
		try {
			await setSystem(valid);
			await setPersonal(legacy);
			await signIn(page, 'admin');
			await page.goto('/authorizations');
			await expect(page.getByRole('combobox', { name: 'Results per page' })).toHaveValue('25');
			await page.goto('/authorizations?status=active&pageSize=10');
			await expect(page.getByRole('combobox', { name: 'Results per page' })).toHaveValue('10');
			expect((await page.request.get('/authorizations?status=renewal_due')).status()).toBe(400);

			await page.goto('/setting/manage/preferences');
			const authCard = page.getByTestId('authorizations-default-view-card');
			const reportCard = page.getByTestId('report-default-view-card');
			const reportSource = await reportCard.getByTestId('report-default-view-source').textContent();
			await expect(authCard).toContainText('Your saved personal default uses a removed status.');
			await expect(authCard.locator('select[name="status"]')).toHaveValue('');
			await authCard.locator('select[name="status"]').selectOption('expired');
			await authCard.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(authCard).toContainText('Using your personal default.');
			await page.reload();
			await expect(authCard.locator('select[name="status"]')).toHaveValue('expired');
			await expect(reportCard.getByTestId('report-default-view-source')).toHaveText(reportSource!);

			await setSystem(legacy);
			await page.reload();
			await expect(authCard).toContainText('Using your personal default.');
			await authCard.getByRole('button', { name: 'Remove my default' }).click();
			await expect(authCard).toContainText('The system default uses a removed status.');
			await expect(authCard.locator('select[name="status"]')).toHaveValue('');

			await page.goto('/setting/admin/preferences');
			const editor = page.locator('form').filter({
				has: page.getByRole('textbox', { name: AUTHORIZATIONS_DEFAULT_VIEW_PREFERENCE_NAME })
			});
			await expect(editor.getByRole('alert')).toContainText('uses a removed authorization status');
			await expect(editor.locator('textarea')).toHaveValue(legacy);
			await editor.getByText('Valid JSON example', { exact: true }).click();
			await editor.getByRole('button', { name: 'Use example' }).click();
			await editor.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(editor.getByRole('alert')).toHaveCount(0);
			await page.reload();
			await expect(editor.getByRole('alert')).toHaveCount(0);
			await page.goto('/setting/manage/preferences');
			await expect(authCard).toContainText('Inheriting the system default.');
			await expect(reportCard.getByTestId('report-default-view-source')).toHaveText(reportSource!);
		} finally {
			await setSystem(system.data.value);
			if (previousPersonal.data) await setPersonal(previousPersonal.data.user_value);
			else await removePersonal();
		}
	});

	test('personal default lifecycle, isolation across users, reload vs bare revisit, system inheritance, partial explicit, all dates, and inert localStorage', async ({
		browser,
		dbAdmin
	}) => {
		const tracker = createTracker();
		const sysPrefBefore = await getSystemReportPref(dbAdmin);
		const suffix = randomUUID().slice(0, 6);
		const today = clinicToday();
		const recentDate = addCalendarDays(today, -3);
		const oldDate = addCalendarDays(today, -120);

		const ctxA = await browser.newContext();
		const ctxB = await browser.newContext();
		const pageA = await ctxA.newPage();
		const pageB = await ctxB.newPage();

		try {
			const perms = [
				'dashboard.read',
				'patient.read',
				'denial.read',
				'insurance.read',
				'label.read',
				'report.read'
			];
			const userA = await createUserWithPermissions(dbAdmin, tracker, perms);
			const userB = await createUserWithPermissions(dbAdmin, tracker, perms);

			// Seed insurances, labels, patients, denials, and notes
			const insMatch = await dbAdmin
				.from('insurances')
				.insert({ name: `ReportInsMatch-${suffix}` })
				.select()
				.single();
			const insOther = await dbAdmin
				.from('insurances')
				.insert({ name: `ReportInsOther-${suffix}` })
				.select()
				.single();
			if (insMatch.error || insOther.error) throw insMatch.error ?? insOther.error;
			tracker.insuranceIds.push(insMatch.data.id, insOther.data.id);

			const lblMatch = await dbAdmin
				.from('labels')
				.insert({ label_name: `ReportLbl-${suffix}`, bg_color: '#dbeafe', txt_color: '#1e40af' })
				.select()
				.single();
			if (lblMatch.error) throw lblMatch.error;
			tracker.labelIds.push(lblMatch.data.id);

			const patOpen = await dbAdmin
				.from('patients')
				.insert({
					first_name: 'Alpha',
					last_name: `RepOpen-${suffix}`,
					date_of_birth: '1980-01-01'
				})
				.select()
				.single();
			const patClosed = await dbAdmin
				.from('patients')
				.insert({
					first_name: 'Beta',
					last_name: `RepClosed-${suffix}`,
					date_of_birth: '1981-02-02'
				})
				.select()
				.single();
			if (patOpen.error || patClosed.error) throw patOpen.error ?? patClosed.error;
			tracker.patientIds.push(patOpen.data.id, patClosed.data.id);

			const denialOpen = await dbAdmin
				.from('denials')
				.insert({
					patient_id: patOpen.data.id,
					service_start_date: recentDate,
					billed_amount: 420.5,
					is_closed: false
				})
				.select()
				.single();
			const denialClosed = await dbAdmin
				.from('denials')
				.insert({
					patient_id: patClosed.data.id,
					service_start_date: oldDate,
					billed_amount: 990,
					is_closed: true
				})
				.select()
				.single();
			if (denialOpen.error || denialClosed.error) throw denialOpen.error ?? denialClosed.error;
			tracker.denialIds.push(denialOpen.data.id, denialClosed.data.id);

			await dbAdmin.from('denials_insurances').insert([
				{ denial_id: denialOpen.data.id, insurance_id: insMatch.data.id },
				{ denial_id: denialClosed.data.id, insurance_id: insOther.data.id }
			]);
			await dbAdmin
				.from('denials_labels')
				.insert({ denial_id: denialOpen.data.id, label_id: lblMatch.data.id });
			await dbAdmin.from('notes').insert([
				{
					denial_id: denialOpen.data.id,
					note: `Open note ${suffix}`,
					created_by: userA.id,
					created_at: `${recentDate}T15:00:00Z`
				},
				{
					denial_id: denialClosed.data.id,
					note: `Closed note ${suffix}`,
					created_by: userA.id,
					created_at: `${oldDate}T15:00:00Z`
				}
			]);

			// Sign in both users in independent contexts
			await signInCustom(pageA, userA.email, userA.password);
			await signInCustom(pageB, userB.email, userB.password);

			// 1. User A opens Settings > Preferences, exercises Reset changes, then saves a personal Report default
			await pageA.goto('/setting/manage/preferences');
			const reportCard = pageA.getByTestId('report-default-view-card');
			await expect(reportCard).toBeVisible();
			await expect(pageA.getByTestId('report-default-view-source')).toContainText(
				'Inheriting the built-in default'
			);

			// Exercise Reset changes without writing
			await reportCard.locator('select[name="dateMode"]').selectOption('service');
			await reportCard.getByRole('button', { name: 'Reset changes' }).click();
			await expect(reportCard.locator('select[name="dateMode"]')).toHaveValue('lastNote');

			// Configure custom Report default
			await reportCard.locator('select[name="dateMode"]').selectOption('service');
			await reportCard.locator('select[name="dateRangeKind"]').selectOption('last_30');
			await reportCard.locator('input[name="includeClosed"]').check();
			await reportCard.locator('select[name="status"]').selectOption('open');
			await reportCard.getByLabel(`ReportInsMatch-${suffix}`).check();
			await reportCard.locator('select[name="sortKey"]').selectOption('billed');
			await reportCard.locator('select[name="sortDir"]').selectOption('asc');
			// Select Billing preset then add Status -> custom layout
			await reportCard.getByRole('button', { name: 'Billing', exact: true }).click();
			await reportCard.locator('input[name="visibleCols"][value="status"]').check();

			await reportCard.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(pageA.getByTestId('report-default-view-source')).toContainText(
				'Using your personal default'
			);

			// 2. Seed conflicting localStorage before bare visit to prove localStorage is inert
			await pageA.evaluate(() => {
				localStorage.setItem('report_visible_cols', JSON.stringify(['patient', 'last_note']));
			});

			// Open bare /report and assert 303 redirect and explicit view
			const redirectPromise = pageA.waitForResponse(
				(res) => new URL(res.url()).pathname === '/report' && new URL(res.url()).search === ''
			);
			await pageA.goto('/report');
			const redirectRes = await redirectPromise;
			expect(redirectRes.status()).toBe(303);

			const landedUrl = new URL(pageA.url());
			expect(landedUrl.pathname).toBe('/report');
			expect(landedUrl.searchParams.get('dateMode')).toBe('service');
			expect(landedUrl.searchParams.get('includeClosed')).toBe('true');
			expect(landedUrl.searchParams.get('st')).toBe('open');
			expect(landedUrl.searchParams.get('ins')).toBe(String(insMatch.data.id));
			expect(landedUrl.searchParams.get('sortKey')).toBe('billed');
			expect(landedUrl.searchParams.get('sortDir')).toBe('asc');
			expect(landedUrl.searchParams.get('cols')).toBe(
				'patient,service_date,billed,insurances,status'
			);
			expect(landedUrl.searchParams.get('endDate')).toBe(today);
			expect(landedUrl.searchParams.get('startDate')).toBe(addCalendarDays(today, -29));

			// Applied table shows custom columns (NOT localStorage's last_note) and filtered row
			const tableA = pageA.getByRole('table');
			await expect(tableA.getByRole('button', { name: 'Status' })).toBeVisible();
			await expect(tableA.getByRole('button', { name: 'Billed' })).toBeVisible();
			await expect(tableA.getByRole('button', { name: 'Last Note' })).toHaveCount(0);
			await expect(tableA.getByText(`RepOpen-${suffix}`)).toBeVisible();
			await expect(tableA.getByText(`RepClosed-${suffix}`)).toHaveCount(0);

			// 3. Reloading a pinned explicit URL keeps its exact calendar dates without redirecting
			const historicalExplicit =
				'/report?startDate=2025-01-01&endDate=2025-01-31&includeClosed=false&dateMode=lastNote&sortKey=last_note&sortDir=desc&preset=all';
			await pageA.goto(historicalExplicit);
			await pageA.reload();
			expect(new URL(pageA.url()).searchParams.get('startDate')).toBe('2025-01-01');
			expect(new URL(pageA.url()).searchParams.get('endDate')).toBe('2025-01-31');

			// 4. Partial explicit link ignores conflicting personal default and applies built-in values
			await pageA.goto('/report?sortKey=patient');
			expect(new URL(pageA.url()).search).toBe('?sortKey=patient');
			await expect(
				pageA.getByRole('table').getByRole('button', { name: 'Last Note' })
			).toBeVisible();

			// 5. All dates + includeClosed=true shows both open and old closed records
			await pageA.goto('/report?all=1&includeClosed=true&dateMode=service');
			await expect(pageA.getByRole('table').getByText(`RepOpen-${suffix}`)).toBeVisible();
			await expect(pageA.getByRole('table').getByText(`RepClosed-${suffix}`)).toBeVisible();

			// 6. User B (independent context, no personal override) is unaffected by User A
			await pageB.goto('/report');
			const userBUrl = new URL(pageB.url());
			expect(userBUrl.searchParams.get('dateMode')).toBe('lastNote');
			expect(userBUrl.searchParams.get('preset')).toBe('all');
			expect(userBUrl.searchParams.has('ins')).toBe(false);

			// 7. User A edits personal default to 'today', revisits bare /report -> resolves today's date
			await pageA.goto('/setting/manage/preferences');
			await reportCard.locator('select[name="dateRangeKind"]').selectOption('today');
			await reportCard.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(pageA.getByTestId('report-default-view-card-feedback')).toContainText('saved');

			await pageA.goto('/report');
			expect(new URL(pageA.url()).searchParams.get('startDate')).toBe(today);
			expect(new URL(pageA.url()).searchParams.get('endDate')).toBe(today);

			// 8. User A removes personal default -> inherits system value, then built-in when system cleared
			const systemValue = JSON.stringify({
				...BUILT_IN_REPORT_DEFAULT_VIEW,
				dateMode: 'service',
				dateRange: { kind: 'all' },
				includeClosed: true,
				sort: { key: 'patient', dir: 'asc' }
			});
			await dbAdmin.from('preferences').update({ value: systemValue }).eq('id', sysPrefBefore.id);

			await pageA.goto('/setting/manage/preferences');
			await reportCard.getByRole('button', { name: 'Remove my default' }).click();
			await expect(pageA.getByTestId('report-default-view-source')).toContainText(
				'Inheriting the system default'
			);

			await pageA.goto('/report');
			const inheritedSysUrl = new URL(pageA.url());
			expect(inheritedSysUrl.searchParams.get('all')).toBe('1');
			expect(inheritedSysUrl.searchParams.get('dateMode')).toBe('service');
			expect(inheritedSysUrl.searchParams.get('sortKey')).toBe('patient');

			// Clear system value -> falls back to built-in
			await dbAdmin.from('preferences').update({ value: null }).eq('id', sysPrefBefore.id);
			await pageA.goto('/report');
			const builtInUrl = new URL(pageA.url());
			expect(builtInUrl.searchParams.get('dateMode')).toBe('lastNote');
			expect(builtInUrl.searchParams.get('preset')).toBe('all');
			expect(builtInUrl.searchParams.has('all')).toBe(false);
		} finally {
			await ctxA.close();
			await ctxB.close();
			await dbAdmin
				.from('preferences')
				.update({ value: sysPrefBefore.value })
				.eq('id', sysPrefBefore.id);
			await cleanupTracker(dbAdmin, tracker);
		}
	});

	test('shallow edits issue no server load, Generate preserves in-flight typing, and Back/Forward restores shallow edits and bare history redirects', async ({
		browser,
		dbAdmin
	}) => {
		const tracker = createTracker();
		const suffix = randomUUID().slice(0, 6);
		const today = clinicToday();
		const recentDate = addCalendarDays(today, -2);
		const ctx = await browser.newContext();
		const page = await ctx.newPage();

		try {
			const user = await createUserWithPermissions(dbAdmin, tracker, [
				'dashboard.read',
				'patient.read',
				'denial.read',
				'report.read'
			]);

			const pat = await dbAdmin
				.from('patients')
				.insert({
					first_name: 'Zoe',
					last_name: `NavTest-${suffix}`,
					date_of_birth: '1985-05-05'
				})
				.select()
				.single();
			if (pat.error) throw pat.error;
			tracker.patientIds.push(pat.data.id);

			const denial = await dbAdmin
				.from('denials')
				.insert({
					patient_id: pat.data.id,
					service_start_date: recentDate,
					billed_amount: 150,
					is_closed: false
				})
				.select()
				.single();
			if (denial.error) throw denial.error;
			tracker.denialIds.push(denial.data.id);

			await dbAdmin.from('notes').insert({
				denial_id: denial.data.id,
				note: `Nav note ${suffix}`,
				created_by: user.id,
				created_at: `${recentDate}T12:00:00Z`
			});

			await signInCustom(page, user.email, user.password);

			// Open bare /report -> 303 to explicit entry 1
			await page.goto('/report');
			await expect(page).toHaveURL(/\/report\?.*startDate=/);
			await page.waitForLoadState('networkidle');

			// Track any network requests to /report or /report/__data.json during shallow client edits
			let reportRequests = 0;
			const requestListener = (req: { url: () => string }) => {
				const u = new URL(req.url());
				if (u.pathname === '/report' || u.pathname === '/report/__data.json') {
					reportRequests += 1;
				}
			};
			page.on('request', requestListener);

			// Shallow edits: open Filters, set Status=Open, sort by Billed
			await page.getByRole('button', { name: 'Filters', exact: true }).click();
			await page.getByRole('button', { name: 'Open', exact: true }).click();
			await page.getByRole('table').getByRole('button', { name: 'Billed' }).click();

			await expect(page).toHaveURL(/st=open/);
			await expect(page).toHaveURL(/sortKey=billed/);
			expect(reportRequests).toBe(0);
			page.off('request', requestListener);

			// Generate while text debounce and later typing are in flight
			let delayedOnce = false;
			await page.route('**/report/__data.json**', async (route) => {
				if (!delayedOnce) {
					delayedOnce = true;
					await new Promise((resolve) => setTimeout(resolve, 350));
				}
				await route.continue();
			});

			const patientInput = page.getByPlaceholder('Search by name...');
			await patientInput.fill(`Nav`);
			// Select All draft and click Generate BEFORE 150ms debounce fires
			await page.getByRole('button', { name: 'All', exact: true }).first().click();
			const genClick = page.getByRole('button', { name: 'Generate Report' }).click();
			// Type additional text while Generate is in flight
			await page.waitForTimeout(80);
			await patientInput.fill(`NavTest-${suffix}`);
			await genClick;

			// Wait for Generate completion and deferred debounce flush
			await expect(page).toHaveURL(/all=1/);
			await expect(page).toHaveURL(new RegExp(`pf=NavTest-${suffix}`));
			await expect(patientInput).toHaveValue(`NavTest-${suffix}`);

			await page.unroute('**/report/__data.json**');

			// Shallow edit on entry 2 (change status to Closed), then Back/Forward traversal
			await page.getByRole('button', { name: 'Closed', exact: true }).click();
			await expect(page).toHaveURL(/st=closed/);

			await page.goBack();
			await expect(page).toHaveURL(/st=open/);
			await expect(page).toHaveURL(/sortKey=billed/);
			expect(new URL(page.url()).searchParams.has('all')).toBe(false);

			await page.goForward();
			await expect(page).toHaveURL(/all=1/);
			await expect(page).toHaveURL(/st=closed/);

			// Controlled bare history entry traversal forcing a fresh 303 redirect
			await page.evaluate(() => {
				const state =
					window.history.state && typeof window.history.state === 'object'
						? { ...(window.history.state as Record<string, unknown>) }
						: {};
				delete state['sveltekit:pageurl'];
				window.history.replaceState(state, '', '/report');
			});
			// Navigate forward via Generate so the previous history entry is bare /report
			await page.getByRole('button', { name: 'Generate Report' }).click();
			await expect(page).toHaveURL(/all=1/);

			const bareBackResponse = page.waitForResponse((res) => {
				const u = new URL(res.url());
				return (
					(u.pathname === '/report' || u.pathname === '/report/__data.json') &&
					!hasRecognizedReportQuery(u.searchParams)
				);
			});
			await page.goBack();
			const backRes = await bareBackResponse;
			if (new URL(backRes.url()).pathname === '/report/__data.json') {
				const payload = (await backRes.json()) as { type?: string; location?: string };
				expect(payload).toMatchObject({ type: 'redirect' });
				expect(payload.location).toMatch(/^\/report\?.*(?:startDate=|all=1)/);
			} else {
				expect(backRes.status()).toBe(303);
			}
			// Browser address bar must resolve to the redirected explicit URL (not stay bare /report)
			await expect(page).toHaveURL(/\/report\?.*startDate=/);
		} finally {
			await ctx.close();
			await cleanupTracker(dbAdmin, tracker);
		}
	});

	test('report.read user without catalog permissions retains and removes saved IDs; permitted user sees out-of-range catalog names', async ({
		browser,
		dbAdmin
	}) => {
		const tracker = createTracker();
		const suffix = randomUUID().slice(0, 6);
		const sysPref = await getSystemReportPref(dbAdmin);
		const ctxLimited = await browser.newContext();
		const ctxPermitted = await browser.newContext();
		const pageLimited = await ctxLimited.newPage();
		const pagePermitted = await ctxPermitted.newPage();

		try {
			const limitedUser = await createUserWithPermissions(dbAdmin, tracker, ['report.read']);
			const permittedUser = await createUserWithPermissions(dbAdmin, tracker, [
				'report.read',
				'insurance.read',
				'label.read'
			]);

			const ins = await dbAdmin
				.from('insurances')
				.insert({ name: `OutOfRangeIns-${suffix}` })
				.select()
				.single();
			const lbl = await dbAdmin
				.from('labels')
				.insert({
					label_name: `OutOfRangeLbl-${suffix}`,
					bg_color: '#dcfce7',
					txt_color: '#166534'
				})
				.select()
				.single();
			if (ins.error || lbl.error) throw ins.error ?? lbl.error;
			tracker.insuranceIds.push(ins.data.id);
			tracker.labelIds.push(lbl.data.id);

			// Seed personal preference for limitedUser containing both catalog IDs
			await dbAdmin.from('preference_users').upsert(
				{
					preference_id: sysPref.id,
					user_id: limitedUser.id,
					user_value: JSON.stringify({
						...BUILT_IN_REPORT_DEFAULT_VIEW,
						insuranceIds: [ins.data.id],
						labelIds: [lbl.data.id]
					})
				},
				{ onConflict: 'preference_id,user_id' }
			);

			await signInCustom(pageLimited, limitedUser.email, limitedUser.password);
			await pageLimited.goto('/setting/manage/preferences');

			const reportCard = pageLimited.getByTestId('report-default-view-card');
			await expect(reportCard).toBeVisible();
			await expect(pageLimited.getByTestId('authorizations-default-view-card')).toHaveCount(0);
			await expect(pageLimited.getByTestId('report-pref-insurance-chips')).toContainText(
				`Insurance #${ins.data.id} (access limited)`
			);
			await expect(pageLimited.getByTestId('report-pref-label-chips')).toContainText(
				`Label #${lbl.data.id} (access limited)`
			);

			// Unrelated save retains both IDs
			await reportCard.locator('select[name="sortDir"]').selectOption('asc');
			await reportCard.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(pageLimited.getByTestId('report-default-view-card-feedback')).toContainText(
				'saved'
			);
			await expect(pageLimited.getByTestId('report-pref-insurance-chips')).toContainText(
				`Insurance #${ins.data.id} (access limited)`
			);

			// Bare /report loads with access-limited removable chips
			await pageLimited.goto('/report');
			await expect(pageLimited).toHaveURL(new RegExp(`ins=${ins.data.id}`));
			await expect(pageLimited).toHaveURL(new RegExp(`lbl=${lbl.data.id}`));
			const chips = pageLimited.getByTestId('report-active-filter-chips');
			await expect(chips).toContainText(`Insurance: #${ins.data.id} (access limited)`);
			await expect(chips).toContainText(`Label: #${lbl.data.id} (access limited)`);

			// Chip is removable on Report
			await pageLimited
				.getByRole('button', { name: `Remove Insurance: #${ins.data.id} (access limited)` })
				.click();
			expect(new URL(pageLimited.url()).searchParams.has('ins')).toBe(false);

			// Permitted user sees actual catalog names even when not present in Report dataset
			await signInCustom(pagePermitted, permittedUser.email, permittedUser.password);
			await pagePermitted.goto(`/report?ins=${ins.data.id}&lbl=${lbl.data.id}`);
			const permittedChips = pagePermitted.getByTestId('report-active-filter-chips');
			await expect(permittedChips).toContainText(`Insurance: OutOfRangeIns-${suffix}`);
			await expect(permittedChips).toContainText(`Label: OutOfRangeLbl-${suffix}`);
		} finally {
			await ctxLimited.close();
			await ctxPermitted.close();
			await cleanupTracker(dbAdmin, tracker);
		}
	});
});
