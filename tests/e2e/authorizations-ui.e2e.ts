import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import {
	createAuthorization,
	receiveAuthorizationRenewal,
	requestAuthorizationRenewal,
	setAuthorizationClosed,
	updateAuthorization
} from '../../src/lib/server/db/authorizations';
import { addCalendarDays } from '../../src/lib/authorization/dates';
import { clinicToday } from '../../src/lib/server/clinicDate';
import { formatDate } from '../../src/lib/utils';
import { credentials, expect, signIn, test } from './fixtures';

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
	test('desktop and mobile navigation shows Auths only with tracker read grants or break-glass and keeps it active on nested routes', async ({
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
			const breakGlassUser = await createUserWithPermissions(dbAdmin, tracker, [
				'break_glass.admin'
			]);

			// 1. User missing insurance.read: tab hidden on desktop & mobile, direct GET 403
			await page.setViewportSize({ width: 1440, height: 900 });
			await signInCustom(page, partialUser.email, partialUser.password);
			await expect(
				page.getByRole('navigation', { name: 'Main navigation' }).getByRole('tab', {
					name: 'Auths'
				})
			).toHaveCount(0);

			await page.setViewportSize({ width: 390, height: 844 });
			await page.getByRole('button', { name: 'Open navigation' }).click();
			await expect(
				page.getByRole('dialog', { name: 'Navigation menu' }).getByRole('link', {
					name: 'Auths'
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
				'Report',
				'Files',
				'Auths',
				'Settings'
			]);

			const headingBox = await page.locator('header h1').boundingBox();
			const recordTabBox = await mainNav
				.getByRole('tab', { name: 'Record', exact: true })
				.boundingBox();
			if (!headingBox || !recordTabBox) {
				throw new Error('Expected the header heading and Record tab to be visible');
			}
			const headingCenterY = headingBox.y + headingBox.height / 2;
			const recordTabCenterY = recordTabBox.y + recordTabBox.height / 2;
			expect(Math.abs(recordTabCenterY - headingCenterY)).toBeLessThanOrEqual(2);

			// Navigate via tab and verify active state on nested /authorizations/new
			await mainNav.getByRole('tab', { name: 'Auths' }).click();
			await expect(page).toHaveURL(/\/authorizations$/);
			await expect(mainNav.getByRole('tab', { name: 'Auths' })).toHaveAttribute(
				'aria-selected',
				'true'
			);

			await page.goto('/authorizations/new');
			await expect(mainNav.getByRole('tab', { name: 'Auths' })).toHaveAttribute(
				'aria-selected',
				'true'
			);

			// Mobile drawer shows Auths in order and marks active
			await page.setViewportSize({ width: 390, height: 844 });
			await page.getByRole('button', { name: 'Open navigation' }).click();
			const mobileNav = page.getByRole('dialog', { name: 'Navigation menu' });
			const mobileLinks = await mobileNav.locator('a').allTextContents();
			expect(mobileLinks.map((t) => t.trim())).toEqual([
				'Record',
				'Report',
				'Files',
				'Auths',
				'Settings'
			]);
			const mobileLink = mobileNav.getByRole('link', { name: 'Auths' });
			await expect(mobileLink).toBeVisible();
			await expect(mobileLink).toHaveAttribute('aria-current', 'page');

			// Verify Cache-Control: no-store on /authorizations and /authorizations/new
			for (const route of ['/authorizations', '/authorizations/new']) {
				const res = await page.request.get(route, { maxRedirects: 0 });
				expect(res.status()).toBe(200);
				expect(res.headers()['cache-control']).toBe('no-store');
			}

			// Break-glass user without explicit tracker grants sees Auths on desktop & mobile
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
			await expect(page).toHaveURL(/\/signin$/);

			await signInCustom(page, breakGlassUser.email, breakGlassUser.password);
			await expect(mainNav.getByRole('tab', { name: 'Auths' })).toBeVisible();
			await mainNav.getByRole('tab', { name: 'Auths' }).click();
			await expect(page).toHaveURL(/\/authorizations$/);
			await expect(mainNav.getByRole('tab', { name: 'Auths' })).toHaveAttribute(
				'aria-selected',
				'true'
			);

			await page.setViewportSize({ width: 390, height: 844 });
			await page.getByRole('button', { name: 'Open navigation' }).click();
			const bgMobileLink = page
				.getByRole('dialog', { name: 'Navigation menu' })
				.getByRole('link', { name: 'Auths' });
			await expect(bgMobileLink).toBeVisible();
			await expect(bgMobileLink).toHaveAttribute('aria-current', 'page');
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

			const updateDenied = await page.request.post('/authorizations/1?/update', {
				form: {
					id: '1',
					expected_updated_at: '2026-12-16T00:00:00+00:00',
					facility_id: String(fac.data.id),
					insurance_id: String(ins.data.id)
				},
				headers: { origin: new URL(page.url()).origin }
			});
			expect(updateDenied.status()).toBe(403);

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
			const adminUserId = credentials('admin').id;
			const latestLookupAudit = await dbAdmin
				.from('audit_log')
				.select('id')
				.eq('action', 'view')
				.eq('resource_type', 'patients')
				.order('id', { ascending: false })
				.limit(1);
			if (latestLookupAudit.error) throw latestLookupAudit.error;
			const minLookupAuditId = latestLookupAudit.data?.[0]?.id ?? 0;

			await page.goto('/authorizations/new');

			// 1. Search existing patient via findPatient POST action (Create patient hidden prior to search)
			await expect(page.getByRole('button', { name: 'Create patient' })).toHaveCount(0);
			await page.getByPlaceholder('Last name').fill(`LookupLast-${suffix}`);
			await page.getByRole('button', { name: 'Find patient' }).click();
			await page
				.getByRole('list', { name: 'Matching active patients' })
				.getByRole('button', { name: new RegExp(`LookupLast-${suffix}`) })
				.click();
			await expect(page.getByTestId('selected-patient-summary')).toBeVisible();

			// Verify view|patients audit row was recorded without search query PHI
			await expect
				.poll(async () => {
					const auditRes = await dbAdmin
						.from('audit_log')
						.select('id, user_id, details')
						.gt('id', minLookupAuditId)
						.eq('action', 'view')
						.eq('resource_type', 'patients')
						.eq('user_id', adminUserId)
						.order('id', { ascending: false });
					if (auditRes.error) throw auditRes.error;
					return (auditRes.data ?? []).some((row) => {
						const details = row.details as Record<string, unknown> | null;
						return (
							details?.endpoint === '/authorizations/new?/findPatient' &&
							details?.resultCount === 1 &&
							!JSON.stringify(details).includes(`LookupLast-${suffix}`)
						);
					});
				})
				.toBe(true);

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

			// 4. Inline patient creation flow (requires meaningful search before Create patient is offered)
			const inlineLast = `InlineLast-${suffix}`;
			await page.goto('/authorizations/new');
			await expect(page.getByRole('button', { name: 'Create patient' })).toHaveCount(0);
			await page.getByPlaceholder('Last name').fill(inlineLast);
			await page.getByRole('button', { name: 'Find patient' }).click();
			await expect(page.getByTestId('create-patient-offer')).toBeVisible();
			await page.getByRole('button', { name: 'Create patient' }).click();
			await page.locator('input[name="new_patient.first_name"]').fill('InlineFirst');
			await expect(page.locator('input[name="new_patient.last_name"]')).toHaveValue(inlineLast);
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

	test('toggles advanced filters and sorts matching authorizations across pages on desktop and mobile', async ({
		page,
		dbAdmin
	}) => {
		const tracker = createTracker();
		try {
			const search = `SORT-${randomUUID().slice(0, 8)}`;
			const today = clinicToday();
			const facility = await dbAdmin
				.from('facilities')
				.insert({ name: `Sort facility ${search}` })
				.select('id')
				.single();
			if (facility.error) throw facility.error;
			tracker.facilityIds.push(facility.data.id);

			const insurance = await dbAdmin
				.from('insurances')
				.insert({ name: `Sort insurance ${search}` })
				.select('id')
				.single();
			if (insurance.error) throw insurance.error;
			tracker.insuranceIds.push(insurance.data.id);

			const fixtures = [
				{ firstName: 'Zed', lastName: 'Baker', qty: 30, daysUntilRenewal: 3 },
				{ firstName: 'Ann', lastName: 'baker', qty: 20, daysUntilRenewal: 2 },
				{ firstName: 'Bob', lastName: 'Clark', qty: null, daysUntilRenewal: 1 }
			];
			for (const { firstName, lastName, qty, daysUntilRenewal } of fixtures) {
				const patient = await dbAdmin
					.from('patients')
					.insert({ first_name: firstName, last_name: lastName, date_of_birth: '1980-01-01' })
					.select('id')
					.single();
				if (patient.error) throw patient.error;
				tracker.patientIds.push(patient.data.id);

				const auth = await dbAdmin.from('authorizations').insert({
					patient_id: patient.data.id,
					facility_id: facility.data.id,
					insurance_id: insurance.data.id,
					auth_number: `${search}-${firstName}`,
					qty,
					start_date: today,
					end_date: addCalendarDays(today, 30),
					renew_on: addCalendarDays(today, daysUntilRenewal)
				});
				if (auth.error) throw auth.error;
			}

			await page.setViewportSize({ width: 1440, height: 900 });
			await signIn(page, 'admin');
			await page.goto(`/authorizations?search=${search}&pageSize=2`);

			const filterForm = page.getByRole('form', { name: 'Filter authorizations' });
			const toggle = page.getByTestId('authorization-advanced-filters-toggle');
			const panel = page.getByTestId('authorization-advanced-filters-panel');
			const apply = filterForm.getByRole('button', { name: 'Apply', exact: true });
			await expect(filterForm.getByRole('searchbox')).toHaveValue(search);
			await expect(toggle).toHaveText('More filters');
			await expect(toggle).toHaveAttribute('aria-expanded', 'false');
			await expect(panel).toBeHidden();
			await expect(apply).toBeVisible();
			await toggle.click();
			await expect(toggle).toHaveAttribute('aria-expanded', 'true');
			await expect(panel).toBeVisible();
			await expect(apply).toHaveCount(1);

			const patientHeader = page.getByRole('columnheader', { name: 'Patient', exact: true });
			const patientSort = patientHeader.getByRole('button', { name: 'Patient', exact: true });
			const patientLinks = page.locator('tbody tr td:first-child a');
			const nextPage = page.getByRole('button', { name: 'Next', exact: true });
			await expect(patientLinks).toHaveText(['Clark, Bob', 'baker, Ann']);

			await patientSort.click();
			await expect(page).toHaveURL((url) => {
				return url.searchParams.get('sort') === 'patient' && url.searchParams.get('dir') === 'asc';
			});
			await expect(patientHeader).toHaveAttribute('aria-sort', 'ascending');
			await expect(patientLinks).toHaveText(['baker, Ann', 'Baker, Zed']);

			await nextPage.click();
			await expect(page).toHaveURL(/page=2/);
			await expect(patientLinks).toHaveText(['Clark, Bob']);

			await patientSort.click();
			await expect(page).toHaveURL((url) => {
				return (
					url.searchParams.get('sort') === 'patient' &&
					url.searchParams.get('dir') === 'desc' &&
					!url.searchParams.has('page')
				);
			});
			await expect(patientHeader).toHaveAttribute('aria-sort', 'descending');
			await expect(patientLinks).toHaveText(['Clark, Bob', 'Baker, Zed']);

			await panel.locator('select[name="facilityId"]').selectOption(String(facility.data.id));
			await expect(page).toHaveURL((url) => {
				return (
					url.searchParams.get('facilityId') === String(facility.data.id) &&
					url.searchParams.get('sort') === 'patient' &&
					url.searchParams.get('dir') === 'desc'
				);
			});
			await expect(toggle).toHaveText('More filters (1)');

			await panel.locator('select[name="insuranceId"]').selectOption(String(insurance.data.id));
			await expect(toggle).toHaveText('More filters (2)');
			await page.reload();
			await expect(toggle).toHaveText('More filters (2)');
			await expect(panel).toBeVisible();
			await toggle.click();
			await expect(panel).toBeHidden();
			await apply.click();
			await expect(toggle).toHaveAttribute('aria-expanded', 'false');
			await expect(toggle).toHaveText('More filters (2)');

			await nextPage.click();
			await expect(page).toHaveURL(/page=2/);
			await expect(patientLinks).toHaveText(['baker, Ann']);
			await expect(toggle).toHaveAttribute('aria-expanded', 'false');

			await page.setViewportSize({ width: 390, height: 844 });
			const mobileSort = page.getByRole('combobox', { name: 'Sort by' });
			await expect(mobileSort).toHaveValue('patient');
			await mobileSort.selectOption('qty');
			await expect(page).toHaveURL((url) => {
				return (
					url.searchParams.get('sort') === 'qty' &&
					url.searchParams.get('dir') === 'asc' &&
					!url.searchParams.has('page')
				);
			});
			const cards = page.locator('article[data-authorization-card-id]');
			await expect(cards.nth(0)).toContainText('baker, Ann');
			await expect(cards.nth(1)).toContainText('Baker, Zed');
			await page.getByRole('button', { name: 'Sort direction: Ascending' }).click();
			await expect(page).toHaveURL((url) => {
				return url.searchParams.get('sort') === 'qty' && url.searchParams.get('dir') === 'desc';
			});
			await expect(cards.nth(0)).toContainText('Baker, Zed');
			await expect(cards.nth(1)).toContainText('baker, Ann');
			await nextPage.click();
			await expect(cards).toHaveCount(1);
			await expect(cards.first()).toContainText('Clark, Bob');
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	});

	test('searches across full dataset, preserves GET state across pagination/refresh/back, includes closed by default, and enforces historical correction rules', async ({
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

			// 1. Default view includes closed predecessor across paginated results with pageSize=2
			await page.goto(
				`/authorizations?search=${encodeURIComponent(`Zeta_${suffix}`)}&facilityId=${fac.data.id}&pageSize=2`
			);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 1–2 of 5'
			);

			// 2. Paginate to page 2 -> refresh -> navigate to detail -> browser Back restores page 2 state
			await page.getByRole('button', { name: 'Next', exact: true }).click();
			await expect(page).toHaveURL(/page=2/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 3–4 of 5'
			);

			await page.reload();
			await expect(page).toHaveURL(/page=2/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 3–4 of 5'
			);

			await page.locator('tbody a').first().click();
			await expect(page).toHaveURL(/\/authorizations\/\d+/);
			await page.goBack();
			await expect(page).toHaveURL(/page=2/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 3–4 of 5'
			);

			// Page 3 of default view shows the older closed predecessor
			await page.getByRole('button', { name: 'Next', exact: true }).click();
			await expect(page).toHaveURL(/page=3/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 5–5 of 5'
			);
			await expect(page.getByText(`PRED-${suffix}`).first()).toBeVisible();

			// 3. Closed filter isolates closed predecessor -> open via list Correct link (?mode=correct)
			const advancedFilters = page.getByTestId('authorization-advanced-filters-panel');
			await expect(advancedFilters).toBeVisible();
			await advancedFilters.locator('select[name="closed"]').selectOption('closed');
			await expect(page).toHaveURL(/closed=closed/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 1–1 of 1'
			);
			await expect(page.getByText(`PRED-${suffix}`).first()).toBeVisible();

			// 4. Open Correct via row kebab menu: opens correction form, strips ?mode=correct, verifies rules, and returns to read view after save
			const predRow = page.locator('tbody tr', { hasText: `PRED-${suffix}` });
			await expect(predRow.getByTestId('authorization-status-badge')).toHaveText('Received');
			await predRow.getByRole('button', { name: /Actions for/ }).click();
			await page.getByRole('menuitem', { name: 'Correct', exact: true }).click();
			await expect(page).toHaveURL(new RegExp(`/authorizations/${predId}`));
			await expect(page).not.toHaveURL(/mode=correct/);
			await expect(page.getByTestId('renewal-links')).toBeVisible();
			await expect(page.getByRole('link', { name: `Auth #SUCC-${suffix}` })).toBeVisible();
			await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
			await expect(page.getByRole('button', { name: 'Reopen' })).toHaveCount(0);
			await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);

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

			// Valid correction saves, closes the correction form (returns to read view), and preserves closed & received lifecycle timestamps
			const beforeSnap = await dbAdmin
				.from('authorizations')
				.select('is_closed, renewal_requested_at, renewal_received_at')
				.eq('id', predId)
				.single();
			if (beforeSnap.error) throw beforeSnap.error;

			await corrSection.locator('input[name="auth_number"]').fill(`PRED-${suffix}-FIX`);
			await corrSection.locator('textarea[name="notes"]').fill('Corrected historical note');
			await corrSection.getByRole('button', { name: 'Save correction' }).click();

			await expect(corrSection).toHaveCount(0);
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

	test('supports list Edit link without reopening after save, out-of-range page clamping after closing last row, close/reopen/delete UI lifecycle, and stale-record 409 conflict', async ({
		page,
		dbAdmin
	}) => {
		const tracker = createTracker();
		try {
			const suffix = randomUUID().slice(0, 8);
			const editor = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'insurance.read',
				'authorization.read',
				'authorization.create',
				'authorization.update',
				'authorization.delete'
			]);

			const fac = await dbAdmin
				.from('facilities')
				.insert({ name: `Life Fac ${suffix}` })
				.select()
				.single();
			if (fac.error) throw fac.error;
			tracker.facilityIds.push(fac.data.id);

			const ins = await dbAdmin
				.from('insurances')
				.insert({ name: `Life Ins ${suffix}` })
				.select()
				.single();
			if (ins.error) throw ins.error;
			tracker.insuranceIds.push(ins.data.id);

			// Create 3 open authorizations with distinct descending start dates so pageSize=2 puts i=3 on page 2
			const startDates = ['2026-12-03', '2026-12-02', '2026-12-01'] as const;
			const authIds: number[] = [];
			for (let i = 1; i <= 3; i++) {
				const p = await dbAdmin
					.from('patients')
					.insert({
						first_name: `LifeFirst${i}`,
						last_name: `Clamp_${suffix}`,
						date_of_birth: `197${i}-04-10`
					})
					.select()
					.single();
				if (p.error) throw p.error;
				tracker.patientIds.push(p.data.id);

				const created = await createAuthorization(
					editor.client,
					{
						patient: { mode: 'existing', patientId: p.data.id },
						fields: {
							facility_id: fac.data.id,
							insurance_id: ins.data.id,
							auth_number: `LIFE-${suffix}-${i}`,
							member_id: `LMEM-${suffix}-${i}`,
							qty: 20 + i,
							start_date: startDates[i - 1],
							end_date: '2027-03-31',
							renew_on: `2027-03-0${i}`,
							request_method: 'Online',
							notes: `Initial note ${i}`
						}
					},
					AUDIT_CTX
				);
				if (created.error || !created.data) throw created.error ?? new Error('create failed');
				authIds.push(created.data);
				tracker.authorizationIds.push(created.data);
			}

			await page.setViewportSize({ width: 1440, height: 900 });
			await signInCustom(page, editor.email, editor.password);

			// 1. Navigate to page 2 (1 row: Showing 3–3 of 3) with closed=open and close that last row -> clamps back to page 1
			const baseListUrl = `/authorizations?search=${encodeURIComponent(`Clamp_${suffix}`)}&facilityId=${fac.data.id}&closed=open&pageSize=2`;
			await page.goto(`${baseListUrl}&page=2`);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 3–3 of 3'
			);

			const lastRow = page.locator('tbody tr').first();
			await lastRow.getByRole('button', { name: /Actions for/ }).click();
			await page.getByRole('menuitem', { name: 'Close', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Close authorization' }).click();

			// Automatically clamps back to page 1 preserving search/facilityId/closed=open/pageSize, with accurate count & rows
			await expect(page).not.toHaveURL(/page=2/);
			await expect(page).toHaveURL(new RegExp(`facilityId=${fac.data.id}`));
			await expect(page).toHaveURL(/closed=open/);
			await expect(page).toHaveURL(/pageSize=2/);
			await expect(page.getByTestId('authorization-result-count')).toContainText(
				'Showing 1–2 of 2'
			);
			await expect(page.getByTestId('no-match-state')).toHaveCount(0);
			await expect(page.getByTestId('out-of-range-page-state')).toHaveCount(0);
			await expect(page.locator('tbody tr')).toHaveCount(2);

			// 2. Open Edit via row kebab menu (?mode=edit) -> verify mode stripped -> save -> returns to read view (does not reopen)
			const targetId = authIds[0];
			const targetRow = page.locator('tbody tr', { hasText: `LIFE-${suffix}-1` });
			await targetRow.getByRole('button', { name: /Actions for/ }).click();
			await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
			await expect(page).toHaveURL(new RegExp(`/authorizations/${targetId}`));
			await expect(page).not.toHaveURL(/mode=edit/);

			const editSection = page.getByTestId('open-edit-section');
			await expect(editSection).toBeVisible();
			await editSection.locator('input[name="auth_number"]').fill(`LIFE-${suffix}-1-EDITED`);
			await editSection.locator('input[name="qty"]').fill('48');
			await editSection.locator('textarea[name="notes"]').fill('Updated via list edit link');
			await editSection.getByRole('button', { name: 'Save changes' }).click();

			await expect(editSection).toHaveCount(0);
			await expect(page.getByText(`LIFE-${suffix}-1-EDITED`).first()).toBeVisible();
			await expect(page.getByText('Updated via list edit link')).toBeVisible();

			// 3. Direct ?/correct POST on an open record is rejected with 409 invalid_transition
			const freshRow = await dbAdmin
				.from('authorizations')
				.select('updated_at')
				.eq('id', targetId)
				.single();
			if (freshRow.error) throw freshRow.error;

			const openCorrectRes = await page.request.post(`/authorizations/${targetId}?/correct`, {
				form: {
					id: String(targetId),
					expected_updated_at: freshRow.data.updated_at,
					auth_number: `LIFE-${suffix}-1-EDITED`,
					member_id: `LMEM-${suffix}-1`,
					notes: 'Should fail on open record',
					confirm_correction: 'true'
				},
				headers: {
					origin: new URL(page.url()).origin,
					accept: 'application/json'
				}
			});
			const openCorrectJson = (await openCorrectRes.json()) as {
				type?: string;
				status?: number;
				data?: unknown;
			};
			expect(openCorrectJson.type).toBe('failure');
			expect(openCorrectJson.status).toBe(409);
			expect(String(openCorrectJson.data)).toContain('invalid_transition');

			// 4. Stale-record 409 conflict through real UI action -> Refresh record recovers
			const outOfBand = await updateAuthorization(
				editor.client,
				{
					id: targetId,
					expectedUpdatedAt: freshRow.data.updated_at,
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: `LIFE-${suffix}-1-EDITED`,
						member_id: `LMEM-${suffix}-1`,
						qty: 48,
						start_date: startDates[0],
						end_date: '2027-03-31',
						renew_on: '2027-03-01',
						request_method: 'Online',
						notes: 'Concurrent out-of-band update'
					}
				},
				AUDIT_CTX
			);
			if (outOfBand.error) throw outOfBand.error;

			await page.getByRole('button', { name: 'Close', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Close authorization' }).click();

			await expect(
				page
					.getByText('This authorization changed since you opened it. Refresh and try again.')
					.first()
			).toBeVisible();
			await page.getByRole('button', { name: 'Refresh record' }).click();
			await expect(page.getByText('Concurrent out-of-band update')).toBeVisible();

			// 5. Close -> Reopen -> Delete through real UI actions
			await page.getByRole('button', { name: 'Close', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Close authorization' }).click();
			await expect(page.getByTestId('authorization-status-badge')).toHaveText('Closed');
			await expect(page.getByRole('button', { name: 'Reopen', exact: true })).toBeVisible();

			await page.getByRole('button', { name: 'Reopen', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Reopen authorization' }).click();
			await expect(page.getByTestId('authorization-status-badge')).toHaveText('Active');
			await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();

			await page.getByRole('button', { name: 'Delete', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Delete authorization' }).click();

			await expect(page).toHaveURL(new RegExp(`/authorizations\\?.*facilityId=${fac.data.id}`));
			await expect(page.getByText(`LIFE-${suffix}-1-EDITED`)).toHaveCount(0);

			const deletedGet = await page.request.get(`/authorizations/${targetId}`, {
				maxRedirects: 0
			});
			expect(deletedGet.status()).toBe(404);
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	});

	test('renders compact Auths list without Member ID, keeps Facility and Insurance separate, enforces single badge priority and future-start text, and runs row actions through kebab menu', async ({
		page,
		dbAdmin
	}) => {
		const tracker = createTracker();
		try {
			const suffix = randomUUID().slice(0, 8);
			const today = clinicToday();
			const futureStart = addCalendarDays(today, 15);
			const futureEnd = addCalendarDays(today, 90);
			const futureRenew = addCalendarDays(today, 75);
			const overdueRenew = addCalendarDays(today, -5);
			const facilityName = `Compact Regional Comprehensive Outpatient Dialysis Facility ${suffix}`;
			const insuranceName = `Compact Blue Cross Blue Shield Advantage Medicare Supplement ${suffix}`;
			const futureFirstName = 'FutureOne Alexandra Elizabeth Catherine Josephine';
			const futurePatientName = `Compact_${suffix}, ${futureFirstName}`;
			const futureAuthNumber = `00042-${'AB'.repeat(40)}-${suffix}`;

			const editor = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'insurance.read',
				'authorization.read',
				'authorization.create',
				'authorization.update',
				'authorization.delete'
			]);

			const fac = await dbAdmin.from('facilities').insert({ name: facilityName }).select().single();
			if (fac.error) throw fac.error;
			tracker.facilityIds.push(fac.data.id);

			const ins = await dbAdmin
				.from('insurances')
				.insert({ name: insuranceName })
				.select()
				.single();
			if (ins.error) throw ins.error;
			tracker.insuranceIds.push(ins.data.id);

			async function makePatient(first: string) {
				const res = await dbAdmin
					.from('patients')
					.insert({
						first_name: first,
						last_name: `Compact_${suffix}`,
						date_of_birth: '1980-05-05'
					})
					.select()
					.single();
				if (res.error) throw res.error;
				tracker.patientIds.push(res.data.id);
				return res.data.id;
			}

			// 1. Future-start active authorization
			const futurePatientId = await makePatient(futureFirstName);
			const futureRes = await createAuthorization(
				editor.client,
				{
					patient: { mode: 'existing', patientId: futurePatientId },
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: futureAuthNumber,
						member_id: `HIDE-MEM-FUT-${suffix}`,
						qty: 36,
						start_date: futureStart,
						end_date: futureEnd,
						renew_on: futureRenew,
						request_method: 'Online'
					}
				},
				AUDIT_CTX
			);
			if (futureRes.error || !futureRes.data) throw futureRes.error ?? new Error('future failed');
			const futureId = futureRes.data;
			tracker.authorizationIds.push(futureId);

			// 2. Overdue renewal_due + requested => badge "Requested" (priority over renewal_due), red renew_on
			const reqPatientId = await makePatient('RequestedTwo');
			const reqCreate = await createAuthorization(
				editor.client,
				{
					patient: { mode: 'existing', patientId: reqPatientId },
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: `REQ-${suffix}`,
						member_id: `HIDE-MEM-REQ-${suffix}`,
						qty: 24,
						start_date: addCalendarDays(today, -60),
						end_date: addCalendarDays(today, 20),
						renew_on: overdueRenew,
						request_method: 'Fax'
					}
				},
				AUDIT_CTX
			);
			if (reqCreate.error || !reqCreate.data) throw reqCreate.error ?? new Error('req failed');
			tracker.authorizationIds.push(reqCreate.data);
			const reqRow = await dbAdmin
				.from('authorizations')
				.select('updated_at')
				.eq('id', reqCreate.data)
				.single();
			if (reqRow.error) throw reqRow.error;
			const reqMark = await requestAuthorizationRenewal(
				editor.client,
				{ id: reqCreate.data, expectedUpdatedAt: reqRow.data.updated_at },
				AUDIT_CTX
			);
			if (reqMark.error) throw reqMark.error;

			// 3. Expired + requested => badge "Expired" (priority over requested)
			const expPatientId = await makePatient('ExpiredThree');
			const expCreate = await createAuthorization(
				editor.client,
				{
					patient: { mode: 'existing', patientId: expPatientId },
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: `EXP-${suffix}`,
						member_id: `HIDE-MEM-EXP-${suffix}`,
						qty: 12,
						start_date: addCalendarDays(today, -90),
						end_date: addCalendarDays(today, -2),
						renew_on: addCalendarDays(today, -10),
						request_method: 'Paper'
					}
				},
				AUDIT_CTX
			);
			if (expCreate.error || !expCreate.data) throw expCreate.error ?? new Error('exp failed');
			tracker.authorizationIds.push(expCreate.data);
			const expRow = await dbAdmin
				.from('authorizations')
				.select('updated_at')
				.eq('id', expCreate.data)
				.single();
			if (expRow.error) throw expRow.error;
			const expMark = await requestAuthorizationRenewal(
				editor.client,
				{ id: expCreate.data, expectedUpdatedAt: expRow.data.updated_at },
				AUDIT_CTX
			);
			if (expMark.error) throw expMark.error;

			// 4. Pending approval (no auth_number/dates) — will also be deleted via kebab menu
			const pendPatientId = await makePatient('PendingFour');
			const pendCreate = await createAuthorization(
				editor.client,
				{
					patient: { mode: 'existing', patientId: pendPatientId },
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						member_id: `HIDE-MEM-PEND-${suffix}`,
						qty: 18
					}
				},
				AUDIT_CTX
			);
			if (pendCreate.error || !pendCreate.data) throw pendCreate.error ?? new Error('pend failed');
			tracker.authorizationIds.push(pendCreate.data);

			// 5. Manually closed authorization => badge "Closed"
			const closedPatientId = await makePatient('ClosedFive');
			const closedCreate = await createAuthorization(
				editor.client,
				{
					patient: { mode: 'existing', patientId: closedPatientId },
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: `CLS-${suffix}`,
						member_id: `HIDE-MEM-CLS-${suffix}`,
						qty: 20,
						start_date: addCalendarDays(today, -30),
						end_date: addCalendarDays(today, 30),
						renew_on: addCalendarDays(today, 15)
					}
				},
				AUDIT_CTX
			);
			if (closedCreate.error || !closedCreate.data)
				throw closedCreate.error ?? new Error('closed failed');
			tracker.authorizationIds.push(closedCreate.data);
			const closedRow = await dbAdmin
				.from('authorizations')
				.select('updated_at')
				.eq('id', closedCreate.data)
				.single();
			if (closedRow.error) throw closedRow.error;
			const closeMark = await setAuthorizationClosed(
				editor.client,
				{
					id: closedCreate.data,
					expectedUpdatedAt: closedRow.data.updated_at,
					closed: true
				},
				AUDIT_CTX
			);
			if (closeMark.error) throw closeMark.error;

			await page.setViewportSize({ width: 1440, height: 900 });
			await signInCustom(page, editor.email, editor.password);

			const listUrl = `/authorizations?search=${encodeURIComponent(`Compact_${suffix}`)}&facilityId=${fac.data.id}&closed=all`;
			await page.goto(listUrl);

			// Desktop table headers: no Member ID, Facility and Insurance remain separate columns
			const headers = await page.locator('thead th').allTextContents();
			expect(headers.map((h) => h.trim())).toEqual([
				'Patient',
				'Facility',
				'Insurance',
				'Auth #',
				'Qty',
				'Start date',
				'Renew on',
				'Status',
				'Actions'
			]);
			await expect(page.locator('table')).not.toContainText(`HIDE-MEM-`);

			// No separate View/Edit buttons outside kebab menu
			await expect(
				page.locator('tbody').getByRole('link', { name: 'View', exact: true })
			).toHaveCount(0);
			await expect(
				page.locator('tbody').getByRole('link', { name: 'Edit', exact: true })
			).toHaveCount(0);
			await expect(page.locator('[data-testid="renewal-progress-badge"]')).toHaveCount(0);
			await expect(page.locator('[data-testid="overdue-badge"]')).toHaveCount(0);
			await expect(page.locator('[data-testid="starts-in-future-badge"]')).toHaveCount(0);

			// Verify single badge priority + future-start secondary text + red overdue date
			const futureRow = page.locator(`tbody tr[data-authorization-id="${futureId}"]`);
			await expect(futureRow.getByTestId('authorization-status-badge')).toHaveText('Active');
			await expect(futureRow.getByTestId('future-start-text')).toHaveText(
				`Starts ${formatDate(futureStart)}`
			);
			await expect(futureRow.locator('td').nth(1)).toHaveText(facilityName);
			await expect(futureRow.locator('td').nth(2)).toHaveText(insuranceName);

			const copyButtonName = `Copy auth number ${futureAuthNumber}`;
			const desktopCopy = futureRow.getByRole('button', { name: copyButtonName, exact: true });
			await expect(desktopCopy).toHaveAttribute('title', `${futureAuthNumber} — click to copy`);
			const patient = futureRow.getByRole('link', { name: futurePatientName, exact: true });
			const facility = futureRow.getByText(facilityName, { exact: true });
			const insurance = futureRow.getByText(insuranceName, { exact: true });
			await expect(patient).toHaveAttribute('title', futurePatientName);
			await expect(facility).toHaveAttribute('title', facilityName);
			await expect(insurance).toHaveAttribute('title', insuranceName);
			for (const value of [patient, facility, insurance, desktopCopy.getByText(futureAuthNumber)]) {
				await expect(value).toBeVisible();
				await expect(value).toHaveCSS('text-overflow', 'ellipsis');
				await expect(value).toHaveCSS('white-space', 'nowrap');
				await expect(value).toHaveCSS('overflow', 'hidden');
				expect(await value.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
					true
				);
			}

			await page.evaluate(() => {
				document.execCommand = (command) => {
					const active = document.activeElement;
					if (command !== 'copy' || !(active instanceof HTMLTextAreaElement)) return false;
					document.body.dataset.copiedAuthNumber = active.value.slice(
						active.selectionStart,
						active.selectionEnd
					);
					return true;
				};
			});
			await desktopCopy.click();
			await expect(page.locator('body')).toHaveAttribute(
				'data-copied-auth-number',
				futureAuthNumber
			);
			const copiedToast = page.getByText('Auth number copied', { exact: true });
			await expect(copiedToast).toBeVisible();
			await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
			await expect(copiedToast).toBeHidden();

			await page.setViewportSize({ width: 390, height: 844 });
			const futureCard = page.locator(`article[data-authorization-card-id="${futureId}"]`);
			const mobileCopy = futureCard.getByRole('button', { name: copyButtonName, exact: true });
			const mobileNumber = mobileCopy.getByText(futureAuthNumber, { exact: true });
			await expect(mobileNumber).toBeVisible();
			expect(
				await mobileNumber.evaluate((element) => {
					const text = document.createRange();
					text.selectNodeContents(element);
					return text.getClientRects().length;
				})
			).toBeGreaterThan(1);
			await page.evaluate(() => {
				delete document.body.dataset.copiedAuthNumber;
			});
			await mobileCopy.click();
			await expect(page.locator('body')).toHaveAttribute(
				'data-copied-auth-number',
				futureAuthNumber
			);
			await expect(copiedToast).toBeVisible();
			await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
			await page.setViewportSize({ width: 1440, height: 900 });

			const requestedRow = page.locator(`tbody tr[data-authorization-id="${reqCreate.data}"]`);
			await expect(requestedRow.getByTestId('authorization-status-badge')).toHaveText('Requested');
			await expect(requestedRow.locator('span.text-red-700')).toHaveText(formatDate(overdueRenew));

			const expiredRow = page.locator(`tbody tr[data-authorization-id="${expCreate.data}"]`);
			await expect(expiredRow.getByTestId('authorization-status-badge')).toHaveText('Expired');

			const pendingRow = page.locator(`tbody tr[data-authorization-id="${pendCreate.data}"]`);
			await expect(pendingRow.getByTestId('authorization-status-badge')).toHaveText(
				'Pending approval'
			);
			const pendingAuthNumber = pendingRow.getByRole('cell').nth(3);
			await expect(pendingAuthNumber).toHaveText('—');
			await expect(pendingAuthNumber.getByRole('button')).toHaveCount(0);

			const closedTr = page.locator(`tbody tr[data-authorization-id="${closedCreate.data}"]`);
			await expect(closedTr.getByTestId('authorization-status-badge')).toHaveText('Closed');

			await page.getByRole('button', { name: 'Status', exact: true }).click();
			await expect(page.locator('tbody').getByTestId('authorization-status-badge')).toHaveText([
				'Closed',
				'Pending approval',
				'Expired',
				'Requested',
				'Active'
			]);

			// Kebab View navigates to detail page
			await futureRow.getByRole('button', { name: /Actions for/ }).click();
			await expect(page.getByRole('menuitem', { name: 'View', exact: true })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
			await page.getByRole('menuitem', { name: 'View', exact: true }).click();
			await expect(page).toHaveURL(new RegExp(`/authorizations/${futureId}`));
			await page.goBack();
			await expect(futureRow).toBeVisible();

			// Kebab Close -> Reopen directly from the list
			await futureRow.getByRole('button', { name: /Actions for/ }).click();
			await page.getByRole('menuitem', { name: 'Close', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Close authorization' }).click();
			await expect(futureRow.getByTestId('authorization-status-badge')).toHaveText('Closed');

			await futureRow.getByRole('button', { name: /Actions for/ }).click();
			await expect(page.getByRole('menuitem', { name: 'Correct', exact: true })).toBeVisible();
			await page.getByRole('menuitem', { name: 'Reopen', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Reopen authorization' }).click();
			await expect(futureRow.getByTestId('authorization-status-badge')).toHaveText('Active');
			await expect(futureRow.getByTestId('future-start-text')).toHaveText(
				`Starts ${formatDate(futureStart)}`
			);

			// Kebab Delete directly from the list
			await pendingRow.getByRole('button', { name: /Actions for/ }).click();
			await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
			await page.getByRole('dialog').getByRole('button', { name: 'Delete authorization' }).click();
			await expect(pendingRow).toHaveCount(0);

			// Mobile cards omit Member ID, keep single badge + future-start text, and open kebab menu
			await page.setViewportSize({ width: 390, height: 844 });
			await expect(futureCard).toBeVisible();
			await expect(futureCard).not.toContainText('Member ID');
			await expect(futureCard).not.toContainText('HIDE-MEM-');
			await expect(futureCard.getByTestId('authorization-status-badge')).toHaveText('Active');
			await expect(futureCard.getByTestId('future-start-text')).toHaveText(
				`Starts ${formatDate(futureStart)}`
			);
			await futureCard.getByRole('button', { name: /Actions for/ }).click();
			await expect(page.getByRole('menuitem', { name: 'View', exact: true })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	});

	test('saves, reopens, edits, clears, preserves return navigation, isolates across users, and removes personal default views', async ({
		page,
		dbAdmin
	}) => {
		const tracker = createTracker();
		const overrideUserIds: string[] = [];
		try {
			const suffix = randomUUID().slice(0, 8);
			const userA = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'insurance.read',
				'authorization.read',
				'authorization.create',
				'authorization.update'
			]);
			const userB = await createUserWithPermissions(dbAdmin, tracker, [
				'patient.read',
				'insurance.read',
				'authorization.read'
			]);
			overrideUserIds.push(userA.userId, userB.userId);

			const fac = await dbAdmin
				.from('facilities')
				.insert({ name: `DefView Fac ${suffix}` })
				.select()
				.single();
			if (fac.error) throw fac.error;
			tracker.facilityIds.push(fac.data.id);

			const ins = await dbAdmin
				.from('insurances')
				.insert({ name: `DefView Ins ${suffix}` })
				.select()
				.single();
			if (ins.error) throw ins.error;
			tracker.insuranceIds.push(ins.data.id);

			const patient = await dbAdmin
				.from('patients')
				.insert({
					first_name: 'DefaultFirst',
					last_name: `DefView_${suffix}`,
					date_of_birth: '1982-05-12'
				})
				.select()
				.single();
			if (patient.error) throw patient.error;
			tracker.patientIds.push(patient.data.id);

			const openRes = await createAuthorization(
				userA.client,
				{
					patient: { mode: 'existing', patientId: patient.data.id },
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: `OPEN-DEF-${suffix}`,
						qty: 40,
						start_date: '2026-12-01',
						end_date: '2027-02-28',
						renew_on: '2027-02-10',
						request_method: 'Online'
					}
				},
				AUDIT_CTX
			);
			if (openRes.error || !openRes.data) throw openRes.error ?? new Error('open create failed');
			const openId = openRes.data;
			tracker.authorizationIds.push(openId);

			const closedRes = await createAuthorization(
				userA.client,
				{
					patient: { mode: 'existing', patientId: patient.data.id },
					fields: {
						facility_id: fac.data.id,
						insurance_id: ins.data.id,
						auth_number: `CLOSED-DEF-${suffix}`,
						qty: 12,
						start_date: '2026-09-01',
						end_date: '2026-11-30',
						renew_on: '2026-11-10',
						request_method: 'Fax'
					}
				},
				AUDIT_CTX
			);
			if (closedRes.error || !closedRes.data) {
				throw closedRes.error ?? new Error('closed create failed');
			}
			const closedId = closedRes.data;
			tracker.authorizationIds.push(closedId);

			const closedSnap = await dbAdmin
				.from('authorizations')
				.select('updated_at')
				.eq('id', closedId)
				.single();
			if (closedSnap.error) throw closedSnap.error;
			const closeMark = await setAuthorizationClosed(
				userA.client,
				{ id: closedId, expectedUpdatedAt: closedSnap.data.updated_at, closed: true },
				AUDIT_CTX
			);
			if (closeMark.error) throw closeMark.error;

			await page.setViewportSize({ width: 1440, height: 900 });
			await signInCustom(page, userA.email, userA.password);

			// 1. Apply facility + open-only + sort qty desc + pageSize 50, then save as default
			const listBody = page.locator('tbody');
			await page.goto(
				`/authorizations?facilityId=${fac.data.id}&closed=open&sort=qty&dir=desc&pageSize=50`
			);
			await expect(listBody.getByText(`OPEN-DEF-${suffix}`)).toBeVisible();
			await expect(listBody.getByText(`CLOSED-DEF-${suffix}`)).toHaveCount(0);

			await page.getByRole('button', { name: 'Save as my default', exact: true }).click();
			await expect(page.getByTestId('authorization-default-view-status')).toContainText(
				'Using your saved default'
			);
			await expect(page).toHaveURL(
				new RegExp(`facilityId=${fac.data.id}.*closed=open.*sort=qty&dir=desc&pageSize=50`)
			);

			// 2. Reopen bare /authorizations -> saved view applied
			await page.goto('/authorizations');
			await expect(listBody.getByText(`OPEN-DEF-${suffix}`)).toBeVisible();
			await expect(listBody.getByText(`CLOSED-DEF-${suffix}`)).toHaveCount(0);
			await expect(page.getByRole('combobox', { name: 'Results per page' })).toHaveValue('50');

			// 3. List-origin returnTo from a saved-default landing preserves explicit URL for detail and New authorization
			await page.locator(`tbody tr[data-authorization-id="${openId}"] a`).first().click();
			await expect(page).toHaveURL(new RegExp(`/authorizations/${openId}\\?returnTo=`));
			await page.getByRole('link', { name: 'Back to Authorizations' }).click();
			await expect(page).toHaveURL(
				new RegExp(`facilityId=${fac.data.id}.*closed=open.*sort=qty&dir=desc&pageSize=50`)
			);

			await page.goto('/authorizations');
			await page.getByRole('link', { name: 'New authorization' }).first().click();
			await expect(page).toHaveURL(/\/authorizations\/new\?returnTo=/);
			await page.getByRole('link', { name: 'Back to Authorizations' }).click();
			await expect(page).toHaveURL(
				new RegExp(`facilityId=${fac.data.id}.*closed=open.*sort=qty&dir=desc&pageSize=50`)
			);

			// 4. Clear filters beats open-only personal default, keeps sort & pageSize, and leaves personal override intact
			await page.getByRole('button', { name: 'Clear filters' }).first().click();
			await expect(page).toHaveURL(/\/authorizations\?sort=qty&dir=desc&pageSize=50$/);
			await expect(page.getByRole('combobox', { name: 'Results per page' })).toHaveValue('50');
			await expect(page.getByRole('link', { name: 'Open my default' })).toBeVisible();

			await page.getByRole('link', { name: 'Open my default' }).click();
			await expect(page).toHaveURL(/\/authorizations$/);
			await expect(listBody.getByText(`OPEN-DEF-${suffix}`)).toBeVisible();
			await expect(listBody.getByText(`CLOSED-DEF-${suffix}`)).toHaveCount(0);

			// 5. Edit personal default in Settings -> Manage Preferences
			await page.goto('/setting/manage/preferences');
			const card = page.getByTestId('authorizations-default-view-card');
			await expect(card).toBeVisible();
			await expect(card.locator('select[name="facilityId"]')).toHaveValue(String(fac.data.id));
			await expect(card.locator('select[name="closed"]')).toHaveValue('open');
			await expect(card.locator('select[name="pageSize"]')).toHaveValue('50');

			await card.locator('select[name="closed"]').selectOption('closed');
			await card.locator('select[name="sortKey"]').selectOption('');
			await card.locator('select[name="pageSize"]').selectOption('25');
			await card.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(card.locator('select[name="closed"]')).toHaveValue('closed');

			await page.goto('/authorizations');
			await expect(listBody.getByText(`CLOSED-DEF-${suffix}`)).toBeVisible();
			await expect(listBody.getByText(`OPEN-DEF-${suffix}`)).toHaveCount(0);

			// 6. Second user opening bare /authorizations is unaffected by User A's personal default
			await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
			await expect(page).toHaveURL(/\/signin$/);
			await signInCustom(page, userB.email, userB.password);
			await page.goto('/authorizations');
			await expect(page.getByTestId('authorization-default-view-status')).toContainText(
				'Using built-in default'
			);
			await expect(page.getByRole('button', { name: 'Remove my default' })).toHaveCount(0);

			// 7. User A removes personal default from the list -> returns to bare /authorizations showing built-in default
			await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
			await expect(page).toHaveURL(/\/signin$/);
			await signInCustom(page, userA.email, userA.password);
			await page.goto('/authorizations');
			await page.getByRole('button', { name: 'Remove my default', exact: true }).click();
			await expect(page).toHaveURL(/\/authorizations$/);
			await expect(page.getByTestId('authorization-default-view-status')).toContainText(
				'Using built-in default'
			);
			await expect(page.getByRole('button', { name: 'Remove my default' })).toHaveCount(0);
		} finally {
			if (overrideUserIds.length > 0) {
				await dbAdmin.from('preference_users').delete().in('user_id', overrideUserIds);
			}
			await cleanupTracker(dbAdmin, tracker);
		}
	});
});
