import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import {
	createFacility,
	getFacilities,
	mapFacilityRpcError,
	renameFacility
} from '../../src/lib/server/db/facilities';
import { expect, signIn, test, userClient } from './fixtures';

const AUDIT_CTX = {
	ipAddress: '203.0.113.55',
	userAgent: 'FacilityOpsE2E/1.0'
};

const FACILITY_RPC_SIGNATURES = [
	'public.create_facility(text, text, text)',
	'public.rename_facility(bigint, timestamptz, text, text, text)'
] as const;

function runTestDbSql(sql: string): string {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) {
		throw new Error('DATABASE_URL is not set');
	}
	const direct = spawnSync('psql', [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-tA', '-c', sql], {
		encoding: 'utf8'
	});
	if (!direct.error) {
		if (direct.status !== 0) {
			throw new Error(`psql failed (${direct.status}): ${direct.stderr}`);
		}
		return direct.stdout.trim();
	}
	if ((direct.error as NodeJS.ErrnoException).code !== 'ENOENT') {
		throw direct.error;
	}

	const root = process.cwd();
	const project = `denials-tracker-test-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
	const viaDocker = spawnSync(
		'docker',
		[
			'compose',
			'--project-name',
			project,
			'--env-file',
			resolve(root, '.env.test.local'),
			'-f',
			resolve(root, 'docker-compose.test.yml'),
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
			'-tA',
			'-c',
			sql
		],
		{ encoding: 'utf8' }
	);
	if (viaDocker.error) throw viaDocker.error;
	if (viaDocker.status !== 0) {
		throw new Error(`docker compose exec psql failed (${viaDocker.status}): ${viaDocker.stderr}`);
	}
	return viaDocker.stdout.trim();
}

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
	for (const id of [...tracker.authorizationIds].reverse()) {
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
	const email = `fac-ops-${suffix}@example.test`;
	const password = `TestPass!${suffix}99`;

	const roleRes = await dbAdmin
		.from('roles')
		.insert({ role_name: `FacOpsRole-${suffix}` })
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
		username: `fac_ops_${suffix}`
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

async function signInWithCredentials(page: Page, user: { email: string; password: string }) {
	await page.goto('/signin');
	await page.locator('input[name="email"]').fill(user.email);
	await page.locator('input[name="password"]').fill(user.password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await expect(page).toHaveURL(/\/record$/);
}

const facilitiesPath = '/setting/admin/facilities';
const siblingAdminPaths = ['users', 'roles', 'labels', 'preferences', 'audit', 'backups'].map(
	(route) => `/setting/admin/${route}`
);

const standaloneTest = test.extend<{
	tracker: CleanupTracker;
	facilityManager: Awaited<ReturnType<typeof createUserWithPermissions>>;
	adminReadOnly: Awaited<ReturnType<typeof createUserWithPermissions>>;
	seededFacility: Database['public']['Tables']['facilities']['Row'];
	newFacilityName: string;
}>({
	tracker: async ({ dbAdmin }, use) => {
		const tracker = createTracker();
		try {
			await use(tracker);
		} finally {
			await cleanupTracker(dbAdmin, tracker);
		}
	},
	facilityManager: async ({ dbAdmin, tracker }, use) => {
		await use(await createUserWithPermissions(dbAdmin, tracker, ['facility.manage']));
	},
	adminReadOnly: async ({ dbAdmin, tracker }, use) => {
		await use(await createUserWithPermissions(dbAdmin, tracker, ['admin.read']));
	},
	seededFacility: async ({ dbAdmin, tracker }, use) => {
		const { data, error } = await dbAdmin
			.from('facilities')
			.insert({ name: `Facility ${randomUUID().slice(0, 8)}` })
			.select()
			.single();
		if (error) throw error;
		tracker.facilityIds.push(data.id);
		await use(data);
	},
	newFacilityName: async ({ dbAdmin }, use) => {
		const name = `New Facility ${randomUUID().slice(0, 8)}`;
		try {
			await use(name);
		} finally {
			const { error } = await dbAdmin.from('facilities').delete().eq('name', name);
			if (error) throw error;
		}
	}
});

async function expectNoFacilityChanges(
	dbAdmin: SupabaseClient<Database>,
	seededFacility: Database['public']['Tables']['facilities']['Row'],
	newFacilityName: string
) {
	const seeded = await dbAdmin.from('facilities').select().eq('id', seededFacility.id).single();
	expect(seeded.error).toBeNull();
	expect(seeded.data).toEqual(seededFacility);
	const created = await dbAdmin.from('facilities').select('id').eq('name', newFacilityName);
	expect(created.error).toBeNull();
	expect(created.data).toEqual([]);
}

standaloneTest.describe('standalone facility', () => {
	standaloneTest(
		'lists a seeded row through RLS with facility.manage alone',
		async ({ facilityManager, seededFacility }) => {
			const list = await getFacilities(facilityManager.client);
			expect(list.error).toBeNull();
			expect(list.data).toContainEqual(seededFacility);
		}
	);

	standaloneTest(
		'persists a create through the REST RPC',
		async ({ dbAdmin, facilityManager, newFacilityName }) => {
			const created = await createFacility(
				facilityManager.client,
				{ name: newFacilityName },
				AUDIT_CTX
			);
			expect(created.error).toBeNull();
			expect(created.data).toEqual(expect.any(Number));

			const stored = await dbAdmin
				.from('facilities')
				.select('id')
				.eq('name', newFacilityName)
				.single();
			expect(stored.error).toBeNull();
			expect(stored.data?.id).toBe(created.data);
		}
	);

	standaloneTest(
		'persists a rename through the REST RPC',
		async ({ dbAdmin, facilityManager, seededFacility }) => {
			const name = `Renamed ${seededFacility.name}`;
			const renamed = await renameFacility(
				facilityManager.client,
				{ id: seededFacility.id, expectedUpdatedAt: seededFacility.updated_at, name },
				AUDIT_CTX
			);
			expect(renamed.error).toBeNull();
			expect(renamed.data).toBe(seededFacility.id);

			const stored = await dbAdmin
				.from('facilities')
				.select('name')
				.eq('id', seededFacility.id)
				.single();
			expect(stored.error).toBeNull();
			expect(stored.data?.name).toBe(name);
		}
	);

	for (const { device, viewport, navSelector } of [
		{
			device: 'desktop',
			viewport: { width: 1280, height: 800 },
			navSelector: '[aria-label="Admin settings"]'
		},
		{ device: 'mobile', viewport: { width: 375, height: 812 }, navSelector: '.md\\:hidden' }
	]) {
		standaloneTest(
			`opens Facilities from ${device} Settings navigation`,
			async ({ page, facilityManager }) => {
				await signInWithCredentials(page, facilityManager);
				await page.setViewportSize(viewport);
				await page.goto('/setting/manage/account');

				const link = page.locator(navSelector).locator(`a[href="${facilitiesPath}"]`);
				await expect(link).toBeVisible();
				await link.click();
				await expect(page).toHaveURL(new RegExp(`${facilitiesPath}$`));
				await expect(page.getByRole('heading', { name: 'Facilities', exact: true })).toBeVisible();
			}
		);
	}

	standaloneTest(
		'returns 200 for the Facilities page and displays the seeded row',
		async ({ page, facilityManager, seededFacility }) => {
			await signInWithCredentials(page, facilityManager);
			const response = await page.goto(facilitiesPath);
			expect(response?.status()).toBe(200);
			await expect(page).toHaveURL(new RegExp(`${facilitiesPath}$`));
			await expect(
				page.getByRole('cell', { name: seededFacility.name, exact: true })
			).toBeVisible();
		}
	);

	standaloneTest(
		'persists a create through the Facilities form',
		async ({ dbAdmin, page, facilityManager, newFacilityName }) => {
			await signInWithCredentials(page, facilityManager);
			await page.goto(facilitiesPath);
			await page.getByRole('button', { name: 'Add facility' }).click();
			await page.getByLabel('Facility name', { exact: true }).fill(newFacilityName);
			await page.getByRole('button', { name: 'Create facility' }).click();
			await expect(page.getByRole('cell', { name: newFacilityName, exact: true })).toBeVisible();

			const stored = await dbAdmin
				.from('facilities')
				.select('id')
				.eq('name', newFacilityName)
				.single();
			expect(stored.error).toBeNull();
			expect(stored.data?.id).toEqual(expect.any(Number));
		}
	);

	standaloneTest(
		'persists a rename through the Facilities form',
		async ({ dbAdmin, page, facilityManager, seededFacility }) => {
			await signInWithCredentials(page, facilityManager);
			await page.goto(facilitiesPath);
			const name = `Renamed ${seededFacility.name}`;
			const row = page.getByRole('row').filter({
				has: page.getByRole('cell', { name: seededFacility.name, exact: true })
			});
			await row.getByRole('button', { name: 'Rename' }).click();
			await page.getByRole('textbox', { name: 'Facility name', exact: true }).fill(name);
			await page.getByRole('button', { name: 'Save', exact: true }).click();
			await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();

			const stored = await dbAdmin
				.from('facilities')
				.select('name')
				.eq('id', seededFacility.id)
				.single();
			expect(stored.error).toBeNull();
			expect(stored.data?.name).toBe(name);
		}
	);

	standaloneTest(
		'denies direct table writes with facility.manage alone',
		async ({ dbAdmin, facilityManager, seededFacility, newFacilityName }) => {
			const insert = await facilityManager.client
				.from('facilities')
				.insert({ name: newFacilityName });
			expect(insert.error?.code).toBe('42501');
			const update = await facilityManager.client
				.from('facilities')
				.update({ name: `Renamed ${seededFacility.name}` })
				.eq('id', seededFacility.id);
			expect(update.error?.code).toBe('42501');
			const remove = await facilityManager.client
				.from('facilities')
				.delete()
				.eq('id', seededFacility.id);
			expect(remove.error?.code).toBe('42501');

			await expectNoFacilityChanges(dbAdmin, seededFacility, newFacilityName);
		}
	);

	standaloneTest(
		'hides facilities from admin.read alone under RLS',
		async ({ adminReadOnly, seededFacility }) => {
			const result = await adminReadOnly.client
				.from('facilities')
				.select('id')
				.eq('id', seededFacility.id);
			expect(result.error).toBeNull();
			expect(result.data).toEqual([]);
		}
	);

	standaloneTest(
		'denies both facility RPCs with admin.read alone',
		async ({ dbAdmin, adminReadOnly, seededFacility, newFacilityName }) => {
			const create = await createFacility(
				adminReadOnly.client,
				{ name: newFacilityName },
				AUDIT_CTX
			);
			expect(create.error).toMatchObject({ code: '42501', hint: 'forbidden' });

			const rename = await renameFacility(
				adminReadOnly.client,
				{
					id: seededFacility.id,
					expectedUpdatedAt: seededFacility.updated_at,
					name: `Renamed ${seededFacility.name}`
				},
				AUDIT_CTX
			);
			expect(rename.error).toMatchObject({ code: '42501', hint: 'forbidden' });

			await expectNoFacilityChanges(dbAdmin, seededFacility, newFacilityName);
		}
	);

	standaloneTest(
		'denies the Facilities link, page, and both actions with admin.read alone',
		async ({ dbAdmin, page, adminReadOnly, seededFacility, newFacilityName }) => {
			await signInWithCredentials(page, adminReadOnly);
			await page.goto('/setting/manage/account');
			await expect(page.locator(`a[href="${facilitiesPath}"]`)).toHaveCount(0);

			const response = await page.request.get(facilitiesPath, { maxRedirects: 0 });
			expect(response.status()).toBe(403);

			const origin = new URL(page.url()).origin;
			const create = await page.request.post(`${facilitiesPath}?/createFacility`, {
				form: { name: newFacilityName },
				headers: { Origin: origin },
				maxRedirects: 0
			});
			expect(create.status()).toBe(403);

			const rename = await page.request.post(`${facilitiesPath}?/renameFacility`, {
				form: {
					id: String(seededFacility.id),
					expected_updated_at: seededFacility.updated_at,
					name: `Renamed ${seededFacility.name}`
				},
				headers: { Origin: origin },
				maxRedirects: 0
			});
			expect(rename.status()).toBe(403);

			await expectNoFacilityChanges(dbAdmin, seededFacility, newFacilityName);
		}
	);

	standaloneTest(
		'hides sibling admin links and denies all sibling pages in hosted mode',
		async ({ page, facilityManager }) => {
			expect(process.env.BACKUP_UI).not.toBe('selfhosted');
			await signInWithCredentials(page, facilityManager);
			await page.goto('/setting/manage/account');

			for (const path of siblingAdminPaths) {
				await expect(page.locator(`a[href="${path}"]`)).toHaveCount(0);
				const response = await page.request.get(path, { maxRedirects: 0 });
				expect(response.status(), path).toBe(403);
			}
		}
	);

	standaloneTest(
		'denies Users even with facility.manage and user.read',
		async ({ dbAdmin, page, tracker }) => {
			const user = await createUserWithPermissions(dbAdmin, tracker, [
				'facility.manage',
				'user.read'
			]);
			await signInWithCredentials(page, user);
			await page.goto('/setting/manage/account');
			await expect(page.locator('a[href="/setting/admin/users"]')).toHaveCount(0);
			const response = await page.request.get('/setting/admin/users', { maxRedirects: 0 });
			expect(response.status()).toBe(403);
		}
	);
});

test('facility RPC privileges revoke PUBLIC/anon and enforce authenticated execution', async () => {
	const anonDb = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false }
		}
	);

	for (const signature of FACILITY_RPC_SIGNATURES) {
		expect(
			runTestDbSql(`SELECT has_function_privilege('public', '${signature}', 'EXECUTE');`),
			`public should not have EXECUTE on ${signature}`
		).toBe('f');
		expect(
			runTestDbSql(`SELECT has_function_privilege('anon', '${signature}', 'EXECUTE');`),
			`anon should not have EXECUTE on ${signature}`
		).toBe('f');
		expect(
			runTestDbSql(`SELECT has_function_privilege('authenticated', '${signature}', 'EXECUTE');`),
			`authenticated should have EXECUTE on ${signature}`
		).toBe('t');
	}

	const anonCreate = await createFacility(anonDb, { name: 'Anon Facility' }, AUDIT_CTX);
	expect(anonCreate.error?.code).toBe('42501');

	const anonRename = await renameFacility(
		anonDb,
		{
			id: 1,
			expectedUpdatedAt: '2026-12-16T00:00:00.000000+00:00',
			name: 'Anon Rename'
		},
		AUDIT_CTX
	);
	expect(anonRename.error?.code).toBe('42501');
});

test('facility RPCs enforce validation, duplicate checks, optimistic concurrency, audit context, and rollback on audit failure', async ({
	dbAdmin
}) => {
	const tracker = createTracker();
	const tag = randomUUID().slice(0, 8);

	try {
		const adminDb = await userClient('admin');
		const adminUser = (await adminDb.auth.getUser()).data.user;
		expect(adminUser).not.toBeNull();

		// Blank, tab/newline-only, and overlong names are rejected
		const blankRes = await createFacility(adminDb, { name: '   ' }, AUDIT_CTX);
		expect(blankRes.error).not.toBeNull();
		expect(mapFacilityRpcError(blankRes.error!)).toMatchObject({
			status: 400,
			code: 'validation_error',
			field: 'name'
		});

		const tabNewlineBlankRes = await createFacility(adminDb, { name: '\t\n\r\f\v' }, AUDIT_CTX);
		expect(tabNewlineBlankRes.error).not.toBeNull();
		expect(tabNewlineBlankRes.error?.code).toBe('22023');
		expect(mapFacilityRpcError(tabNewlineBlankRes.error!)).toMatchObject({
			status: 400,
			code: 'validation_error',
			field: 'name'
		});

		// Direct SQL constraint rejects leading/trailing tabs/newlines on public.facilities
		const directUntrimmedInsert = await dbAdmin
			.from('facilities')
			.insert({ name: `\tDirect Untrimmed ${tag}\n` });
		expect(directUntrimmedInsert.error?.code).toBe('23514');

		const overlongRes = await createFacility(adminDb, { name: 'F'.repeat(201) }, AUDIT_CTX);
		expect(overlongRes.error).not.toBeNull();
		expect(mapFacilityRpcError(overlongRes.error!)).toMatchObject({
			status: 400,
			code: 'validation_error',
			field: 'name'
		});

		// Create with surrounding tabs/newlines/spaces/vertical-tabs normalizes name and preserves leading/trailing 'v'
		const baseName = `vNorth Dialysis ${tag}v`;
		const created = await createFacility(adminDb, { name: `\t\n  ${baseName}  \r\f\v` }, AUDIT_CTX);
		expect(created.error).toBeNull();
		expect(typeof created.data).toBe('number');
		const facilityId = created.data!;
		tracker.facilityIds.push(facilityId);

		const rowAfterCreate = await dbAdmin
			.from('facilities')
			.select('*')
			.eq('id', facilityId)
			.single();
		expect(rowAfterCreate.error).toBeNull();
		expect(rowAfterCreate.data!.name).toBe(baseName);

		const createAudit = await dbAdmin
			.from('audit_log')
			.select('*')
			.eq('resource_type', 'facility')
			.eq('resource_id', String(facilityId))
			.eq('action', 'create');
		expect(createAudit.error).toBeNull();
		expect(createAudit.data).toHaveLength(1);
		expect(createAudit.data![0]).toMatchObject({
			user_id: adminUser!.id,
			ip_address: AUDIT_CTX.ipAddress,
			user_agent: AUDIT_CTX.userAgent,
			details: {}
		});
		expect(createAudit.data![0].request_id).toBeTruthy();

		// Case-insensitive duplicate and tab/newline-padded duplicate rejected with 409
		const dupCreate = await createFacility(adminDb, { name: baseName.toUpperCase() }, AUDIT_CTX);
		expect(dupCreate.error).not.toBeNull();
		expect(mapFacilityRpcError(dupCreate.error!)).toMatchObject({
			status: 409,
			code: 'duplicate_name',
			field: 'name'
		});

		const tabDupCreate = await createFacility(adminDb, { name: `\t\n${baseName}\r\n` }, AUDIT_CTX);
		expect(tabDupCreate.error).not.toBeNull();
		expect(mapFacilityRpcError(tabDupCreate.error!)).toMatchObject({
			status: 409,
			code: 'duplicate_name',
			field: 'name'
		});

		// Second facility for duplicate-on-rename testing
		const secondName = `South Dialysis ${tag}`;
		const secondRes = await createFacility(adminDb, { name: secondName }, AUDIT_CTX);
		expect(secondRes.error).toBeNull();
		const secondId = secondRes.data!;
		tracker.facilityIds.push(secondId);

		// Rename with tab/newline-only name rejected with 400
		const tabBlankRename = await renameFacility(
			adminDb,
			{
				id: facilityId,
				expectedUpdatedAt: rowAfterCreate.data!.updated_at,
				name: '\t\n\r\f\v'
			},
			AUDIT_CTX
		);
		expect(tabBlankRename.error?.code).toBe('22023');
		expect(mapFacilityRpcError(tabBlankRename.error!)).toMatchObject({
			status: 400,
			code: 'validation_error',
			field: 'name'
		});

		// Rename to another facility's name (case-insensitive or differing only by surrounding tabs/newlines) rejected
		const dupRename = await renameFacility(
			adminDb,
			{
				id: facilityId,
				expectedUpdatedAt: rowAfterCreate.data!.updated_at,
				name: secondName.toLowerCase()
			},
			AUDIT_CTX
		);
		expect(dupRename.error).not.toBeNull();
		expect(mapFacilityRpcError(dupRename.error!)).toMatchObject({
			status: 409,
			code: 'duplicate_name',
			field: 'name'
		});

		const tabDupRename = await renameFacility(
			adminDb,
			{
				id: facilityId,
				expectedUpdatedAt: rowAfterCreate.data!.updated_at,
				name: `\t\n${secondName}\r\n`
			},
			AUDIT_CTX
		);
		expect(tabDupRename.error).not.toBeNull();
		expect(mapFacilityRpcError(tabDupRename.error!)).toMatchObject({
			status: 409,
			code: 'duplicate_name',
			field: 'name'
		});

		// Rename with valid token and surrounding tabs/newlines normalizes name and writes update|facility audit
		const renamedName = `North Dialysis Center ${tag}`;
		const originalToken = rowAfterCreate.data!.updated_at;
		const renamed = await renameFacility(
			adminDb,
			{
				id: facilityId,
				expectedUpdatedAt: originalToken,
				name: `\t\n  ${renamedName}  \r\f\v`
			},
			AUDIT_CTX
		);
		expect(renamed.error).toBeNull();
		expect(renamed.data).toBe(facilityId);

		const rowAfterRename = await dbAdmin
			.from('facilities')
			.select('*')
			.eq('id', facilityId)
			.single();
		expect(rowAfterRename.error).toBeNull();
		expect(rowAfterRename.data!.name).toBe(renamedName);

		const updateAudit = await dbAdmin
			.from('audit_log')
			.select('*')
			.eq('resource_type', 'facility')
			.eq('resource_id', String(facilityId))
			.eq('action', 'update');
		expect(updateAudit.error).toBeNull();
		expect(updateAudit.data).toHaveLength(1);
		expect(updateAudit.data![0]).toMatchObject({
			user_id: adminUser!.id,
			ip_address: AUDIT_CTX.ipAddress,
			user_agent: AUDIT_CTX.userAgent,
			details: {}
		});
		expect(updateAudit.data![0].request_id).toBeTruthy();

		// Stale rename using the pre-rename token fails with 409 stale_record
		const staleRename = await renameFacility(
			adminDb,
			{
				id: facilityId,
				expectedUpdatedAt: originalToken,
				name: `Stale Rename ${tag}`
			},
			AUDIT_CTX
		);
		expect(staleRename.error).not.toBeNull();
		expect(mapFacilityRpcError(staleRename.error!)).toMatchObject({
			status: 409,
			code: 'stale_record'
		});

		// Audit-context fallback from request.headers when p_ip_address/p_user_agent are null
		const accessToken = (await adminDb.auth.getSession()).data.session!.access_token;
		const fallbackClient = createClient<Database>(
			process.env.PUBLIC_SUPABASE_URL!,
			process.env.PUBLIC_SUPABASE_ANON_KEY!,
			{
				auth: { persistSession: false, autoRefreshToken: false },
				global: {
					headers: {
						Authorization: `Bearer ${accessToken}`,
						'x-forwarded-for': '198.51.100.88, 10.0.0.1',
						'user-agent': 'FallbackFacilityUA/1.0'
					}
				}
			}
		);
		const fallbackName = `Fallback Facility ${tag}`;
		const fallbackRes = await createFacility(
			fallbackClient,
			{ name: fallbackName },
			{ ipAddress: null, userAgent: null }
		);
		expect(fallbackRes.error).toBeNull();
		tracker.facilityIds.push(fallbackRes.data!);

		const fallbackAudit = await dbAdmin
			.from('audit_log')
			.select('ip_address, user_agent')
			.eq('resource_type', 'facility')
			.eq('resource_id', String(fallbackRes.data!))
			.eq('action', 'create')
			.single();
		expect(fallbackAudit.error).toBeNull();
		expect(fallbackAudit.data).toEqual({
			ip_address: '198.51.100.88',
			user_agent: 'FallbackFacilityUA/1.0'
		});

		// Whitespace-only user-agent metadata cannot pass as valid audit context (tabs/newlines/spaces)
		const whitespaceUaClient = createClient<Database>(
			process.env.PUBLIC_SUPABASE_URL!,
			process.env.PUBLIC_SUPABASE_ANON_KEY!,
			{
				auth: { persistSession: false, autoRefreshToken: false },
				global: {
					headers: {
						Authorization: `Bearer ${accessToken}`,
						'x-forwarded-for': 'not-an-ip',
						'user-agent': '\t \t'
					}
				}
			}
		);

		const wsUaCreateName = `WsUa Facility ${tag}`;
		const wsUaCreateRes = await createFacility(
			whitespaceUaClient,
			{ name: wsUaCreateName },
			{ ipAddress: 'not-an-ip', userAgent: '\t\n\r\f\v' }
		);
		expect(wsUaCreateRes.error?.code).toBe('P0001');
		expect(wsUaCreateRes.error?.hint).toBe('audit_context');
		expect(mapFacilityRpcError(wsUaCreateRes.error!)).toMatchObject({
			status: 500,
			code: 'audit_context_unavailable'
		});
		expect((await dbAdmin.from('facilities').select('id').eq('name', wsUaCreateName)).data).toEqual(
			[]
		);

		const wsUaRenameRes = await renameFacility(
			whitespaceUaClient,
			{
				id: facilityId,
				expectedUpdatedAt: rowAfterRename.data!.updated_at,
				name: `WsUa Rename ${tag}`
			},
			{ ipAddress: null, userAgent: '\t\n\r\f\v' }
		);
		expect(wsUaRenameRes.error?.code).toBe('P0001');
		expect(wsUaRenameRes.error?.hint).toBe('audit_context');
		expect(mapFacilityRpcError(wsUaRenameRes.error!)).toMatchObject({
			status: 500,
			code: 'audit_context_unavailable'
		});
		expect(
			(await dbAdmin.from('facilities').select('name').eq('id', facilityId).single()).data!.name
		).toBe(renamedName);

		// Missing both IP and User-Agent (null params and empty headers) aborts mutation and rolls back writes
		const emptyContextClient = createClient<Database>(
			process.env.PUBLIC_SUPABASE_URL!,
			process.env.PUBLIC_SUPABASE_ANON_KEY!,
			{
				auth: { persistSession: false, autoRefreshToken: false },
				global: {
					headers: {
						Authorization: `Bearer ${accessToken}`,
						'x-forwarded-for': '',
						'user-agent': ''
					}
				}
			}
		);

		const noCtxName = `NoCtx Facility ${tag}`;
		const noCtxRes = await createFacility(
			emptyContextClient,
			{ name: noCtxName },
			{ ipAddress: null, userAgent: null }
		);
		expect(noCtxRes.error?.code).toBe('P0001');
		expect(noCtxRes.error?.hint).toBe('audit_context');
		expect(mapFacilityRpcError(noCtxRes.error!)).toMatchObject({
			status: 500,
			code: 'audit_context_unavailable'
		});
		const noCtxCheck = await dbAdmin.from('facilities').select('id').eq('name', noCtxName);
		expect(noCtxCheck.data).toEqual([]);

		// Valid IP with whitespace-only User-Agent succeeds and normalizes stored user_agent to null
		const ipOnlyWsUaName = `IpOnlyWsUa Facility ${tag}`;
		const ipOnlyWsUaRes = await createFacility(
			whitespaceUaClient,
			{ name: ipOnlyWsUaName },
			{ ipAddress: '203.0.113.55', userAgent: '\t\n\r\f\v' }
		);
		expect(ipOnlyWsUaRes.error).toBeNull();
		tracker.facilityIds.push(ipOnlyWsUaRes.data!);
		const ipOnlyAudit = await dbAdmin
			.from('audit_log')
			.select('ip_address, user_agent')
			.eq('resource_type', 'facility')
			.eq('resource_id', String(ipOnlyWsUaRes.data!))
			.eq('action', 'create')
			.single();
		expect(ipOnlyAudit.error).toBeNull();
		expect(ipOnlyAudit.data).toEqual({
			ip_address: '203.0.113.55',
			user_agent: null
		});

		// Audit write_event failure (22023) rolls back create_facility and rename_facility transactions
		const rollbackName = `Rollback Facility ${tag}`;
		const latestAuditBeforeRollback = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('resource_type', 'facility')
			.order('id', { ascending: false })
			.limit(1);
		const auditIdBeforeRollback = latestAuditBeforeRollback.data?.[0]?.id ?? 0;

		try {
			runTestDbSql(
				`UPDATE public.event_payload_schema
				 SET required_keys = ARRAY['forced_rollback_probe']::text[]
				 WHERE stream = 'audit' AND event_key IN ('create|facility', 'update|facility');`
			);

			const rbCreate = await createFacility(adminDb, { name: rollbackName }, AUDIT_CTX);
			expect(rbCreate.error).not.toBeNull();
			expect(rbCreate.error?.code).toBe('22023');
			expect(rbCreate.error?.hint).toBe('audit_write_failed');
			expect(mapFacilityRpcError(rbCreate.error!)).toMatchObject({
				status: 500,
				code: 'audit_write_failed'
			});

			const rbCreateCheck = await dbAdmin.from('facilities').select('id').eq('name', rollbackName);
			expect(rbCreateCheck.data).toEqual([]);

			const rbRename = await renameFacility(
				adminDb,
				{
					id: facilityId,
					expectedUpdatedAt: rowAfterRename.data!.updated_at,
					name: `Rollback Rename ${tag}`
				},
				AUDIT_CTX
			);
			expect(rbRename.error).not.toBeNull();
			expect(rbRename.error?.code).toBe('22023');
			expect(rbRename.error?.hint).toBe('audit_write_failed');
			expect(mapFacilityRpcError(rbRename.error!)).toMatchObject({
				status: 500,
				code: 'audit_write_failed'
			});

			const rbRenameCheck = await dbAdmin
				.from('facilities')
				.select('name, updated_at')
				.eq('id', facilityId)
				.single();
			expect(rbRenameCheck.data).toEqual({
				name: renamedName,
				updated_at: rowAfterRename.data!.updated_at
			});

			const rollbackAudits = await dbAdmin
				.from('audit_log')
				.select('id')
				.eq('resource_type', 'facility')
				.gt('id', auditIdBeforeRollback);
			expect(rollbackAudits.error).toBeNull();
			expect(rollbackAudits.data).toEqual([]);
		} finally {
			runTestDbSql(
				`UPDATE public.event_payload_schema
				 SET required_keys = ARRAY[]::text[]
				 WHERE stream = 'audit' AND event_key IN ('create|facility', 'update|facility');`
			);
		}
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('RLS and permissions allow coordinator dropdown reads, block non-managers, and honor break_glass.admin', async ({
	dbAdmin,
	page
}) => {
	const tracker = createTracker();
	const tag = randomUUID().slice(0, 8);

	try {
		const seededFac = await dbAdmin
			.from('facilities')
			.insert({ name: `Coord Visible ${tag}` })
			.select()
			.single();
		if (seededFac.error) throw seededFac.error;
		tracker.facilityIds.push(seededFac.data.id);

		// Coordinator: tracker read + authorization mutations, no admin.read or facility.manage
		const coordinator = await createUserWithPermissions(dbAdmin, tracker, [
			'authorization.read',
			'authorization.create',
			'authorization.update',
			'patient.read',
			'insurance.read'
		]);

		// Coordinator can read facilities for dropdowns via RLS select policy
		const coordList = await getFacilities(coordinator.client);
		expect(coordList.error).toBeNull();
		expect(coordList.data?.some((f) => f.id === seededFac.data.id)).toBe(true);

		// Coordinator cannot call create_facility or rename_facility RPCs
		const coordCreate = await createFacility(
			coordinator.client,
			{ name: `Coord Attempt ${tag}` },
			AUDIT_CTX
		);
		expect(coordCreate.error?.code).toBe('42501');

		const coordRename = await renameFacility(
			coordinator.client,
			{
				id: seededFac.data.id,
				expectedUpdatedAt: seededFac.data.updated_at,
				name: `Coord Rename ${tag}`
			},
			AUDIT_CTX
		);
		expect(coordRename.error?.code).toBe('42501');

		// Coordinator UI check: no Facilities link in Settings, 403 on /setting/admin/facilities
		await page.context().clearCookies();
		await page.goto('/signin');
		await page.locator('input[name="email"]').fill(coordinator.email);
		await page.locator('input[name="password"]').fill(coordinator.password);
		await page.getByRole('button', { name: /sign in/i }).click();
		await expect(page).toHaveURL(/\/record$/);

		await page.goto('/setting/manage/account');
		await expect(page.getByRole('link', { name: /Facilities/i })).toHaveCount(0);

		const coordPageRes = await page.request.get('/setting/admin/facilities', { maxRedirects: 0 });
		expect(coordPageRes.status()).toBe(403);

		// Break-glass user: break_glass.admin only
		const breakGlass = await createUserWithPermissions(dbAdmin, tracker, ['break_glass.admin']);

		const bgCreate = await createFacility(
			breakGlass.client,
			{ name: `BreakGlass Clinic ${tag}` },
			AUDIT_CTX
		);
		expect(bgCreate.error).toBeNull();
		tracker.facilityIds.push(bgCreate.data!);

		// Sign in as break-glass user and confirm UI access
		await page.context().clearCookies();
		await page.goto('/signin');
		await page.locator('input[name="email"]').fill(breakGlass.email);
		await page.locator('input[name="password"]').fill(breakGlass.password);
		await page.getByRole('button', { name: /sign in/i }).click();
		await expect(page).toHaveURL(/\/record$/);

		await page.goto('/setting/manage/account');
		await expect(page.getByRole('link', { name: /Facilities/i }).first()).toBeVisible();
		await page.goto('/setting/admin/facilities');
		await expect(page.getByRole('heading', { name: 'Facilities' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Add facility' })).toBeVisible();
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('admin manages facilities in UI with desktop/mobile nav, validation, duplicate, and stale conflict handling', async ({
	dbAdmin,
	page
}) => {
	const tracker = createTracker();
	const tag = randomUUID().slice(0, 8);
	const zetaName = `ZZ-Facility-${tag}`;
	const alphaName = `AA-Facility-${tag}`;
	const renamedAlpha = `AA-Renamed-${tag}`;

	try {
		await signIn(page, 'admin');

		// Desktop sidebar nav shows Facilities under Admin
		await page.setViewportSize({ width: 1280, height: 800 });
		await page.goto('/setting/manage/account');
		const desktopNavLink = page.locator('aside').getByRole('link', { name: /Facilities/i });
		await expect(desktopNavLink).toBeVisible();

		// Mobile nav pills also show Facilities
		await page.setViewportSize({ width: 375, height: 812 });
		const mobileNavLink = page.locator('.md\\:hidden').getByRole('link', { name: /Facilities/i });
		await expect(mobileNavLink).toBeVisible();

		// Capture admin identity, latest audit_log id, and exact facility count before visiting /setting/admin/facilities
		const adminDb = await userClient('admin');
		const adminUser = (await adminDb.auth.getUser()).data.user;
		expect(adminUser).not.toBeNull();

		const latestAuditBefore = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('action', 'view')
			.eq('resource_type', 'facility')
			.order('id', { ascending: false })
			.limit(1);
		expect(latestAuditBefore.error).toBeNull();
		const minAuditId = latestAuditBefore.data?.[0]?.id ?? 0;

		const facilityCountBefore = await dbAdmin
			.from('facilities')
			.select('id', { count: 'exact', head: true });
		expect(facilityCountBefore.error).toBeNull();
		const expectedResultCount = facilityCountBefore.count ?? 0;

		// Return to desktop and open Facilities
		await page.setViewportSize({ width: 1280, height: 800 });
		await desktopNavLink.click();
		await expect(page).toHaveURL(/\/setting\/admin\/facilities$/);
		await expect(page.getByRole('heading', { name: 'Facilities' })).toBeVisible();
		await expect(
			page.getByText(
				/Renaming a facility updates the displayed\s+facility name across all linked authorizations/i
			)
		).toBeVisible();

		// Confirm a fresh view|facility audit row was written for this admin page load with exact resultCount
		await expect
			.poll(async () => {
				const res = await dbAdmin
					.from('audit_log')
					.select('id, user_id, details')
					.gt('id', minAuditId)
					.eq('action', 'view')
					.eq('resource_type', 'facility')
					.eq('user_id', adminUser!.id)
					.order('id', { ascending: false });
				if (res.error) throw res.error;
				return (res.data ?? []).some(
					(row) =>
						(row.details as Record<string, unknown> | null)?.resultCount === expectedResultCount
				);
			})
			.toBe(true);

		// Add facility: blank name shows friendly error and preserves input
		await page.getByRole('button', { name: 'Add facility' }).click();
		const createInput = page.locator('#facility_name');
		await createInput.fill('   ');
		await page.getByRole('button', { name: 'Create facility' }).click();
		await expect(page.locator('#create-facility-error')).toContainText(
			/Facility name is required/i
		);
		await expect(createInput).toHaveValue('   ');

		// Add Zeta then Alpha with whitespace padding
		await createInput.fill(`  ${zetaName}  `);
		await page.getByRole('button', { name: 'Create facility' }).click();
		await expect(page.locator('tbody').getByText(zetaName, { exact: true })).toBeVisible();

		await page.getByRole('button', { name: 'Add facility' }).click();
		await page.locator('#facility_name').fill(`  ${alphaName}  `);
		await page.getByRole('button', { name: 'Create facility' }).click();
		await expect(page.locator('tbody').getByText(alphaName, { exact: true })).toBeVisible();

		// Track created facilities for cleanup
		const createdRows = await dbAdmin
			.from('facilities')
			.select('id, name')
			.in('name', [zetaName, alphaName]);
		for (const row of createdRows.data ?? []) {
			tracker.facilityIds.push(row.id);
		}
		const alphaRow = (createdRows.data ?? []).find((r) => r.name === alphaName)!;

		// Verify alphabetical order (AA before ZZ) and no Delete buttons
		const cellTexts = await page.locator('tbody tr td:first-child').allTextContents();
		expect(cellTexts.indexOf(alphaName)).toBeGreaterThanOrEqual(0);
		expect(cellTexts.indexOf(zetaName)).toBeGreaterThan(cellTexts.indexOf(alphaName));
		await expect(page.getByRole('button', { name: /delete/i })).toHaveCount(0);

		// Duplicate create preserves entered value and shows friendly conflict
		await page.getByRole('button', { name: 'Add facility' }).click();
		await page.locator('#facility_name').fill(alphaName.toLowerCase());
		await page.getByRole('button', { name: 'Create facility' }).click();
		await expect(page.locator('#create-facility-error')).toContainText(/already exists/i);
		await expect(page.locator('#facility_name')).toHaveValue(alphaName.toLowerCase());
		await page.getByRole('button', { name: 'Cancel' }).first().click();

		// Inline rename: open rename on alphaRow
		const alphaTr = page.locator('tbody tr', { hasText: alphaName });
		await alphaTr.getByRole('button', { name: 'Rename' }).click();
		const renameInput = page.locator('tbody input[name="name"]');
		await expect(renameInput).toHaveValue(alphaName);
		await expect(
			page.locator('tbody').getByText(/Renaming changes the displayed facility name/i)
		).toBeVisible();

		// Rename duplicate rejected, preserves entered value
		await renameInput.fill(zetaName.toLowerCase());
		await page.locator('tbody').getByRole('button', { name: 'Save' }).click();
		await expect(page.getByRole('alert')).toContainText(/already exists/i);
		await expect(renameInput).toHaveValue(zetaName.toLowerCase());

		// Simulate concurrent modification behind the scenes to test stale 409 conflict
		const concurrentName = `AA-Concurrent-${tag}`;
		const concurrentUpdate = await dbAdmin
			.from('facilities')
			.update({ name: concurrentName })
			.eq('id', alphaRow.id);
		expect(concurrentUpdate.error).toBeNull();

		await renameInput.fill(renamedAlpha);
		await page.locator('tbody').getByRole('button', { name: 'Save' }).click();
		await expect(page.getByRole('alert')).toContainText(/modified by another user/i);
		await expect(renameInput).toHaveValue(renamedAlpha);

		// Refresh list clears stale state and loads concurrentName
		await page.getByRole('button', { name: 'Refresh list' }).click();
		await expect(page.locator('tbody').getByText(concurrentName, { exact: true })).toBeVisible();

		// Now rename fresh row successfully
		const refreshedTr = page.locator('tbody tr', { hasText: concurrentName });
		await refreshedTr.getByRole('button', { name: 'Rename' }).click();
		await page.locator('tbody input[name="name"]').fill(renamedAlpha);
		await page.locator('tbody').getByRole('button', { name: 'Save' }).click();
		await expect(page.locator('tbody').getByText(renamedAlpha, { exact: true })).toBeVisible();
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});

test('deleting an insurance referenced by an authorization shows a readable 409 conflict and preserves state', async ({
	dbAdmin,
	page
}) => {
	const tracker = createTracker();
	const tag = randomUUID().slice(0, 8);

	try {
		const patientRes = await dbAdmin
			.from('patients')
			.insert({
				first_name: `InsFK-${tag}`,
				last_name: `Patient-${tag}`,
				date_of_birth: '1982-03-14',
				is_active: true
			})
			.select()
			.single();
		if (patientRes.error) throw patientRes.error;
		tracker.patientIds.push(patientRes.data.id);

		const facilityRes = await dbAdmin
			.from('facilities')
			.insert({ name: `InsFK Facility ${tag}` })
			.select()
			.single();
		if (facilityRes.error) throw facilityRes.error;
		tracker.facilityIds.push(facilityRes.data.id);

		const insuranceName = `Referenced Payer ${tag}`;
		const insuranceRes = await dbAdmin
			.from('insurances')
			.insert({ name: insuranceName, note: 'Linked to authorization' })
			.select()
			.single();
		if (insuranceRes.error) throw insuranceRes.error;
		tracker.insuranceIds.push(insuranceRes.data.id);

		const authRes = await dbAdmin
			.from('authorizations')
			.insert({
				patient_id: patientRes.data.id,
				facility_id: facilityRes.data.id,
				insurance_id: insuranceRes.data.id
			})
			.select()
			.single();
		if (authRes.error) throw authRes.error;
		tracker.authorizationIds.push(authRes.data.id);

		await signIn(page, 'admin');
		await page.goto('/setting/manage/insurances');

		const insRow = page.locator('tbody tr', { hasText: insuranceName });
		await expect(insRow).toBeVisible();
		await insRow.getByRole('button', { name: 'Delete' }).click();

		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Delete insurance' }).click();

		// Dialog closes, readable 409 conflict banner appears, and insurance remains in table
		await expect(dialog).toHaveCount(0);
		await expect(page.getByRole('alert')).toContainText(
			/cannot be deleted because it is referenced by existing records/i
		);
		await expect(page.getByRole('alert')).not.toContainText(/23503|fkey/i);
		await expect(insRow).toBeVisible();
	} finally {
		await cleanupTracker(dbAdmin, tracker);
	}
});
