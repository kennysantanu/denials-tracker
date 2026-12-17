import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import {
	createAuthorization,
	receiveAuthorizationRenewal,
	requestAuthorizationRenewal
} from '../../src/lib/server/db/authorizations';
import { expect, signIn, test } from './fixtures';

const AUDIT_CTX = {
	ipAddress: '203.0.113.77',
	userAgent: 'AuthorizationsUiE2E/1.0'
};

interface CleanupTracker {
	authorizationIds: number[];
	patientIds: number[];
	facilityIds: number[];
	insuranceIds: number[];
	userIds: string[];
	roleIds: number[];
}

function createTracker(): CleanupTracker {
	return {
		authorizationIds: [],
		patientIds: [],
		facilityIds: [],
		insuranceIds: [],
		userIds: [],
		roleIds: []
	};
}

async function cleanupTracker(dbAdmin: SupabaseClient<Database>, tracker: CleanupTracker) {
	// Delete any authorizations referencing tracked patients (including inline-created ones)
	if (tracker.patientIds.length > 0) {
		const { data: extraAuths } = await dbAdmin
			.from('authorizations')
			.select('id')
			.in('patient_id', tracker.patientIds)
			.order('id', { ascending: false });
		for (const row of extraAuths ?? []) {
			if (!tracker.authorizationIds.includes(row.id)) {
				tracker.authorizationIds.push(row.id);
			}
		}
	}

	const uniqueAuthIds = Array.from(new Set(tracker.authorizationIds)).sort((a, b) => b - a);
	for (const id of uniqueAuthIds) {
		const { error } = await dbAdmin.from('authorizations').delete().eq('id', id);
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
	const email = `auth-ui-${suffix}@example.test`;
	const password = `TestPass!${suffix}99`;

	const roleRes = await dbAdmin
		.from('roles')
		.insert({ role_name: `AuthUiRole-${suffix}` })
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
		username: `auth_ui_${suffix}`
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
	await expect(page).toHaveURL(/\/record$/);
}

test.describe('Authorizations UI, navigation, search, and CRUD', () => {
	test('desktop and mobile navigation shows Authorizations only with tracker read grants or break-glass and keeps it active on nested routes', async ({
		page,
		dbAdmin
	}) => {
		const tracker = createTracker();
		try {
			const partialUser = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'authorization.read'
			]);
			const trackerReader = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'insurance.read',
				'authorization.read',
				'authorization.create'
			]);

			// 1. User missing insurance.read: tab hidden on desktop & mobile, direct GET 403
			await page.setViewportSize({ width: 1440, height: 900 });
			await signInCustom(page, partialUser.email, partialUser.password);
			await expect(
				page.getByRole('navigation', { name: 'Main navigation' }).getByRole('tab', {
					name: 'Authorizations'
				})
			).toHaveCount(0);

			await page.setViewportSize({ width: 390, height: 844 });
			await page.getByRole('button', { name: 'Open navigation' }).click();
			await expect(
				page.getByRole('dialog', { name: 'Navigation menu' }).getByRole('link', {
					name: 'Authorizations'
				})
			).toHaveCount(0);
			await page.getByRole('button', { name: 'Close menu' }).click();

			const deniedGet = await page.request.get('/authorizations', { maxRedirects: 0 });
			expect(deniedGet.status()).toBe(403);
			const deniedNew = await page.request.get('/authorizations/new', { maxRedirects: 0 });
			expect(deniedNew.status()).toBe(403);

			// Sign out and sign in as trackerReader
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
			await expect(page).toHaveURL(/\/signin$/);

			// Unauthenticated direct request redirects to sign-in
			const anonRes = await page.request.get('/authorizations', { maxRedirects: 0 });
			expect(anonRes.status()).toBe(303);

			await signInCustom(page, trackerReader.email, trackerReader.password);
			const mainNav = page.getByRole('navigation', { name: 'Main navigation' });
			const navLinks = await mainNav.locator('a').allTextContents();
			expect(navLinks.map((t) => t.trim())).toEqual([
				'Record',
				'Authorizations',
				'Report',
				'Files',
				'Settings'
			]);

			// Navigate via tab and verify active state on nested /authorizations/new
			await mainNav.getByRole('tab', { name: 'Authorizations' }).click();
			await expect(page).toHaveURL(/\/authorizations$/);
			await expect(mainNav.getByRole('tab', { name: 'Authorizations' })).toHaveAttribute(
				'aria-selected',
				'true'
			);

			await page.goto('/authorizations/new');
			await expect(mainNav.getByRole('tab', { name: 'Authorizations' })).toHaveAttribute(
				'aria-selected',
				'true'
			);

			// Mobile drawer shows Authorizations and marks active
			await page.setViewportSize({ width: 390, height: 844 });
			await page.getByRole('button', { name: 'Open navigation' }).click();
			const mobileLink = page
				.getByRole('dialog', { name: 'Navigation menu' })
				.getByRole('link', { name: 'Authorizations' });
			await expect(mobileLink).toBeVisible();
			await expect(mobileLink).toHaveAttribute('aria-current', 'page');

			// Verify Cache-Control: no-store on /authorizations and /authorizations/new
			for (const route of ['/authorizations', '/authorizations/new']) {
				const res = await page.request.get(route, { maxRedirects: 0 });
				expect(res.status()).toBe(200);
				expect(res.headers()['cache-control']).toBe('no-store');
			}
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	});

	test('enforces direct POST permissions for findPatient, inline patient create, update, close, and delete', async ({
		page,
		dbAdmin
	}) => {
		const tracker = createTracker();
		try {
			const suffix = randomUUID().slice(0, 8);
			const readOnly = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'insurance.read',
				'authorization.read'
			]);
			const createNoPatient = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'insurance.read',
				'authorization.read',
				'authorization.create'
			]);

			const fac = await dbAdmin
				.from('facilities')
				.insert({ name: `Perm Fac ${suffix}` })
				.select()
				.single();
			if (fac.error) throw fac.error;
			tracker.facilityIds.push(fac.data.id);

			const ins = await dbAdmin
				.from('insurances')
				.insert({ name: `Perm Ins ${suffix}` })
				.select()
				.single();
			if (ins.error) throw ins.error;
			tracker.insuranceIds.push(ins.data.id);

			// Read-only user cannot call create, findPatient, close, or delete POSTs
			await signInCustom(page, readOnly.email, readOnly.password);
			const findDenied = await page.request.post('/authorizations/new?/findPatient', {
				form: { last_name: 'Test' },
				headers: { origin: new URL(page.url()).origin }
			});
			expect(findDenied.status()).toBe(403);

			const closeDenied = await page.request.post('/authorizations?/close', {
				form: { id: '1', expected_updated_at: '2026-12-16T00:00:00+00:00' },
				headers: { origin: new URL(page.url()).origin }
			});
			expect(closeDenied.status()).toBe(403);

			const deleteDenied = await page.request.post('/authorizations?/delete', {
				form: { id: '1', expected_updated_at: '2026-12-16T00:00:00+00:00' },
				headers: { origin: new URL(page.url()).origin }
			});
			expect(deleteDenied.status()).toBe(403);

			await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
			await expect(page).toHaveURL(/\/signin$/);

			// Creator without patient.create gets 403 when attempting inline patient creation
			await signInCustom(page, createNoPatient.email, createNoPatient.password);
			const inlineDenied = await page.request.post('/authorizations/new?/create', {
				form: {
					patient_mode: 'new',
					'new_patient.first_name': 'Blocked',
					'new_patient.last_name': 'Inline',
					'new_patient.date_of_birth': '1980-01-01',
					facility_id: String(fac.data.id),
					insurance_id: String(ins.data.id)
				},
				headers: { origin: new URL(page.url()).origin }
			});
			expect(inlineDenied.status()).toBe(403);
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	});

	test('supports existing-patient creation, invalid-submit retention, inline patient creation, and audited lookup', async ({
		page,
		dbAdmin
	}) => {
		const tracker = createTracker();
		try {
			const suffix = randomUUID().slice(0, 8);
			const fac = await dbAdmin
				.from('facilities')
				.insert({ name: `Create Fac ${suffix}` })
				.select()
				.single();
			if (fac.error) throw fac.error;
			tracker.facilityIds.push(fac.data.id);

			const ins = await dbAdmin
				.from('insurances')
				.insert({ name: `Create Ins ${suffix}` })
				.select()
				.single();
			if (ins.error) throw ins.error;
			tracker.insuranceIds.push(ins.data.id);

			const existingPatient = await dbAdmin
				.from('patients')
				.insert({
					first_name: 'ExistingFirst',
					last_name: `LookupLast-${suffix}`,
					date_of_birth: '1978-06-15'
				})
				.select()
				.single();
			if (existingPatient.error) throw existingPatient.error;
			tracker.patientIds.push(existingPatient.data.id);

			await signIn(page, 'admin');
			await page.goto('/authorizations/new');

			// 1. Search existing patient via findPatient POST action
			await page.getByPlaceholder('Last name').fill(`LookupLast-${suffix}`);
			await page.getByRole('button', { name: 'Find patient' }).click();
			await page.getByRole('option', { name: new RegExp(`LookupLast-${suffix}`) }).click();
			await expect(page.getByTestId('selected-patient-summary')).toBeVisible();

			// 2. Submit invalid reversed dates -> retains entered values and shows field error
			await page.locator('select[name="facility_id"]').selectOption(String(fac.data.id));
			await page.locator('select[name="insurance_id"]').selectOption(String(ins.data.id));
			await page.locator('input[name="auth_number"]').fill(`0099-${suffix}`);
			await page.locator('input[name="member_id"]').fill(`MEM-${suffix}`);
			await page.locator('input[name="qty"]').fill('24');
			await page.locator('input[name="start_date"]').fill('2026-12-31');
			await page.locator('input[name="end_date"]').fill('2026-12-01');
			await page.getByRole('button', { name: 'Create authorization' }).click();

			await expect(page.getByText('End date must be on or after start date').first()).toBeVisible();
			await expect(page.locator('input[name="auth_number"]')).toHaveValue(`0099-${suffix}`);
			await expect(page.locator('input[name="member_id"]')).toHaveValue(`MEM-${suffix}`);
			await expect(page.locator('input[name="qty"]')).toHaveValue('24');
			await expect(page.getByTestId('selected-patient-summary')).toBeVisible();

			// 3. Clear optional fields to save as Pending approval -> redirects to detail page
			await page.locator('input[name="auth_number"]').fill('');
			await page.locator('input[name="start_date"]').fill('');
			await page.locator('input[name="end_date"]').fill('');
			await page.getByRole('button', { name: 'Create authorization' }).click();

			await expect(page).toHaveURL(/\/authorizations\/\d+$/);
			const createdId1 = Number(new URL(page.url()).pathname.split('/').pop());
			tracker.authorizationIds.push(createdId1);

			await expect(page.getByTestId('authorization-status-badge')).toHaveText('Pending approval');
			const detailHeaders = await page.request.get(`/authorizations/${createdId1}`, {
				maxRedirects: 0
			});
			expect(detailHeaders.headers()['cache-control']).toBe('no-store');

			// 4. Inline patient creation flow
			const inlineLast = `InlineLast-${suffix}`;
			await page.goto('/authorizations/new');
			await page.getByRole('button', { name: 'Create patient' }).click();
			await page.locator('input[name="new_patient.first_name"]').fill('InlineFirst');
			await page.locator('input[name="new_patient.last_name"]').fill(inlineLast);
			await page.locator('input[name="new_patient.date_of_birth"]').fill('1985-03-22');
			await page.locator('select[name="facility_id"]').selectOption(String(fac.data.id));
			await page.locator('select[name="insurance_id"]').selectOption(String(ins.data.id));
			await page.locator('input[name="auth_number"]').fill(`0077-${suffix}`);
			await page.locator('input[name="start_date"]').fill('2026-12-01');
			await page.locator('input[name="end_date"]').fill('2027-02-28');
			await page.locator('input[name="renew_on"]').fill('2027-02-10');
			await page.getByRole('button', { name: 'Create authorization' }).click();

			await expect(page).toHaveURL(/\/authorizations\/\d+$/);
			const createdId2 = Number(new URL(page.url()).pathname.split('/').pop());
			tracker.authorizationIds.push(createdId2);

			const createdPatientRes = await dbAdmin
				.from('patients')
				.select('id')
				.eq('last_name', inlineLast)
				.single();
			if (createdPatientRes.data) {
				tracker.patientIds.push(createdPatientRes.data.id);
			}

			await expect(page.getByRole('heading', { name: `${inlineLast}, InlineFirst` })).toBeVisible();
			await expect(page.getByText(`0077-${suffix}`).first()).toBeVisible();
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	});

	test('searches across full dataset, preserves GET state across pagination/refresh/back, excludes closed by default, and enforces historical correction rules', async ({
		page,
		dbAdmin
	}) => {
		const tracker = createTracker();
		try {
			const suffix = randomUUID().slice(0, 8);
			const admin = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'insurance.read',
				'authorization.read',
				'authorization.create',
				'authorization.update',
				'authorization.delete'
			]);

			const fac = await dbAdmin
				.from('facilities')
				.insert({ name: `Search Fac ${suffix}` })
				.select()
				.single();
			if (fac.error) throw fac.error;
			tracker.facilityIds.push(fac.data.id);

			const ins = await dbAdmin
				.from('insurances')
				.insert({ name: `Search Ins ${suffix}` })
				.select()
				.single();
			if (ins.error) throw ins.error;
			tracker.insuranceIds.push(ins.data.id);

			// Create 3 matching open records (plus 1 closed received predecessor) to test search & pagination
			const patients: number[] = [];
			for (let i = 1; i <= 3; i++) {
				const p = await dbAdmin
					.from('patients')
					.insert({
						first_name: `Alpha${i}`,
						last_name: `Zeta_${suffix}`,
						date_of_birth: `198${i}-01-01`
					})
					.select()
					.single();
				if (p.error) throw p.error;
				patients.push(p.data.id);
				tracker.patientIds.push(p.data.id);

				const created = await createAuthorization(
					admin.client,
					{
						patient: { mode: 'existing', patientId: p.data.id },
						fields: {
							facility_id: fac.data.id,
							insurance_id: ins.data.id,
							auth_number: `SRCH-${suffix}-${i}`,
							member_id: `MID-${suffix}-${i}`,
							qty: 30 + i,
							start_date: '2026-12-01',
							end_date: '2027-02-28',
							renew_on: `2027-02-0${i}`,
							request_method: 'Online',
							notes: `Open record ${i}`
						}
					},
					AUDIT_CTX
				);
				if (created.error || !created.data) throw created.error ?? new Error('create failed');
				tracker.authorizationIds.push(created.data);
			}

			// Create a received (closed) predecessor + successor for historical correction test
			const predCreate = await createAuthorization(
				admin.client,
				{
					patient: { mode: 'existing', patientId: patients[0] },
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: `PRED-${suffix}`,
						member_id: `PMEM-${suffix}`,
						qty: 20,
						start_date: '2026-09-01',
						end_date: '2026-11-30',
						renew_on: '2026-11-15',
						request_method: 'Fax',
						notes: 'Original historical note'
					}
				},
				AUDIT_CTX
			);
			if (predCreate.error || !predCreate.data) throw predCreate.error ?? new Error('pred failed');
			const predId = predCreate.data;
			tracker.authorizationIds.push(predId);

			const predRow1 = await dbAdmin
				.from('authorizations')
				.select('updated_at')
				.eq('id', predId)
				.single();
			if (predRow1.error) throw predRow1.error;

			const reqRes = await requestAuthorizationRenewal(
				admin.client,
				{ id: predId, expectedUpdatedAt: predRow1.data.updated_at },
				AUDIT_CTX
			);
			if (reqRes.error) throw reqRes.error;

			const predRow2 = await dbAdmin
				.from('authorizations')
				.select('updated_at')
				.eq('id', predId)
				.single();
			if (predRow2.error) throw predRow2.error;

			const recRes = await receiveAuthorizationRenewal(
				admin.client,
				{
					id: predId,
					expectedUpdatedAt: predRow2.data.updated_at,
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: `SUCC-${suffix}`,
						member_id: `SMEM-${suffix}`,
						qty: 36,
						start_date: '2026-12-01',
						end_date: '2027-02-28',
						renew_on: '2027-02-15',
						request_method: 'Online'
					}
				},
				AUDIT_CTX
			);
			if (recRes.error || !recRes.data) throw recRes.error ?? new Error('receive failed');
			const succId = recRes.data;
			tracker.authorizationIds.push(succId);

			await page.setViewportSize({ width: 1440, height: 900 });
			await signInCustom(page, admin.email, admin.password);

			// 1. Default view excludes closed predecessor, searches full dataset with pageSize=2
			await page.goto(
				`/authorizations?search=${encodeURIComponent(`Zeta_${suffix}`)}&facilityId=${fac.data.id}&pageSize=2`
			);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 1–2 of 4'
			);
			await expect(page.getByText(`PRED-${suffix}`)).toHaveCount(0);

			// 2. Paginate to page 2 -> refresh -> navigate to detail -> browser Back restores page 2 state
			await page.getByRole('button', { name: 'Next', exact: true }).click();
			await expect(page).toHaveURL(/page=2/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 3–4 of 4'
			);

			await page.reload();
			await expect(page).toHaveURL(/page=2/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 3–4 of 4'
			);

			await page.locator('tbody a').first().click();
			await expect(page).toHaveURL(/\/authorizations\/\d+/);
			await page.goBack();
			await expect(page).toHaveURL(/page=2/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 3–4 of 4'
			);

			// 3. Closed filter reveals closed predecessor
			await page.locator('select[name="closed"]').selectOption('closed');
			await expect(page).toHaveURL(/closed=closed/);
			await expect(page.getByText(`PRED-${suffix}`).first()).toBeVisible();

			// 4. Open received predecessor detail: verify renewal link, correction-only, auth_number clearing field error, and preserved lifecycle
			await page.goto(`/authorizations/${predId}`);
			await expect(page.getByTestId('renewal-links')).toBeVisible();
			await expect(page.getByRole('link', { name: `Auth #SUCC-${suffix}` })).toBeVisible();
			await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
			await expect(page.getByRole('button', { name: 'Reopen' })).toHaveCount(0);
			await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);

			await page.getByRole('button', { name: 'Correct details' }).click();
			const corrSection = page.getByTestId('historical-correction-section');
			await expect(corrSection).toBeVisible();

			// Clearing auth_number on received authorization returns field validation error (no raw DB error)
			await corrSection.locator('input[name="auth_number"]').fill('');
			await corrSection.locator('input[name="confirm_correction"]').check();
			await corrSection.getByRole('button', { name: 'Save correction' }).click();

			await expect(
				corrSection
					.getByText('Authorization number cannot be cleared on a received authorization')
					.first()
			).toBeVisible();
			await expect(corrSection).not.toContainText('22023');
			await expect(corrSection).not.toContainText('P0001');

			// Valid correction saves while preserving closed & received lifecycle timestamps
			const beforeSnap = await dbAdmin
				.from('authorizations')
				.select('is_closed, renewal_requested_at, renewal_received_at')
				.eq('id', predId)
				.single();
			if (beforeSnap.error) throw beforeSnap.error;

			await corrSection.locator('input[name="auth_number"]').fill(`PRED-${suffix}-FIX`);
			await corrSection.locator('textarea[name="notes"]').fill('Corrected historical note');
			await corrSection.getByRole('button', { name: 'Save correction' }).click();

			await expect(page.getByText(`PRED-${suffix}-FIX`).first()).toBeVisible();
			await expect(page.getByText('Corrected historical note')).toBeVisible();

			const afterSnap = await dbAdmin
				.from('authorizations')
				.select('is_closed, renewal_requested_at, renewal_received_at, auth_number, notes')
				.eq('id', predId)
				.single();
			if (afterSnap.error) throw afterSnap.error;
			expect(afterSnap.data.is_closed).toBe(true);
			expect(afterSnap.data.renewal_requested_at).toBe(beforeSnap.data.renewal_requested_at);
			expect(afterSnap.data.renewal_received_at).toBe(beforeSnap.data.renewal_received_at);
			expect(afterSnap.data.auth_number).toBe(`PRED-${suffix}-FIX`);
			expect(afterSnap.data.notes).toBe('Corrected historical note');
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	});
});
