import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { addCalendarDays, yearMonthFromIsoDate } from '../../src/lib/authorization/dates';
import { clinicToday } from '../../src/lib/server/clinicDate';
import {
	createAuthorization,
	getAuthorization,
	receiveAuthorizationRenewal,
	requestAuthorizationRenewal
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

async function deletePatientAuthorizationsLeafFirst(
	dbAdmin: SupabaseClient<Database>,
	patientId: number
) {
	const { data: rows, error } = await dbAdmin
		.from('authorizations')
		.select('id, renewed_from_id')
		.eq('patient_id', patientId);
	if (error) throw error;

	const remaining = new Map((rows ?? []).map((r) => [r.id, r.renewed_from_id]));
	while (remaining.size > 0) {
		const referenced = new Set<number>();
		for (const predId of remaining.values()) {
			if (predId !== null && remaining.has(predId)) {
				referenced.add(predId);
			}
		}
		const leaves = [...remaining.keys()].filter((id) => !referenced.has(id));
		if (leaves.length === 0) {
			throw new Error(`Cycle resolving authorization cleanup for patient ${patientId}`);
		}
		const { error: delErr } = await dbAdmin.from('authorizations').delete().in('id', leaves);
		if (delErr) throw delErr;
		for (const id of leaves) remaining.delete(id);
	}
}

async function cleanupTracker(dbAdmin: SupabaseClient<Database>, tracker: CleanupTracker) {
	for (const patientId of tracker.patientIds) {
		await deletePatientAuthorizationsLeafFirst(dbAdmin, patientId);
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

test('worklist defaults, grouping, filters, request/undo, receive without request, and close without renewal', async ({
	page,
	dbAdmin
}) => {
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
		// Pending approval record must NEVER appear on renewal worklist even with renew_on set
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
			'Status',
			'Actions'
		]);
		await expect(earlierSection.locator('table')).not.toContainText(`MEM-E-${tag}`);
		await expect(earlierSection.locator('[data-testid="renewal-progress-badge"]')).toHaveCount(0);
		await expect(earlierSection.locator('[data-testid="overdue-badge"]')).toHaveCount(0);
		await expect(earlierSection.locator('[data-testid="starts-in-future-badge"]')).toHaveCount(0);
		await expect(earlierSection.getByRole('button', { name: 'Mark requested' })).toHaveCount(0);
		await expect(earlierSection.getByRole('button', { name: 'Receive renewal' })).toHaveCount(0);
		await expect(earlierSection.getByRole('button', { name: 'Close without renewal' })).toHaveCount(
			0
		);
		await expect(earlierSection.getByRole('link', { name: 'View history' })).toHaveCount(0);

		const initialEarlierRow = earlierSection
			.locator(`[data-testid="renewal-row"][data-authorization-id="${earlierAuth.data}"]`)
			.first();
		await expect(initialEarlierRow.locator('td').nth(1)).toHaveText(`RenFacA-${tag}`);
		await expect(initialEarlierRow.locator('td').nth(2)).toHaveText(`RenInsA-${tag}`);
		await expect(initialEarlierRow.getByTestId('authorization-status-badge')).toHaveText('Expired');

		// Uncheck Include earlier -> earlier section disappears and URL preserves includeEarlier=false across reload
		await page.locator('input[name="includeEarlier"]').uncheck();
		await expect(page).toHaveURL(/includeEarlier=false/);
		await expect(page.getByTestId('earlier-outstanding-section')).toHaveCount(0);
		await page.reload();
		await expect(page.locator('input[name="includeEarlier"]')).not.toBeChecked();

		// Re-check Include earlier and browse future month to verify non-overdue earlier labeling
		await page.locator('input[name="includeEarlier"]').check();
		await page.goto(
			`/authorizations/renewals?month=${futureBrowseMonth}&facilityId=${facARes.data.id}`
		);
		await expect(page.getByTestId('earlier-outstanding-section')).toContainText(`00222-${tag}`);
		await expect(page.getByTestId('earlier-outstanding-section')).toContainText('not yet overdue');

		// Return to current month filtered to facility A for request/undo & receive workflow
		await page.goto(
			`/authorizations/renewals?month=${upcomingMonth}&facilityId=${facARes.data.id}`
		);

		// Mark requested -> Requested stays visible -> Undo requested restores prior display status
		const earlierRow = page
			.locator(`[data-testid="renewal-row"][data-authorization-id="${earlierAuth.data}"]`)
			.first();
		await earlierRow.getByRole('button', { name: /Actions for/ }).click();
		await page.getByRole('menuitem', { name: 'Mark requested', exact: true }).click();
		await expect(page.getByText('Renewal marked as requested.')).toBeVisible();
		// Expired takes priority over Requested in the single display badge
		await expect(earlierRow.getByTestId('authorization-status-badge')).toHaveText('Expired');

		// Non-expired row transitions its single display badge to Requested and back on Undo requested
		const currentRow = page
			.locator(`[data-testid="renewal-row"][data-authorization-id="${currentAuth.data}"]`)
			.first();
		await currentRow.getByRole('button', { name: /Actions for/ }).click();
		await page.getByRole('menuitem', { name: 'Mark requested', exact: true }).click();
		await expect(currentRow.getByTestId('authorization-status-badge')).toHaveText('Requested');
		await currentRow.getByRole('button', { name: /Actions for/ }).click();
		await page.getByRole('menuitem', { name: 'Undo requested', exact: true }).click();
		await expect(currentRow.getByTestId('authorization-status-badge')).not.toHaveText('Requested');

		// Filter by progress=requested keeps requested earlierAuth record
		await page.locator('select[name="progress"]').selectOption('requested');
		await expect(page).toHaveURL(/progress=requested/);
		await expect(
			page.locator(`[data-testid="renewal-row"][data-authorization-id="${earlierAuth.data}"]`)
		).toBeVisible();

		// Undo requested via kebab menu; wait for the undo result before clearing filter
		await earlierRow.getByRole('button', { name: /Actions for/ }).click();
		await page.getByRole('menuitem', { name: 'Undo requested', exact: true }).click();
		await expect(page.getByText('Renewal request undone.')).toBeVisible();
		await expect(
			page.locator(`[data-testid="renewal-row"][data-authorization-id="${earlierAuth.data}"]`)
		).toHaveCount(0);
		await page.locator('select[name="progress"]').selectOption('');
		await expect(page).not.toHaveURL(/progress=requested/);
		await expect(earlierRow).toBeVisible();

		// Receive renewal WITHOUT prior request via kebab menu -> prefilled form, auto-fills request timestamp, closes predecessor, refreshes worklist
		await earlierRow.getByRole('button', { name: /Actions for/ }).click();
		await page.getByRole('menuitem', { name: 'Receive renewal', exact: true }).click();
		const receiveForm = page.getByTestId('receive-renewal-form');
		await expect(receiveForm).toBeVisible();
		await expect(receiveForm.getByTestId('receive-without-request-notice')).toBeVisible();
		await expect(receiveForm.locator('input[name="member_id"]')).toHaveValue(`MEM-E-${tag}`);
		await expect(receiveForm.locator('textarea[name="notes"]')).toHaveValue(
			`Carryover note ${tag}`
		);

		await receiveForm.locator('input[name="auth_number"]').fill(`00111-NEXT-${tag}`);
		await receiveForm.locator('input[name="qty"]').fill('40');
		await receiveForm.locator('input[name="start_date"]').fill(today);
		await receiveForm.locator('input[name="end_date"]').fill(addCalendarDays(today, 90));
		await receiveForm.locator('input[name="renew_on"]').fill(nextMonthRenewDate);
		await receiveForm.getByRole('button', { name: 'Save received renewal' }).click();

		// Banner shows link to newly created approval & predecessor; URL drops receive= and shows no error
		const banner = page.getByTestId('recent-receipt-banner');
		await expect(banner).toBeVisible();
		await expect(banner).toContainText(`00111-NEXT-${tag}`);
		await expect(banner.getByTestId('view-new-successor-link')).toBeVisible();
		await expect(banner.getByTestId('view-closed-predecessor-link')).toBeVisible();
		await expect(page).not.toHaveURL(/[?&]receive=/);
		await expect(page.getByTestId('receive-target-error')).toHaveCount(0);
		await expect(page.getByTestId('receive-renewal-form')).toHaveCount(0);
		await expect(
			page.locator(`[data-testid="renewal-row"][data-authorization-id="${earlierAuth.data}"]`)
		).toHaveCount(0);

		// Verify predecessor was closed and both request & receipt timestamps populated
		const predAfter = await getAuthorization(adminDb, earlierAuth.data!, today);
		expect(predAfter.data?.authorization.is_closed).toBe(true);
		expect(predAfter.data?.authorization.renewal_requested_at).not.toBeNull();
		expect(predAfter.data?.authorization.renewal_received_at).not.toBeNull();
		const successorId = predAfter.data!.authorization.successor_id!;
		expect(successorId).toBeGreaterThan(0);

		// Successor appears under its own renewal month in the worklist
		await page.goto(`/authorizations/renewals?month=${nextMonth}&facilityId=${facARes.data.id}`);
		const nextMonthSection = page.getByTestId('selected-month-section');
		await expect(nextMonthSection).toBeVisible();
		const successorRow = nextMonthSection
			.locator(`[data-testid="renewal-row"][data-authorization-id="${successorId}"]`)
			.first();
		await expect(successorRow).toBeVisible();
		await expect(successorRow).toContainText(`00111-NEXT-${tag}`);

		// Close without renewal via kebab menu removes closeAuth from facility B worklist
		await page.goto(`/authorizations/renewals?month=${currentMonth}&facilityId=${facBRes.data.id}`);
		const closeRow = page
			.locator(`[data-testid="renewal-row"][data-authorization-id="${closeAuth.data}"]`)
			.first();
		await closeRow.getByRole('button', { name: /Actions for/ }).click();
		await page.getByRole('menuitem', { name: 'Close without renewal', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Close without renewal' }).click();
		await expect(
			page.locator(`[data-testid="renewal-row"][data-authorization-id="${closeAuth.data}"]`)
		).toHaveCount(0);

		// Mobile cards omit Member ID, show single badge, and expose actions inside kebab menu
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`/authorizations/renewals?month=${nextMonth}&facilityId=${facARes.data.id}`);
		const mobileCard = page
			.locator(`[data-testid="renewal-card"][data-authorization-id="${successorId}"]`)
			.first();
		await expect(mobileCard).toBeVisible();
		await expect(mobileCard).not.toContainText('Member ID');
		await expect(mobileCard).not.toContainText(`MEM-E-${tag}`);
		await expect(mobileCard.getByTestId('authorization-status-badge')).toBeVisible();
		await expect(mobileCard.locator('[data-testid="renewal-progress-badge"]')).toHaveCount(0);
		await mobileCard.getByRole('button', { name: /Actions for/ }).click();
		await expect(page.getByRole('menuitem', { name: 'Mark requested', exact: true })).toBeVisible();
		await expect(
			page.getByRole('menuitem', { name: 'Receive renewal', exact: true })
		).toBeVisible();
		await expect(
			page.getByRole('menuitem', { name: 'Close without renewal', exact: true })
		).toBeVisible();
		await expect(page.getByRole('menuitem', { name: 'View history', exact: true })).toBeVisible();
		await page.setViewportSize({ width: 1280, height: 720 });
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('detail early renewal, undo receipt, corrected replacement, multi-generation safeguard, and archived patient restrictions', async ({
	page,
	dbAdmin
}) => {
	const tracker = createTracker();
	const adminDb = await createAdminClient();
	const tag = randomUUID().slice(0, 8);
	const today = clinicToday();

	try {
		const [facRes, insRes, patRes, archivedPatRes] = await Promise.all([
			dbAdmin
				.from('facilities')
				.insert({ name: `DetailFac-${tag}` })
				.select()
				.single(),
			dbAdmin
				.from('insurances')
				.insert({ name: `DetailIns-${tag}` })
				.select()
				.single(),
			dbAdmin
				.from('patients')
				.insert({
					first_name: 'Chain',
					last_name: `Patient-${tag}`,
					date_of_birth: '1975-01-15',
					is_active: true
				})
				.select()
				.single(),
			dbAdmin
				.from('patients')
				.insert({
					first_name: 'Archived',
					last_name: `Patient-${tag}`,
					date_of_birth: '1974-02-20',
					is_active: true
				})
				.select()
				.single()
		]);
		if (facRes.error || insRes.error || patRes.error || archivedPatRes.error) {
			throw new Error('Failed to create detail renewal fixtures');
		}
		tracker.facilityIds.push(facRes.data.id);
		tracker.insuranceIds.push(insRes.data.id);
		tracker.patientIds.push(patRes.data.id, archivedPatRes.data.id);

		// Create generation A with future renewal date (tests early renewal directly from detail)
		const authARes = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: patRes.data.id },
				fields: {
					facility_id: facRes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `GEN-A-${tag}`,
					member_id: `MEM-A-${tag}`,
					qty: 30,
					start_date: today,
					end_date: addCalendarDays(today, 90),
					renew_on: addCalendarDays(today, 75),
					request_method: 'Online',
					notes: 'Gen A notes'
				}
			},
			AUDIT_CTX
		);
		expect(authARes.error).toBeNull();
		const authAId = authARes.data!;

		// Create archived patient's requested authorization before archiving patient
		const archAuthRes = await createAuthorization(
			adminDb,
			{
				patient: { mode: 'existing', patientId: archivedPatRes.data.id },
				fields: {
					facility_id: facRes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `ARCH-${tag}`,
					qty: 20,
					start_date: addCalendarDays(today, -30),
					end_date: addCalendarDays(today, 30),
					renew_on: today,
					request_method: 'Fax'
				}
			},
			AUDIT_CTX
		);
		const archAuthId = archAuthRes.data!;
		const archDetail = await getAuthorization(adminDb, archAuthId, today);
		await requestAuthorizationRenewal(
			adminDb,
			{ id: archAuthId, expectedUpdatedAt: archDetail.data!.authorization.updated_at },
			AUDIT_CTX
		);
		await dbAdmin.from('patients').update({ is_active: false }).eq('id', archivedPatRes.data.id);

		await signIn(page, 'admin');

		// 1. Receive early renewal B directly from A's detail page
		await page.goto(`/authorizations/${authAId}`);
		await page.getByRole('button', { name: 'Receive renewal' }).click();
		const form = page.getByTestId('receive-renewal-form');
		await form.locator('input[name="auth_number"]').fill(`GEN-B-${tag}`);
		await form.locator('input[name="qty"]').fill('36');
		await form.locator('input[name="start_date"]').fill(addCalendarDays(today, 91));
		await form.locator('input[name="end_date"]').fill(addCalendarDays(today, 180));
		await form.locator('input[name="renew_on"]').fill(addCalendarDays(today, 165));
		await form.getByRole('button', { name: 'Save received renewal' }).click();

		// Redirects to newly created B detail page showing predecessor link to A
		await page.waitForURL(
			(url) =>
				/^\/authorizations\/\d+$/.test(url.pathname) &&
				url.pathname !== `/authorizations/${authAId}`
		);
		const authBId = Number(new URL(page.url()).pathname.split('/').pop());
		expect(authBId).not.toBe(authAId);
		await expect(page.getByText(`GEN-B-${tag}`)).toBeVisible();
		await expect(page.getByTestId('renewal-links')).toContainText(`GEN-A-${tag}`);

		// 2. Receive generation C from B so chain is A -> B -> C
		const detailB = await getAuthorization(adminDb, authBId, today);
		const authCRes = await receiveAuthorizationRenewal(
			adminDb,
			{
				id: authBId,
				expectedUpdatedAt: detailB.data!.authorization.updated_at,
				fields: {
					facility_id: facRes.data.id,
					insurance_id: insRes.data.id,
					auth_number: `GEN-C-${tag}`,
					qty: 36,
					start_date: addCalendarDays(today, 181),
					end_date: addCalendarDays(today, 270),
					renew_on: addCalendarDays(today, 255)
				}
			},
			AUDIT_CTX
		);
		expect(authCRes.error).toBeNull();

		// 3. Multi-generation safeguard on A: Undo receipt hidden and safeguard message points to successor B
		await page.goto(`/authorizations/${authAId}`);
		await expect(page.getByRole('button', { name: 'Undo receipt' })).toHaveCount(0);
		await expect(page.getByTestId('undo-receipt-blocked-notice')).toContainText(
			'Reverse the later renewal receipt on the successor first'
		);

		// 4. Reverse B -> C first from B's detail page
		await page
			.getByTestId('undo-receipt-blocked-notice')
			.getByRole('link', { name: 'Open successor approval' })
			.click();
		await expect(page).toHaveURL(new RegExp(`/authorizations/${authBId}$`));
		await page.getByRole('button', { name: 'Undo receipt' }).click();
		await expect(page.getByRole('dialog')).toContainText(`GEN-C-${tag}`);
		await page.getByRole('dialog').getByRole('button', { name: 'Undo receipt' }).click();
		await expect(page.getByTestId('authorization-status-badge').first()).toHaveText('Requested');

		// 5. Notice B is now Requested, so A still blocks undo receipt until B's request is undone
		await page.goto(`/authorizations/${authAId}`);
		await expect(page.getByRole('button', { name: 'Undo receipt' })).toHaveCount(0);
		await expect(page.getByTestId('undo-receipt-blocked-notice')).toContainText(
			'Undo the successor renewal request first'
		);

		// Undo B's request, then undo A -> B receipt and create corrected B2
		await page.goto(`/authorizations/${authBId}`);
		await page.getByRole('button', { name: 'Undo requested' }).click();
		await expect(page.getByTestId('authorization-status-badge').first()).toHaveText('Active');

		await page.goto(`/authorizations/${authAId}`);
		await page.getByRole('button', { name: 'Undo receipt' }).click();
		await expect(page.getByRole('dialog')).toContainText(`GEN-B-${tag}`);
		await expect(page.getByRole('dialog')).toContainText(`GEN-A-${tag}`);
		await page.getByRole('dialog').getByRole('button', { name: 'Undo receipt' }).click();
		await expect(page.getByTestId('authorization-status-badge').first()).toHaveText('Requested');

		// Receive corrected successor B2 from A
		await page.getByRole('button', { name: 'Receive renewal' }).click();
		const correctedForm = page.getByTestId('receive-renewal-form');
		await correctedForm.locator('input[name="auth_number"]').fill(`GEN-B2-${tag}`);
		await correctedForm.locator('input[name="qty"]').fill('42');
		await correctedForm.locator('input[name="start_date"]').fill(addCalendarDays(today, 91));
		await correctedForm.locator('input[name="end_date"]').fill(addCalendarDays(today, 180));
		await correctedForm.locator('input[name="renew_on"]').fill(addCalendarDays(today, 165));
		await correctedForm.getByRole('button', { name: 'Save received renewal' }).click();
		await page.waitForURL(
			(url) =>
				/^\/authorizations\/\d+$/.test(url.pathname) &&
				url.pathname !== `/authorizations/${authAId}`
		);
		await expect(page.getByText(`GEN-B2-${tag}`)).toBeVisible();

		// 6. Archived patient restrictions on detail page
		await page.goto(`/authorizations/${archAuthId}`);
		await expect(page.getByTestId('archived-patient-warning')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Receive renewal' })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Undo requested' })).toBeVisible();
		await page.getByRole('button', { name: 'Undo requested' }).click();
		await expect(page.getByTestId('authorization-status-badge').first()).toHaveText('Renewal due');
		await expect(page.getByRole('button', { name: 'Mark requested' })).toHaveCount(0);

		// 7. Archived patient direct route POST rejections (request and receive on worklist + detail)
		const archAfterUndo = await getAuthorization(adminDb, archAuthId, today);
		const archUpdatedAt = archAfterUndo.data!.authorization.updated_at;
		const postHeaders = {
			'content-type': 'application/x-www-form-urlencoded',
			origin: new URL(page.url()).origin,
			accept: 'application/json'
		};

		const archWorklistReqRes = await page.request.post('/authorizations/renewals?/request', {
			headers: postHeaders,
			data: new URLSearchParams({
				id: String(archAuthId),
				expected_updated_at: archUpdatedAt
			}).toString()
		});
		const archWorklistReqJson = (await archWorklistReqRes.json()) as {
			type?: string;
			status?: number;
			data?: unknown;
		};
		expect(archWorklistReqJson.type).toBe('failure');
		expect(archWorklistReqJson.status).toBe(409);
		expect(String(archWorklistReqJson.data)).toContain('archived_patient');

		const archDetailReqRes = await page.request.post(`/authorizations/${archAuthId}?/request`, {
			headers: postHeaders,
			data: new URLSearchParams({
				id: String(archAuthId),
				expected_updated_at: archUpdatedAt
			}).toString()
		});
		const archDetailReqJson = (await archDetailReqRes.json()) as {
			type?: string;
			status?: number;
			data?: unknown;
		};
		expect(archDetailReqJson.type).toBe('failure');
		expect(archDetailReqJson.status).toBe(409);
		expect(String(archDetailReqJson.data)).toContain('archived_patient');

		const archReceivePayload = new URLSearchParams({
			id: String(archAuthId),
			expected_updated_at: archUpdatedAt,
			facility_id: String(facRes.data.id),
			insurance_id: String(insRes.data.id),
			auth_number: `ARCH-BLOCKED-${tag}`,
			qty: '20',
			start_date: today,
			end_date: addCalendarDays(today, 60),
			renew_on: addCalendarDays(today, 45)
		}).toString();

		const archWorklistReceiveRes = await page.request.post('/authorizations/renewals?/receive', {
			headers: postHeaders,
			data: archReceivePayload
		});
		const archWorklistReceiveJson = (await archWorklistReceiveRes.json()) as {
			type?: string;
			status?: number;
			data?: unknown;
		};
		expect(archWorklistReceiveJson.type).toBe('failure');
		expect(archWorklistReceiveJson.status).toBe(409);
		expect(String(archWorklistReceiveJson.data)).toContain('archived_patient');

		const archDetailReceiveRes = await page.request.post(`/authorizations/${archAuthId}?/receive`, {
			headers: postHeaders,
			data: archReceivePayload
		});
		const archDetailReceiveJson = (await archDetailReceiveRes.json()) as {
			type?: string;
			status?: number;
			data?: unknown;
		};
		expect(archDetailReceiveJson.type).toBe('failure');
		expect(archDetailReceiveJson.status).toBe(409);
		expect(String(archDetailReceiveJson.data)).toContain('archived_patient');

		// Confirm archived patient authorization remained open, unrequested, and without a successor
		const archCheck = await getAuthorization(adminDb, archAuthId, today);
		expect(archCheck.data?.authorization.is_closed).toBe(false);
		expect(archCheck.data?.authorization.renewal_requested_at).toBeNull();
		expect(archCheck.data?.authorization.renewal_received_at).toBeNull();
		expect(archCheck.data?.authorization.successor_id).toBeNull();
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

		// Sign in as read-only viewer (can read worklist and print, cannot mutate)
		await signInCustom(page, viewer.email, viewer.password);

		await page.goto(
			`/authorizations/renewals?month=${upcomingMonth}&facilityId=${facARes.data.id}&insuranceId=${insRes.data.id}`
		);
		await expect(page.getByRole('button', { name: 'Mark requested' })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Receive renewal' })).toHaveCount(0);
		await expect(page.locator('[data-testid="renewal-row"]')).toHaveCount(3);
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
		await expect(page.getByTestId('print-record-count')).toContainText('3 matching authorizations');
		await expect(doc.getByTestId('print-auth-row')).toHaveCount(3);
		const printIds = (
			await doc
				.locator('[data-testid="print-auth-row"]')
				.evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-authorization-id'))))
		).sort((a, b) => a - b);
		expect(printIds).toEqual(worklistIds);

		// Overdue section appears before selected month section
		const sections = doc.getByTestId('print-section');
		await expect(sections).toHaveCount(2);
		await expect(sections.nth(0)).toHaveAttribute('data-section-key', 'overdue');
		await expect(sections.nth(0)).toContainText('Overdue');
		await expect(sections.nth(1)).toHaveAttribute('data-section-key', 'selected_month');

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
		await expect(futureSections).toHaveCount(2);
		await expect(futureSections.nth(0)).toHaveAttribute('data-section-key', 'overdue');
		await expect(futureSections.nth(1)).toHaveAttribute('data-section-key', 'earlier_outstanding');
		await expect(futureSections.nth(1)).toContainText('Earlier outstanding');
		await expect(futureSections.nth(1)).toContainText(`000099999-${tag}`);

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

test('direct POST denial for receive without create and undoReceipt without delete', async ({
	browser,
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

		// Received predecessor + live successor for undoReceipt denial test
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

		// User 2: has authorization.update (and create) but NOT authorization.delete -> undoReceipt must be 403
		const updateWithoutDelete = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'patient.read',
			'insurance.read',
			'authorization.update',
			'authorization.create'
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
		expect(openAuthAfter.data?.authorization.successor_id).toBeNull();

		const ctx2 = await browser.newContext();
		try {
			const page2 = await ctx2.newPage();
			await signInCustom(page2, updateWithoutDelete.email, updateWithoutDelete.password);
			const headers = {
				'content-type': 'application/x-www-form-urlencoded',
				origin: new URL(page2.url()).origin
			};
			const undoReceiptRes = await page2.request.post(
				`/authorizations/${predAuthId}?/undoReceipt`,
				{
					headers,
					data: new URLSearchParams({
						id: String(predAuthId),
						expected_updated_at: predAfterReceive.data!.authorization.updated_at,
						successor_id: String(predAfterReceive.data!.authorization.successor_id!),
						successor_expected_updated_at:
							predAfterReceive.data!.authorization.successor_updated_at!,
						confirm_undo: 'true'
					}).toString()
				}
			);
			expect(undoReceiptRes.status()).toBe(403);
		} finally {
			await ctx2.close();
		}

		// Confirm received predecessor and successor remain intact
		const predStillReceived = await getAuthorization(adminDb, predAuthId, today);
		expect(predStillReceived.data?.authorization.is_closed).toBe(true);
		expect(predStillReceived.data?.authorization.renewal_received_at).not.toBeNull();
		expect(predStillReceived.data?.authorization.successor_id).toBe(succRes.data);
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});
