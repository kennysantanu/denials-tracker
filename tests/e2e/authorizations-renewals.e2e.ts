import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { addCalendarDays, yearMonthFromIsoDate } from '../../src/lib/authorization/dates';
import { clinicToday } from '../../src/lib/server/clinicDate';
import {
	createAuthorization,
	getAuthorization,
	receiveAuthorizationRenewal
} from '../../src/lib/server/db/authorizations';
import { expect, signIn, test, userClient } from './fixtures';

const AUDIT_CTX = {
	ipAddress: '203.0.113.88',
	userAgent: 'AuthorizationsRenewalsE2E/1.0'
};

interface CleanupTracker {
	patientIds: number[];
	facilityIds: number[];
	insuranceIds: number[];
	userIds: string[];
	roleIds: number[];
}

function createTracker(): CleanupTracker {
	return {
		patientIds: [],
		facilityIds: [],
		insuranceIds: [],
		userIds: [],
		roleIds: []
	};
}

function shiftMonth(month: string, delta: number): string {
	const [yearStr, monthStr] = month.split('-');
	const totalMonths = Number(yearStr) * 12 + (Number(monthStr) - 1) + delta;
	const nextYear = Math.floor(totalMonths / 12);
	const nextMonth = (totalMonths % 12) + 1;
	return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

async function cleanupTracker(dbAdmin: SupabaseClient<Database>, tracker: CleanupTracker) {
	for (const patientId of tracker.patientIds) {
		const { error } = await dbAdmin.from('authorizations').delete().eq('patient_id', patientId);
		if (error) throw error;
	}
	if (tracker.patientIds.length > 0) {
		const { error } = await dbAdmin.from('patients').delete().in('id', tracker.patientIds);
		if (error) throw error;
	}
	if (tracker.facilityIds.length > 0) {
		const { error } = await dbAdmin.from('facilities').delete().in('id', tracker.facilityIds);
		if (error) throw error;
	}
	if (tracker.insuranceIds.length > 0) {
		const { error } = await dbAdmin.from('insurances').delete().in('id', tracker.insuranceIds);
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
	const email = `auth-ren-${suffix}@example.test`;
	const password = `TestPass!${suffix}99`;

	const roleRes = await dbAdmin
		.from('roles')
		.insert({ role_name: `AuthRenRole-${suffix}` })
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
		username: `auth_ren_${suffix}`
	});
	if (profileRes.error) throw profileRes.error;

	const assignRes = await dbAdmin.from('user_role_assignments').insert({
		user_id: userId,
		role_id: roleRes.data.id
	});
	if (assignRes.error) throw assignRes.error;

	const client = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false }
		}
	);
	const signInRes = await client.auth.signInWithPassword({ email, password });
	if (signInRes.error) throw signInRes.error;

	return { userId, email, password, client };
}

async function signInCustom(
	page: import('@playwright/test').Page,
	email: string,
	password: string
) {
	await page.goto('/signin');
	await page.locator('input[name="email"]').fill(email);
	await page.locator('input[name="password"]').fill(password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await page.waitForURL((u) => u.pathname !== '/signin');
}

async function createAdminClient(): Promise<SupabaseClient<Database>> {
	return userClient('admin');
}

async function openRenewalMenu(
	page: import('@playwright/test').Page,
	row: import('@playwright/test').Locator,
	name: string
) {
	await row.getByRole('button', { name: /Actions for/ }).click();
	await page.getByRole('menuitem', { name, exact: true }).click();
}

test('worklist defaults, month rollover, request, approval, reset, and manual close', async ({
	page,
	dbAdmin
}, testInfo) => {
	const tracker = createTracker();
	const adminDb = await createAdminClient();
	const tag = randomUUID().slice(0, 8);
	const today = clinicToday();
	const currentMonth = yearMonthFromIsoDate(today);
	const prevMonth = shiftMonth(currentMonth, -1);
	const nextMonth = shiftMonth(currentMonth, 1);

	const earlierRenewDate = `${prevMonth}-15`;
	const currentMonthRenewDate = `${currentMonth}-15`;
	const nextMonthRenewDate = `${nextMonth}-15`;
	const upcomingWithinCurrentMonth = addCalendarDays(today, 2);
	const upcomingMonth = yearMonthFromIsoDate(upcomingWithinCurrentMonth);
	const futureBrowseMonth = shiftMonth(upcomingMonth, 1);

	try {
		const [facARes, facBRes, insARes, insBRes, patEarlierRes, patCurrentRes, patCloseRes] =
			await Promise.all([
				dbAdmin
					.from('facilities')
					.insert({ name: `RenFacA-${tag}` })
					.select()
					.single(),
				dbAdmin
					.from('facilities')
					.insert({ name: `RenFacB-${tag}` })
					.select()
					.single(),
				dbAdmin
					.from('insurances')
					.insert({ name: `RenInsA-${tag}` })
					.select()
					.single(),
				dbAdmin
					.from('insurances')
					.insert({ name: `RenInsB-${tag}` })
					.select()
					.single(),
				dbAdmin
					.from('patients')
					.insert({
						first_name: 'Earlier',
						last_name: `Alpha-${tag}`,
						date_of_birth: '1979-03-11',
						is_active: true
					})
					.select()
					.single(),
				dbAdmin
					.from('patients')
					.insert({
						first_name: 'Current',
						last_name: `Beta-${tag}`,
						date_of_birth: '1981-07-22',
						is_active: true
					})
					.select()
					.single(),
				dbAdmin
					.from('patients')
					.insert({
						first_name: 'Closable',
						last_name: `Gamma-${tag}`,
						date_of_birth: '1983-09-05',
						is_active: true
					})
					.select()
					.single()
			]);

		if (
			facARes.error ||
			facBRes.error ||
			insARes.error ||
			insBRes.error ||
			patEarlierRes.error ||
			patCurrentRes.error ||
			patCloseRes.error
		) {
			throw new Error('Failed to create renewal test fixtures');
		}

		tracker.facilityIds.push(facARes.data.id, facBRes.data.id);
		tracker.insuranceIds.push(insARes.data.id, insBRes.data.id);
		tracker.patientIds.push(patEarlierRes.data.id, patCurrentRes.data.id, patCloseRes.data.id);

		const earlierAuth = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patEarlierRes.data.id },
				fields: {
					facility_id: facARes.data.id,
					insurance_id: insARes.data.id,
					auth_number: `00111-${tag}`,
					member_id: `MEM-E-${tag}`,
					qty: 36,
					start_date: addCalendarDays(earlierRenewDate, -45),
					end_date: addCalendarDays(earlierRenewDate, 15),
					renew_on: earlierRenewDate,
					request_method: 'Fax',
					notes: `Carryover note ${tag}`
				}
			},
			AUDIT_CTX
		);
		const currentAuth = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patCurrentRes.data.id },
				fields: {
					facility_id: facARes.data.id,
					insurance_id: insARes.data.id,
					auth_number: `00222-${tag}`,
					member_id: `MEM-C-${tag}`,
					qty: 24,
					start_date: addCalendarDays(today, -15),
					end_date: addCalendarDays(today, 45),
					renew_on: upcomingWithinCurrentMonth,
					request_method: 'Online',
					notes: `Current note ${tag}`
				}
			},
			AUDIT_CTX
		);
		const closeAuth = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patCloseRes.data.id },
				fields: {
					facility_id: facBRes.data.id,
					insurance_id: insBRes.data.id,
					auth_number: `00333-${tag}`,
					member_id: `MEM-G-${tag}`,
					qty: 12,
					start_date: addCalendarDays(today, -10),
					end_date: addCalendarDays(today, 30),
					renew_on: currentMonthRenewDate,
					request_method: 'Paper'
				}
			},
			AUDIT_CTX
		);
		// An incomplete dated authorization participates in the worklist.
		await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patCurrentRes.data.id },
				fields: {
					facility_id: facARes.data.id,
					insurance_id: insARes.data.id,
					auth_number: null,
					renew_on: currentMonthRenewDate
				}
			},
			AUDIT_CTX
		);

		expect(earlierAuth.error).toBeNull();
		expect(currentAuth.error).toBeNull();
		expect(closeAuth.error).toBeNull();

		await page.setViewportSize({ width: 1440, height: 900 });
		await signIn(page, 'admin');

		// Secondary nav navigates between All authorizations and Renewals
		await page.goto('/authorizations');
		const subnav = page.getByTestId('authorization-subnav');
		await expect(subnav.getByRole('link', { name: 'All authorizations' })).toBeVisible();
		await subnav.getByRole('link', { name: 'Renewals' }).click();
		await expect(page).toHaveURL(/\/authorizations\/renewals$/);

		// Verify default clinic month + includeEarlier=true
		await expect(page.locator('input[name="month"]')).toHaveValue(currentMonth);
		await expect(page.locator('input[name="includeEarlier"]')).toBeChecked();

		// Filter to facility A so test data is isolated
		await page.locator('select[name="facilityId"]').selectOption(String(facARes.data.id));
		await expect(page).toHaveURL(new RegExp(`facilityId=${facARes.data.id}`));

		// Earlier outstanding section has earlierAuth; selected month (or future month if today+2 crossed month)
		const earlierSection = page.getByTestId('earlier-outstanding-section');
		await expect(earlierSection).toBeVisible();
		await expect(earlierSection).toContainText(`00111-${tag}`);

		// Verify compact desktop table: separate Facility/Insurance columns, no Member ID, single badge, kebab actions only
		const renewalHeaders = await earlierSection.locator('thead th').allTextContents();
		expect(renewalHeaders.map((h) => h.trim())).toEqual([
			'Patient',
			'Facility',
			'Insurance',
			'Auth #',
			'Qty',
			'Validity',
			'Renew on',
			'Method',
			'Renewal status',
			'Actions'
		]);
		await expect(earlierSection.locator('table')).not.toContainText(`MEM-E-${tag}`);
		await expect(earlierSection.locator('[data-testid="renewal-progress-badge"]')).toHaveCount(0);
		await expect(earlierSection.locator('[data-testid="overdue-badge"]')).toHaveCount(0);
		await expect(earlierSection.locator('[data-testid="starts-in-future-badge"]')).toHaveCount(0);
		await expect(earlierSection.getByRole('button', { name: 'Mark requested' })).toHaveCount(0);
		await expect(earlierSection.getByRole('button', { name: 'Received approval' })).toHaveCount(0);
		await expect(earlierSection.getByRole('button', { name: 'Close' })).toHaveCount(0);
		await expect(earlierSection.getByRole('link', { name: 'View history' })).toHaveCount(0);

		const initialEarlierRow = earlierSection
			.locator(`[data-testid="renewal-row"][data-authorization-id="${earlierAuth.data}"]`)
			.first();
		await expect(initialEarlierRow.locator('td').nth(1)).toHaveText(`RenFacA-${tag}`);
		await expect(initialEarlierRow.locator('td').nth(2)).toHaveText(`RenInsA-${tag}`);
		const badge = (row: import('@playwright/test').Locator) =>
			row.getByTestId('renewal-status-badge');
		const earlierRow = page.locator(
			`[data-testid="renewal-row"][data-authorization-id="${earlierAuth.data}"]`
		);
		const currentRow = page.locator(
			`[data-testid="renewal-row"][data-authorization-id="${currentAuth.data}"]`
		);
		await expect(badge(earlierRow)).toHaveText('Not requested');
		await expect(page.getByRole('heading', { name: 'No renewal date' })).toBeVisible();

		await page.locator('input[name="includeEarlier"]').uncheck();
		await expect(page).toHaveURL(/includeEarlier=false/);
		await expect(earlierSection).toHaveCount(0);
		await expect(page.getByRole('heading', { name: 'No renewal date' })).toBeVisible();
		await page.reload();
		await expect(page.locator('input[name="includeEarlier"]')).not.toBeChecked();

		await page.goto(
			`/authorizations/renewals?month=${futureBrowseMonth}&facilityId=${facARes.data.id}`
		);
		await expect(earlierSection).toContainText(`00222-${tag}`);
		await expect(earlierSection).toContainText('not yet overdue');
		await page.goto(
			`/authorizations/renewals?month=${upcomingMonth}&facilityId=${facARes.data.id}`
		);

		await openRenewalMenu(page, earlierRow, 'Mark requested');
		await expect(badge(earlierRow)).toHaveText('Requested');
		await openRenewalMenu(page, currentRow, 'Mark requested');
		await expect(badge(currentRow)).toHaveText('Requested');
		await openRenewalMenu(page, currentRow, 'Undo requested');
		await expect(badge(currentRow)).toHaveText('Not requested');
		await page.locator('select[name="renewalStatus"]').selectOption('requested');
		await expect(page).toHaveURL(/renewalStatus=requested/);
		await expect(earlierRow).toBeVisible();
		await expect(currentRow).toHaveCount(0);
		await page.locator('select[name="renewalStatus"]').selectOption('');
		await expect(currentRow).toBeVisible();

		await openRenewalMenu(page, earlierRow, 'Received approval');
		const receiveForm = page.getByTestId('receive-renewal-form');
		await expect(receiveForm).toBeVisible();
		await expect(receiveForm).toContainText('Earlier');
		for (const [name, value] of [
			['facility_id', String(facARes.data.id)],
			['insurance_id', String(insARes.data.id)],
			['auth_number', `00111-${tag}`],
			['member_id', `MEM-E-${tag}`],
			['qty', '36'],
			['request_method', 'Fax'],
			['notes', `Carryover note ${tag}`],
			['start_date', ''],
			['end_date', ''],
			['renew_on', '']
		]) {
			await expect(receiveForm.locator(`[name="${name}"]`)).toHaveValue(value);
		}
		await page.screenshot({ path: testInfo.outputPath('approval-desktop.png'), fullPage: true });

		await receiveForm.locator('input[name="auth_number"]').fill(`00111-NEXT-${tag}`);
		await receiveForm.locator('input[name="qty"]').fill('40');
		await receiveForm.locator('input[name="start_date"]').fill(today);
		await receiveForm.getByRole('button', { name: 'Save approval' }).click();
		await expect(receiveForm.locator('input[name="auth_number"]')).toHaveValue(`00111-NEXT-${tag}`);
		await expect(receiveForm.locator('input[name="qty"]')).toHaveValue('40');
		await expect(
			receiveForm.getByText(/both be provided|end date is required/i).first()
		).toBeVisible();
		await receiveForm.locator('input[name="end_date"]').fill(addCalendarDays(today, 90));
		await receiveForm.locator('input[name="renew_on"]').fill(nextMonthRenewDate);
		await receiveForm.getByRole('button', { name: 'Save approval' }).click();
		await expect(
			page.getByText('Approval recorded and new authorization created.').first()
		).toBeVisible();
		await expect(page).not.toHaveURL(/[?&]receive=/);
		await expect(earlierRow).toHaveCount(0);

		const oldApproval = (await getAuthorization(adminDb, earlierAuth.data!, today)).data!
			.authorization;
		expect(oldApproval).toMatchObject({
			is_closed: false,
			progress: 'received',
			auth_number: `00111-${tag}`
		});
		expect(oldApproval.renewal_requested_at).not.toBeNull();
		expect(oldApproval.renewal_received_at).not.toBeNull();

		await page.goto(`/authorizations/renewals?month=${prevMonth}&facilityId=${facARes.data.id}`);
		await expect(badge(earlierRow)).toHaveText('Renewed');
		await page.reload();
		await expect(badge(earlierRow)).toHaveText('Renewed');
		await openRenewalMenu(page, earlierRow, 'Reset to Requested');
		const reset = page.getByRole('dialog');
		await expect(reset).toContainText(
			'The new authorization stays in Authorizations. Delete it there if it was created by mistake.'
		);
		await page.screenshot({ path: testInfo.outputPath('reset-desktop.png'), fullPage: true });
		await reset.getByRole('button', { name: 'Reset to Requested', exact: true }).click();
		await expect(page.getByText('Renewal reset to Requested.').first()).toBeVisible();
		await expect(badge(earlierRow)).toHaveText('Requested');
		await page.getByRole('link', { name: 'Next month' }).click();
		await expect(earlierSection).toContainText(`00111-${tag}`);

		await page.goto(`/authorizations/renewals?month=${currentMonth}&facilityId=${facBRes.data.id}`);
		const closeRow = page.locator(
			`[data-testid="renewal-row"][data-authorization-id="${closeAuth.data}"]`
		);
		await openRenewalMenu(page, closeRow, 'Close');
		await page.getByRole('dialog').getByRole('button', { name: 'Close authorization' }).click();
		await expect(closeRow).toHaveCount(0);

		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`/authorizations/renewals?month=${nextMonth}&facilityId=${facARes.data.id}`);
		const mobileCard = page
			.getByTestId('selected-month-section')
			.getByTestId('renewal-card')
			.filter({ hasText: `00111-NEXT-${tag}` });
		await expect(mobileCard).toBeVisible();
		await expect(mobileCard).not.toContainText('Member ID');
		await expect(mobileCard).not.toContainText(`MEM-E-${tag}`);
		await expect(badge(mobileCard)).toHaveText('Not requested');
		await mobileCard.getByRole('button', { name: /Actions for/ }).click();
		for (const name of ['Mark requested', 'Received approval', 'Close', 'View history']) {
			await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
		}
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('undated retro approval, renewal-date edits, manual close and reopen, and independent pages', async ({
	page,
	dbAdmin
}, testInfo) => {
	const tracker = createTracker();
	const adminDb = await createAdminClient();
	const tag = randomUUID().slice(0, 8);
	const today = clinicToday();
	const currentMonth = yearMonthFromIsoDate(today);
	const previousMonth = shiftMonth(currentMonth, -1);
	const pastRenew = `${previousMonth}-10`;
	const endDate = addCalendarDays(today, -1);

	try {
		const facility = await dbAdmin
			.from('facilities')
			.insert({ name: `Retro facility ${tag}` })
			.select()
			.single();
		if (facility.error) throw facility.error;
		tracker.facilityIds.push(facility.data.id);
		const insurance = await dbAdmin
			.from('insurances')
			.insert({ name: `Retro insurance ${tag}` })
			.select()
			.single();
		if (insurance.error) throw insurance.error;
		tracker.insuranceIds.push(insurance.data.id);
		const patient = await dbAdmin
			.from('patients')
			.insert({
				first_name: 'Retro',
				last_name: `Billing-${tag}`,
				date_of_birth: '1981-05-09'
			})
			.select()
			.single();
		if (patient.error) throw patient.error;
		tracker.patientIds.push(patient.data.id);
		const fields = {
			patient_id: patient.data.id,
			facility_id: facility.data.id,
			insurance_id: insurance.data.id
		};
		const dateFields = { start_date: addCalendarDays(today, -60), end_date: endDate };
		const inserted = await dbAdmin
			.from('authorizations')
			.insert([
				{ ...fields, ...dateFields, notes: 'Awaiting billing' },
				{
					...fields,
					...dateFields,
					renew_on: pastRenew,
					auth_number: `RENEWED-${tag}`,
					renewal_requested_at: `${previousMonth}-10T12:00:00Z`,
					renewal_received_at: `${previousMonth}-11T12:00:00Z`
				},
				{ ...fields, ...dateFields, renew_on: pastRenew, auth_number: `CONTROL-${tag}` },
				{ ...fields, renew_on: `${currentMonth}-01`, auth_number: `CURRENT-${tag}` }
			])
			.select('id')
			.order('id');
		expect(inserted.error).toBeNull();
		const [retro, renewed, control, current] = inserted.data!;
		const worklist = `/authorizations/renewals?facilityId=${facility.data.id}`;
		const authList = `/authorizations?facilityId=${facility.data.id}`;
		const section = page.getByTestId('no-renewal-date-section');
		const workRow = (id: number) =>
			page.locator(`[data-testid="renewal-row"][data-authorization-id="${id}"]`);
		const workCard = (id: number) =>
			page.locator(`[data-testid="renewal-card"][data-authorization-id="${id}"]`);
		const authRow = (id: number) => page.locator(`tbody tr[data-authorization-id="${id}"]`);
		const authCard = (id: number) => page.locator(`[data-authorization-card-id="${id}"]`);
		const badge = (item: import('@playwright/test').Locator) =>
			item.getByTestId('renewal-status-badge');

		await signIn(page, 'admin');
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(worklist);
		await expect(section.getByRole('heading', { name: 'No renewal date' })).toBeVisible();
		await expect(workRow(retro.id)).toBeVisible();
		await expect(badge(workRow(retro.id))).toHaveText('Not requested');
		await page.screenshot({ path: testInfo.outputPath('worklist-desktop.png'), fullPage: true });

		await page.setViewportSize({ width: 390, height: 844 });
		await page.screenshot({ path: testInfo.outputPath('worklist-mobile.png'), fullPage: true });
		await openRenewalMenu(page, workCard(retro.id), 'Received approval');
		const form = page.getByTestId('receive-renewal-form');
		await expect(form.locator('[name="notes"]')).toHaveValue('Awaiting billing');
		for (const name of ['auth_number', 'qty', 'start_date', 'end_date', 'renew_on']) {
			await expect(form.locator(`[name="${name}"]`)).toHaveValue('');
		}
		await page.screenshot({ path: testInfo.outputPath('approval-mobile.png'), fullPage: true });
		await form.locator('[name="auth_number"]').fill(`MISTAKEN-${tag}`);
		await form.getByRole('button', { name: 'Save approval' }).click();
		await expect(badge(workCard(retro.id))).toHaveText('Renewed');
		const created = section.getByTestId('renewal-card').filter({ hasText: `MISTAKEN-${tag}` });
		await expect(badge(created)).toHaveText('Not requested');
		const newId = Number(await created.getAttribute('data-authorization-id'));
		await openRenewalMenu(page, workCard(retro.id), 'Reset to Requested');
		await expect(page.getByRole('dialog')).toBeVisible();
		await page.screenshot({ path: testInfo.outputPath('reset-mobile.png'), fullPage: true });
		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await page.locator('[name="renewalStatus"]').selectOption('renewed');
		await expect(workCard(retro.id)).toBeVisible();
		await expect(created).toHaveCount(0);
		await page.locator('[name="renewalStatus"]').selectOption('not_requested');
		await expect(workCard(retro.id)).toHaveCount(0);
		await expect(created).toBeVisible();

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`${worklist}&pageSize=1`);
		const datedPages = page.getByRole('navigation', { name: 'Dated renewals pagination' });
		const undatedPages = page.getByRole('navigation', { name: 'No renewal date pagination' });
		await datedPages.getByRole('link', { name: 'Next' }).click();
		await expect(workRow(current.id)).toBeVisible();
		await undatedPages.getByRole('link', { name: 'Next' }).click();
		await expect(page).toHaveURL(/^(?=.*[?&]page=2)(?=.*[?&]noDatePage=2)/);
		await expect(workRow(newId)).toBeVisible();
		await page.locator('[name="includeEarlier"]').uncheck();
		await expect(page).toHaveURL(/noDatePage=2/);
		await expect(page).not.toHaveURL(/[?&]page=2/);
		await expect(workRow(newId)).toBeVisible();
		await page.locator('[name="includeEarlier"]').check();
		await datedPages.getByRole('link', { name: 'Next' }).click();
		await openRenewalMenu(page, workRow(newId), 'Close');
		await page.getByRole('dialog').getByRole('button', { name: 'Close authorization' }).click();
		await expect(page).toHaveURL(/[?&]page=2/);
		await expect(page).not.toHaveURL(/noDatePage=2/);
		await expect(workRow(current.id)).toBeVisible();
		await expect(workRow(retro.id)).toBeVisible();

		await page.goto(`/authorizations/${newId}`);
		await page.getByRole('button', { name: 'Delete', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Delete authorization' }).click();
		await expect(page).toHaveURL(/\/authorizations(?:\?|$)/);

		await page.goto(`/authorizations/${retro.id}`);
		await expect(page.getByTestId('authorization-status-badge').first()).toHaveText('Expired');
		await expect(page.getByText('Renewed by', { exact: true })).toHaveCount(0);
		await expect(page.getByText('Renewed from', { exact: true })).toHaveCount(0);
		await expect(page.getByText(/Received: /).first()).toBeVisible();
		await page.getByRole('button', { name: 'Edit', exact: true }).click();
		await page.locator('input[name="renew_on"]').fill(`${currentMonth}-02`);
		await page.getByRole('button', { name: 'Save changes' }).click();
		await expect(page.getByRole('heading', { name: 'Edit authorization' })).toHaveCount(0);
		await page.goto(worklist);
		await expect(
			page
				.getByTestId('selected-month-section')
				.locator(`[data-testid="renewal-row"][data-authorization-id="${retro.id}"]`)
		).toBeVisible();
		await expect(
			section.locator(`[data-testid="renewal-row"][data-authorization-id="${retro.id}"]`)
		).toHaveCount(0);
		await page.goto(`/authorizations/${retro.id}?mode=edit`);
		await page.locator('input[name="renew_on"]').fill('');
		await page.getByRole('button', { name: 'Save changes' }).click();
		await expect(page.getByRole('heading', { name: 'Edit authorization' })).toHaveCount(0);
		await page.goto(worklist);
		await expect(
			section.locator(`[data-testid="renewal-row"][data-authorization-id="${retro.id}"]`)
		).toBeVisible();
		await expect(badge(workRow(retro.id))).toHaveText('Renewed');

		for (const reopened of [false, true]) {
			if (reopened) {
				await page.goto(`/authorizations/${renewed.id}`);
				await page.getByRole('button', { name: 'Close', exact: true }).click();
				await page.getByRole('dialog').getByRole('button', { name: 'Close authorization' }).click();
				await expect(page.getByTestId('authorization-status-badge').first()).toHaveText('Closed');
				await page.getByRole('button', { name: 'Reopen', exact: true }).click();
				await page
					.getByRole('dialog')
					.getByRole('button', { name: 'Reopen authorization' })
					.click();
				await expect(page.getByTestId('authorization-status-badge').first()).toHaveText('Expired');
			}
			await page.goto(authList);
			await expect(authRow(renewed.id).locator('span.text-red-700')).toHaveCount(0);
			await expect(authRow(control.id).locator('span.text-red-700')).toHaveCount(1);
			await page.setViewportSize({ width: 390, height: 844 });
			await expect(authCard(renewed.id).locator('dd.text-red-700')).toHaveCount(0);
			await expect(authCard(control.id).locator('dd.text-red-700')).toHaveCount(1);
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.goto(`/authorizations/${control.id}`);
			await expect(page.locator('dd.text-red-700')).toHaveCount(1);
			await page.goto(`/authorizations/${renewed.id}`);
			await expect(page.locator('dd.text-red-700')).toHaveCount(0);
		}
		const persisted = (await getAuthorization(adminDb, retro.id, today)).data!.authorization;
		expect(persisted).toMatchObject({
			is_closed: false,
			status: 'expired',
			progress: 'received',
			renew_on: null,
			end_date: endDate
		});
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('printable DIALYSIS AUTH layout, ordering, count parity, exclusions, future-month labeling, print media toolbar hiding, and viewer permissions', async ({
	page,
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await createAdminClient();
	const tag = randomUUID().slice(0, 8);
	const today = clinicToday();
	const currentMonth = yearMonthFromIsoDate(today);
	const prevMonth = shiftMonth(currentMonth, -1);
	const upcomingDate = addCalendarDays(today, 2);
	const upcomingMonth = yearMonthFromIsoDate(upcomingDate);
	const futureMonth = shiftMonth(upcomingMonth, 1);

	try {
		const [facARes, facBRes, insRes, patAdamsRes, patZetaRes] = await Promise.all([
			dbAdmin
				.from('facilities')
				.insert({ name: `PrintFacA-${tag}` })
				.select()
				.single(),
			dbAdmin
				.from('facilities')
				.insert({ name: `PrintFacB-${tag}` })
				.select()
				.single(),
			dbAdmin
				.from('insurances')
				.insert({ name: `PrintIns-${tag}` })
				.select()
				.single(),
			dbAdmin
				.from('patients')
				.insert({
					first_name: 'Alice',
					last_name: `Adams-${tag}`,
					date_of_birth: '1966-08-19',
					is_active: true
				})
				.select()
				.single(),
			dbAdmin
				.from('patients')
				.insert({
					first_name: 'Zara',
					last_name: `Zeta-${tag}`,
					date_of_birth: '1967-04-12',
					is_active: true
				})
				.select()
				.single()
		]);
		if (facARes.error || facBRes.error || insRes.error || patAdamsRes.error || patZetaRes.error) {
			throw new Error('Failed to create print fixtures');
		}
		tracker.facilityIds.push(facARes.data.id, facBRes.data.id);
		tracker.insuranceIds.push(insRes.data.id);
		tracker.patientIds.push(patAdamsRes.data.id, patZetaRes.data.id);

		const viewer = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read',
			'insurance.read'
		]);

		// Overdue approval 1 & 2 for same patient/facility/insurance -> grouped into one block with 2 rows
		await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patAdamsRes.data.id },
				fields: {
					facility_id: facARes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `000012345-${tag}`,
					member_id: `HIDDEN-MEM-1-${tag}`,
					qty: 36,
					start_date: '2026-09-01',
					end_date: '2026-10-31',
					renew_on: `${prevMonth}-10`,
					request_method: 'Fax',
					notes: `HIDDEN-NOTE-1-${tag}`
				}
			},
			AUDIT_CTX
		);
		await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patAdamsRes.data.id },
				fields: {
					facility_id: facARes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `000067890-${tag}`,
					member_id: `HIDDEN-MEM-2-${tag}`,
					qty: 24,
					start_date: '2026-10-01',
					end_date: '2026-11-30',
					renew_on: `${prevMonth}-12`,
					request_method: 'Paper',
					notes: `HIDDEN-NOTE-2-${tag}`
				}
			},
			AUDIT_CTX
		);

		// Selected-month / upcoming non-overdue approval for Zeta
		await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patZetaRes.data.id },
				fields: {
					facility_id: facARes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `000099999-${tag}`,
					member_id: `HIDDEN-MEM-3-${tag}`,
					qty: 18,
					start_date: addCalendarDays(today, -5),
					end_date: addCalendarDays(today, 40),
					renew_on: upcomingDate,
					request_method: 'Online',
					notes: `HIDDEN-NOTE-3-${tag}`
				}
			},
			AUDIT_CTX
		);

		// Different facility record (must be excluded when filtering by facA)
		await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patZetaRes.data.id },
				fields: {
					facility_id: facBRes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `OTHER-FAC-${tag}`,
					qty: 10,
					start_date: addCalendarDays(today, -5),
					end_date: addCalendarDays(today, 40),
					renew_on: upcomingDate
				}
			},
			AUDIT_CTX
		);

		const undated = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patAdamsRes.data.id },
				fields: { facility_id: facARes.data.id, insurance_id: insRes.data.id }
			},
			AUDIT_CTX
		);
		expect(undated.error).toBeNull();

		// Sign in as read-only viewer (can read worklist and print, cannot mutate)
		await signInCustom(page, viewer.email, viewer.password);

		await page.goto(
			`/authorizations/renewals?month=${upcomingMonth}&facilityId=${facARes.data.id}&insuranceId=${insRes.data.id}`
		);
		await expect(page.getByRole('button', { name: 'Mark requested' })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Received approval' })).toHaveCount(0);
		await expect(page.locator('[data-testid="renewal-row"]')).toHaveCount(4);
		await page
			.locator('[data-testid="renewal-row"]')
			.first()
			.getByRole('button', { name: /Actions for/ })
			.click();
		await expect(page.getByRole('menuitem')).toHaveText(['View history']);
		await page.keyboard.press('Escape');
		const worklistIds = (
			await page
				.locator('[data-testid="renewal-row"]')
				.evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-authorization-id'))))
		).sort((a, b) => a - b);

		// Click Print renewal list -> opens print view with matching filters and exact same record IDs
		await page.getByTestId('print-renewal-list-link').click();
		await expect(page).toHaveURL(/\/authorizations\/renewals\/print\?/);

		const doc = page.getByTestId('dialysis-auth-document');
		await expect(doc).toContainText('DIALYSIS AUTH');
		await expect(page.getByTestId('print-record-count')).toContainText('4 matching authorizations');
		await expect(doc.getByTestId('print-auth-row')).toHaveCount(4);
		const printIds = (
			await doc
				.locator('[data-testid="print-auth-row"]')
				.evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-authorization-id'))))
		).sort((a, b) => a - b);
		expect(printIds).toEqual(worklistIds);

		// Overdue section appears before selected month section
		const sections = doc.getByTestId('print-section');
		await expect(sections).toHaveCount(3);
		await expect(sections.nth(0)).toHaveAttribute('data-section-key', 'overdue');
		await expect(sections.nth(0)).toContainText('Overdue');
		await expect(sections.nth(1)).toHaveAttribute('data-section-key', 'selected_month');

		await expect(sections.nth(2)).toHaveAttribute('data-section-key', 'no_renewal_date');
		const undatedRow = sections.nth(2).getByTestId('print-auth-row');
		await expect(undatedRow).toContainText('Not requested');
		await expect(undatedRow).toContainText('—');

		// Adams has 2 rows grouped into 1 block ordered by start date with leading zeros preserved
		const overdueBlocks = sections.nth(0).getByTestId('dialysis-auth-block');
		await expect(overdueBlocks).toHaveCount(1);
		const overdueRows = overdueBlocks.first().getByTestId('print-auth-row');
		await expect(overdueRows).toHaveCount(2);
		await expect(overdueRows.nth(0)).toContainText(`000012345-${tag}`);
		await expect(overdueRows.nth(1)).toContainText(`000067890-${tag}`);

		// Other facility excluded
		const docText = (await doc.textContent()) ?? '';
		expect(docText).not.toContain(`OTHER-FAC-${tag}`);

		// Excluded fields (DOB, member ID, notes, request method, raw DB errors) never appear
		expect(docText).not.toContain('1966-08-19');
		expect(docText).not.toContain('08/19/1966');
		expect(docText).not.toContain(`HIDDEN-MEM-1-${tag}`);
		expect(docText).not.toContain(`HIDDEN-NOTE-1-${tag}`);
		expect(docText).not.toContain('Fax');
		expect(docText).not.toContain('Paper');
		expect(docText).not.toContain('Online');

		// Print media hides toolbar & main navigation while keeping DIALYSIS AUTH heading visible
		await page.emulateMedia({ media: 'print' });
		await expect(page.getByTestId('dialysis-auth-toolbar')).toBeHidden();
		await expect(doc.getByRole('heading', { name: 'DIALYSIS AUTH' })).toBeVisible();
		await page.emulateMedia({ media: 'screen' });

		// Future selected month labels non-overdue earlier record as Earlier outstanding (not Overdue)
		await page.goto(
			`/authorizations/renewals/print?month=${futureMonth}&facilityId=${facARes.data.id}&insuranceId=${insRes.data.id}&includeEarlier=true`
		);
		const futureSections = page.getByTestId('dialysis-auth-document').getByTestId('print-section');
		await expect(futureSections).toHaveCount(3);
		await expect(futureSections.nth(0)).toHaveAttribute('data-section-key', 'overdue');
		await expect(futureSections.nth(1)).toHaveAttribute('data-section-key', 'earlier_outstanding');
		await expect(futureSections.nth(1)).toContainText('Earlier outstanding');
		await expect(futureSections.nth(1)).toContainText(`000099999-${tag}`);

		for (const path of ['/authorizations/renewals', '/authorizations/renewals/print']) {
			expect((await page.request.get(`${path}?status=active`)).status()).toBe(400);
			expect(
				(await page.request.get(`${path}?progress=received&renewalStatus=renewed`)).status()
			).toBe(400);
		}
		await page.goto(
			`/authorizations/renewals/print?month=${futureMonth}&facilityId=${facARes.data.id}&progress=received`
		);
		const noDateSection = page.locator('[data-section-key="no_renewal_date"]');
		await expect(noDateSection).toContainText(
			'No authorizations without a renewal date match your filters.'
		);
		const returnLink = page.getByRole('link', { name: /back to renewals/i });
		await expect(returnLink).toHaveAttribute('href', /renewalStatus=renewed/);
		await expect(returnLink).not.toHaveAttribute('href', /progress=/);

		// Direct POST to renewal mutation action as read-only viewer returns 403
		const formBody = new URLSearchParams({
			id: '1',
			expected_updated_at: '2026-12-16T00:00:00.000000+00:00'
		}).toString();
		const postRes = await page.request.post('/authorizations/renewals?/request', {
			headers: {
				'content-type': 'application/x-www-form-urlencoded',
				origin: new URL(page.url()).origin
			},
			data: formBody
		});
		expect(postRes.status()).toBe(403);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('direct action permissions and a patient archived after approval form load', async ({
	browser,
	page,
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await createAdminClient();
	const tag = randomUUID().slice(0, 8);
	const today = clinicToday();

	try {
		const [facRes, insRes, patRes] = await Promise.all([
			dbAdmin
				.from('facilities')
				.insert({ name: `PermFac-${tag}` })
				.select()
				.single(),
			dbAdmin
				.from('insurances')
				.insert({ name: `PermIns-${tag}` })
				.select()
				.single(),
			dbAdmin
				.from('patients')
				.insert({
					first_name: 'Perm',
					last_name: `Check-${tag}`,
					date_of_birth: '1978-05-10',
					is_active: true
				})
				.select()
				.single()
		]);
		if (facRes.error || insRes.error || patRes.error) {
			throw new Error('Failed to create permission test fixtures');
		}
		tracker.facilityIds.push(facRes.data.id);
		tracker.insuranceIds.push(insRes.data.id);
		tracker.patientIds.push(patRes.data.id);

		// Open eligible authorization for receive denial test
		const openAuthRes = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patRes.data.id },
				fields: {
					facility_id: facRes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `OPEN-PERM-${tag}`,
					qty: 30,
					start_date: addCalendarDays(today, -20),
					end_date: addCalendarDays(today, 40),
					renew_on: today,
					request_method: 'Online'
				}
			},
			AUDIT_CTX
		);
		expect(openAuthRes.error).toBeNull();
		const openAuthId = openAuthRes.data!;
		const openAuthDetail = await getAuthorization(adminDb, openAuthId, today);

		// A recorded approval exercises reset permissions.
		const predAuthRes = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patRes.data.id },
				fields: {
					facility_id: facRes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `PRED-PERM-${tag}`,
					qty: 30,
					start_date: addCalendarDays(today, -60),
					end_date: addCalendarDays(today, -1),
					renew_on: addCalendarDays(today, -10),
					request_method: 'Fax'
				}
			},
			AUDIT_CTX
		);
		expect(predAuthRes.error).toBeNull();
		const predAuthId = predAuthRes.data!;
		const predDetailBefore = await getAuthorization(adminDb, predAuthId, today);
		const succRes = await receiveAuthorizationRenewal(
			adminDb,
			{
				id: predAuthId,
				expectedUpdatedAt: predDetailBefore.data!.authorization.updated_at,
				fields: {
					facility_id: facRes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `SUCC-PERM-${tag}`,
					qty: 36,
					start_date: today,
					end_date: addCalendarDays(today, 90),
					renew_on: addCalendarDays(today, 75)
				}
			},
			AUDIT_CTX
		);
		expect(succRes.error).toBeNull();
		const predAfterReceive = await getAuthorization(adminDb, predAuthId, today);

		// User 1: has authorization.update (and delete) but NOT authorization.create -> receive must be 403
		const updateWithoutCreate = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read',
			'insurance.read',
			'authorization.update',
			'authorization.delete'
		]);

		const viewer = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read',
			'insurance.read'
		]);

		const ctx1 = await browser.newContext();
		try {
			const page1 = await ctx1.newPage();
			await signInCustom(page1, updateWithoutCreate.email, updateWithoutCreate.password);
			const headers = {
				'content-type': 'application/x-www-form-urlencoded',
				origin: new URL(page1.url()).origin
			};
			const receiveBody = new URLSearchParams({
				id: String(openAuthId),
				expected_updated_at: openAuthDetail.data!.authorization.updated_at,
				facility_id: String(facRes.data.id),
				insurance_id: String(insRes.data.id),
				auth_number: `DENIED-REC-${tag}`,
				qty: '36',
				start_date: today,
				end_date: addCalendarDays(today, 90),
				renew_on: addCalendarDays(today, 75)
			}).toString();

			const worklistReceiveRes = await page1.request.post('/authorizations/renewals?/receive', {
				headers,
				data: receiveBody
			});
			expect(worklistReceiveRes.status()).toBe(403);

			const detailReceiveRes = await page1.request.post(`/authorizations/${openAuthId}?/receive`, {
				headers,
				data: receiveBody
			});
			expect(detailReceiveRes.status()).toBe(403);
		} finally {
			await ctx1.close();
		}

		// Confirm openAuthId was not closed or renewed
		const openAuthAfter = await getAuthorization(adminDb, openAuthId, today);
		expect(openAuthAfter.data?.authorization.is_closed).toBe(false);
		expect(openAuthAfter.data?.authorization.renewal_received_at).toBeNull();
		expect(openAuthAfter.data?.authorization).not.toHaveProperty('successor_id');

		const ctx2 = await browser.newContext();
		try {
			const reader = await ctx2.newPage();
			await signInCustom(reader, viewer.email, viewer.password);
			const headers = {
				'content-type': 'application/x-www-form-urlencoded',
				origin: new URL(reader.url()).origin
			};
			for (const path of ['/authorizations/renewals', `/authorizations/${predAuthId}`]) {
				const reset = await reader.request.post(`${path}?/resetToRequested`, {
					headers,
					data: new URLSearchParams({
						id: String(predAuthId),
						expected_updated_at: predAfterReceive.data!.authorization.updated_at
					}).toString()
				});
				expect(reset.status()).toBe(403);
			}
		} finally {
			await ctx2.close();
		}

		const predStillReceived = await getAuthorization(adminDb, predAuthId, today);
		expect(predStillReceived.data?.authorization).toMatchObject({
			is_closed: false,
			renewal_received_at: predAfterReceive.data?.authorization.renewal_received_at
		});
		expect(
			(await getAuthorization(adminDb, succRes.data!, today)).data?.authorization.progress
		).toBe('not_requested');

		await signIn(page, 'admin');
		await page.goto(`/authorizations/renewals?receive=${openAuthId}`);
		const form = page.getByTestId('receive-renewal-form');
		await expect(form).toBeVisible();
		const archived = await dbAdmin
			.from('patients')
			.update({ is_active: false })
			.eq('id', patRes.data.id);
		expect(archived.error).toBeNull();
		await form.getByRole('button', { name: 'Save approval' }).click();
		await expect(page.getByText(/archived patient/i).first()).toBeVisible();
		expect(
			(await getAuthorization(adminDb, openAuthId, today)).data?.authorization.renewal_received_at
		).toBeNull();
		expect(
			(await dbAdmin.from('authorizations').select('id').eq('patient_id', patRes.data.id)).data
		).toHaveLength(3);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});
