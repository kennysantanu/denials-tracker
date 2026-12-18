#!/usr/bin/env node
/**
 * Verification scaffolding for Denials Tracker.
 * Disposable test backend + preview only. Never points at staging/production.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';
import { loadTestEnv } from '../../../../scripts/test-backend.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(__dirname, '..');
const repoRoot = resolve(skillRoot, '../../..');
const runDir = resolve(skillRoot, '.run');
const artifactsRoot = resolve(skillRoot, 'artifacts');
const pidPath = resolve(runDir, 'preview.pid');
const metaPath = resolve(runDir, 'meta.json');
const fixturesPath = resolve(repoRoot, '.test-data/fixtures.json');
const APP_URL = 'http://127.0.0.1:4173';
const SUPABASE_API = 'http://127.0.0.1:58000';

const PERSONA_PERMISSIONS = {
	admin: null, // filled from catalog at seed time
	editor: [
		'dashboard.read',
		'patient.read',
		'patient.create',
		'patient.update',
		'denial.read',
		'denial.create',
		'denial.update',
		'denial.close',
		'denial.reopen',
		'denial.delete',
		'note.create',
		'note.update',
		'file.read',
		'file.upload',
		'report.read',
		'ai.chat'
	],
	reader: ['dashboard.read', 'patient.read', 'denial.read', 'file.read', 'report.read'],
	denied: []
};

function usage(exit = 1) {
	console.error(`Usage: verify-dt <launch|doctor|seed|drive|cleanup> [feature-id]

Features for drive:
  sign-in-sign-out
  create-patient
  create-update-denial
  close-denial-as-paid
  denied-access`);
	process.exit(exit);
}

function ensureDirs() {
	mkdirSync(runDir, { recursive: true, mode: 0o700 });
	mkdirSync(artifactsRoot, { recursive: true, mode: 0o700 });
	mkdirSync(resolve(repoRoot, '.test-data'), { recursive: true, mode: 0o700 });
}

function runNpm(args, opts = {}) {
	const result = spawnSync('npm', args, {
		cwd: repoRoot,
		env: process.env,
		stdio: opts.capture ? 'pipe' : 'inherit',
		encoding: 'utf8'
	});
	if (result.status !== 0) {
		throw new Error(`npm ${args.join(' ')} failed${opts.capture ? `: ${result.stderr}` : ''}`);
	}
	return result.stdout;
}

async function assertPortFree(port) {
	await new Promise((done, reject) => {
		const server = createServer();
		server.once('error', () =>
			reject(
				new Error(
					`Port ${port} is busy. Stop the other process (or run verify-dt cleanup) before launching.`
				)
			)
		);
		server.listen(port, '127.0.0.1', () => server.close(done));
	});
}

async function waitForHealth(timeoutMs = 120_000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		try {
			const res = await fetch(`${APP_URL}/api/health`);
			if (res.ok) {
				const body = await res.json();
				if (body?.status === 'ok') return;
			}
		} catch {
			/* retry */
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	throw new Error('Timed out waiting for /api/health');
}

function readMeta() {
	if (!existsSync(metaPath)) return null;
	return JSON.parse(readFileSync(metaPath, 'utf8'));
}

function isPidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function loadFixtures() {
	if (!existsSync(fixturesPath)) {
		throw new Error('Missing .test-data/fixtures.json. Run: .cursor/skills/verify-denials-tracker/bin/verify-dt seed');
	}
	return JSON.parse(readFileSync(fixturesPath, 'utf8'));
}

async function cmdLaunch() {
	ensureDirs();
	const existing = readMeta();
	if (existing?.previewPid && isPidAlive(existing.previewPid)) {
		throw new Error(
			`Verification preview already running (pid ${existing.previewPid}). Refuse to double-drive. Run cleanup first.`
		);
	}
	await assertPortFree(4173);

	console.log('Starting disposable test backend…');
	runNpm(['run', 'test:backend:up']);
	const env = loadTestEnv();
	Object.assign(process.env, env);

	console.log('Building app with test env…');
	runNpm(['run', 'build']);

	console.log('Starting preview on 127.0.0.1:4173…');
	const child = spawn(
		'npm',
		['run', 'preview', '--', '--host', '127.0.0.1', '--port', '4173', '--strictPort'],
		{
			cwd: repoRoot,
			env: process.env,
			stdio: 'ignore',
			detached: true
		}
	);
	writeFileSync(pidPath, String(child.pid), { mode: 0o600 });
	writeFileSync(
		metaPath,
		JSON.stringify(
			{
				previewPid: child.pid,
				startedAt: new Date().toISOString(),
				appUrl: APP_URL,
				supabaseUrl: SUPABASE_API,
				repoRoot
			},
			null,
			2
		),
		{ mode: 0o600 }
	);
	child.unref();

	try {
		await waitForHealth();
	} catch (error) {
		try {
			process.kill(-child.pid, 'SIGTERM');
		} catch {
			/* ignore */
		}
		throw error;
	}
	console.log(`Launch ready: ${APP_URL} (preview pid ${child.pid})`);
}

async function cmdDoctor() {
	const problems = [];
	const notes = [];

	try {
		loadTestEnv();
		notes.push('Test env (.env.test.local) loaded and pass fail-closed checks.');
	} catch (error) {
		problems.push(`Test env: ${error.message}`);
	}

	const status = spawnSync('npm', ['run', 'test:backend:status'], {
		cwd: repoRoot,
		encoding: 'utf8',
		env: process.env
	});
	if (status.status !== 0) problems.push('test:backend:status failed.');
	else if (!/kong|db|auth|rest/i.test(status.stdout + status.stderr)) {
		notes.push('Compose status ran; inspect output if doctor still fails.');
	}

	try {
		const res = await fetch(`${APP_URL}/api/health`);
		const body = await res.json();
		if (!res.ok || body?.status !== 'ok') problems.push(`/api/health unexpected: ${res.status}`);
		else notes.push(`App health ok at ${APP_URL}/api/health`);
	} catch {
		problems.push(`App not reachable at ${APP_URL}/api/health (run launch).`);
	}

	const meta = readMeta();
	if (!meta?.previewPid || !isPidAlive(meta.previewPid)) {
		problems.push('No live verify-dt preview pid. Drive only instances started by launch.');
	} else {
		notes.push(`Owned preview pid ${meta.previewPid}`);
	}

	if (existsSync(fixturesPath)) {
		const fixtures = JSON.parse(readFileSync(fixturesPath, 'utf8'));
		notes.push(`Seed personas: ${Object.keys(fixtures.users || {}).join(', ')}`);
	} else {
		notes.push('Fixtures not seeded yet (run seed before drive).');
	}

	for (const note of notes) console.log(`OK  ${note}`);
	if (problems.length) {
		for (const problem of problems) console.error(`FAIL ${problem}`);
		process.exitCode = 1;
		return;
	}
	console.log('Doctor: instance is worth driving.');
}

async function seedPersonas() {
	ensureDirs();
	loadTestEnv();
	if (existsSync(fixturesPath)) await teardownPersonas();

	const db = serviceClient();
	const reset = await db.from('audit_log').delete().eq('action', 'login_failed');
	if (reset.error) throw reset.error;

	const { data: catalog, error: catalogError } = await db
		.from('permission_catalog')
		.select('key')
		.eq('is_active', true);
	if (catalogError) throw catalogError;
	if (!catalog?.length) throw new Error('Test database is not migrated: permission catalog is empty.');

	const bucket = await db.storage.getBucket('files');
	if (bucket.error) throw new Error(`Migrated files bucket missing: ${bucket.error.message}`);
	if (bucket.data.public) throw new Error('Test files bucket must be private.');

	const permissions = {
		...PERSONA_PERMISSIONS,
		admin: catalog.map(({ key }) => key)
	};
	const run = randomUUID();
	const seed = { users: {}, roleIds: [] };
	const save = () =>
		writeFileSync(fixturesPath, JSON.stringify(seed), { mode: 0o600 });
	save();

	try {
		for (const persona of Object.keys(permissions)) {
			const { data: role, error: roleError } = await db
				.from('roles')
				.insert({ role_name: `verify-${run}-${persona}` })
				.select('id')
				.single();
			if (roleError) throw roleError;
			seed.roleIds.push(role.id);
			save();
			if (permissions[persona].length) {
				const { error } = await db.from('role_permissions').insert(
					permissions[persona].map((permission_key) => ({ role_id: role.id, permission_key }))
				);
				if (error) throw error;
			}
			const email = `${persona}-${run}@example.test`;
			const password = `Test!9-${randomUUID()}`;
			const { data, error } = await db.auth.admin.createUser({
				email,
				password,
				email_confirm: true,
				user_metadata: { username: `verify-${persona}` }
			});
			if (error) throw error;
			seed.users[persona] = { email, password, id: data.user.id };
			save();
			const { error: assignmentError } = await db.from('user_role_assignments').insert({
				user_id: data.user.id,
				role_id: role.id,
				reason: 'Verification skill fixture'
			});
			if (assignmentError) throw assignmentError;
		}
		const { error } = await db.from('preferences').upsert(
			[
				{ name: 'ai_enabled', data_type: 'boolean', value: 'false' },
				{ name: 'ai_base_url', data_type: 'string', value: '' },
				{ name: 'ai_model_name', data_type: 'string', value: '' },
				{ name: 'wiki_enabled', data_type: 'boolean', value: 'false' }
			],
			{ onConflict: 'name' }
		);
		if (error) throw error;
	} catch (error) {
		await teardownPersonas();
		throw error;
	}

	console.log(`Seeded personas: ${Object.keys(seed.users).join(', ')}`);
}

async function teardownPersonas() {
	if (!existsSync(fixturesPath)) return;
	loadTestEnv();
	const seed = JSON.parse(readFileSync(fixturesPath, 'utf8'));
	const db = serviceClient();
	for (const { id } of Object.values(seed.users || {})) {
		const { error } = await db.auth.admin.deleteUser(id);
		if (error && error.status !== 404) throw error;
	}
	if (seed.roleIds?.length) {
		const { error } = await db.from('roles').delete().in('id', seed.roleIds);
		if (error) throw error;
	}
	unlinkSync(fixturesPath);
}

async function withBrowser(featureId, fn) {
	ensureDirs();
	const outDir = resolve(artifactsRoot, featureId);
	mkdirSync(outDir, { recursive: true, mode: 0o700 });
	const browser = await chromium.launch({ headless: true });
	const page = await browser.newPage();
	try {
		await fn(page, outDir);
	} finally {
		await browser.close();
	}
}

async function signIn(page, persona = 'editor') {
	const fixtures = loadFixtures();
	const { email, password } = fixtures.users[persona];
	await page.goto(`${APP_URL}/signin`);
	await page.getByRole('textbox', { name: 'Email' }).fill(email);
	await page.locator('input[name="password"]').fill(password);
	await page.getByRole('button', { name: /sign in/i }).click();
	await page.waitForURL(/\/record$/);
}

async function captureProof(page, outDir, stem) {
	const aria = await page.locator('body').ariaSnapshot();
	writeFileSync(resolve(outDir, `${stem}.aria.yml`), aria, { mode: 0o600 });
	await page.screenshot({ path: resolve(outDir, `${stem}.png`), fullPage: true });
}

function serviceClient() {
	return createClient(process.env.PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
		auth: { persistSession: false, autoRefreshToken: false }
	});
}

async function deleteSyntheticPatient(db, patientId) {
	const { data: authRows, error: fetchError } = await db
		.from('authorizations')
		.select('id, renewed_from_id')
		.eq('patient_id', patientId);
	if (fetchError) throw fetchError;

	const remaining = new Map((authRows ?? []).map((row) => [row.id, row.renewed_from_id]));
	while (remaining.size > 0) {
		const referencedPredecessors = new Set();
		for (const predId of remaining.values()) {
			if (predId !== null && remaining.has(predId)) {
				referencedPredecessors.add(predId);
			}
		}

		const leafIds = [];
		for (const id of remaining.keys()) {
			if (!referencedPredecessors.has(id)) {
				leafIds.push(id);
			}
		}

		if (leafIds.length === 0) {
			throw new Error(
				`Cannot resolve authorization deletion order for synthetic patient ${patientId}`
			);
		}

		const { error: deleteAuthError } = await db.from('authorizations').delete().in('id', leafIds);
		if (deleteAuthError) throw deleteAuthError;

		for (const id of leafIds) {
			remaining.delete(id);
		}
	}

	const { error: deletePatientError } = await db.from('patients').delete().eq('id', patientId);
	if (deletePatientError) throw deletePatientError;
}

async function driveSignInSignOut(page, outDir) {
	await page.goto(`${APP_URL}/signin`);
	await captureProof(page, outDir, '01-signin');
	await signIn(page, 'editor');
	await page.getByRole('heading', { name: 'Patient Records' }).waitFor();
	await captureProof(page, outDir, '02-records');
	await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
	await page.waitForURL(/\/signin$/);
	await captureProof(page, outDir, '03-signed-out');
	const protectedRes = await page.request.get(`${APP_URL}/dashboard`, { maxRedirects: 0 });
	if (protectedRes.status() !== 303) {
		throw new Error(`Expected 303 to signin after sign-out, got ${protectedRes.status()}`);
	}
	writeFileSync(
		resolve(outDir, 'result.json'),
		JSON.stringify(
			{
				feature: 'sign-in-sign-out',
				ok: true,
				postSignOutLocation: protectedRes.headers()['location']
			},
			null,
			2
		),
		{ mode: 0o600 }
	);
}

async function driveCreatePatient(page, outDir) {
	const marker = `Verify-${Date.now()}`;
	await signIn(page, 'editor');
	await page.getByRole('button', { name: 'Add patient' }).click();
	await page.locator('input[name="date_of_birth"]').fill('1991-04-15');
	await page.locator('input[name="last_name"]').fill(marker);
	await page.locator('input[name="first_name"]').fill('Synthetic');
	await page.getByRole('button', { name: 'Create patient' }).click();
	await page.getByText(marker).first().waitFor();
	await captureProof(page, outDir, '01-patient-list');
	const db = serviceClient();
	const { data, error } = await db
		.from('patients')
		.select('id, first_name, last_name')
		.eq('last_name', marker)
		.maybeSingle();
	if (error) throw error;
	if (!data) throw new Error('Patient row missing after create');
	await deleteSyntheticPatient(db, data.id);
	writeFileSync(
		resolve(outDir, 'result.json'),
		JSON.stringify({ feature: 'create-patient', ok: true, patient: data }, null, 2),
		{ mode: 0o600 }
	);
}

async function driveCreateUpdateDenial(page, outDir) {
	const db = serviceClient();
	const { data: patient, error: patientError } = await db
		.from('patients')
		.insert({
			first_name: 'Synthetic',
			last_name: `DenialVerify-${Date.now()}`,
			date_of_birth: '1990-01-01'
		})
		.select()
		.single();
	if (patientError) throw patientError;

	try {
		await signIn(page, 'editor');
		await page.goto(`${APP_URL}/record/${patient.id}`);
		await page.getByRole('heading', { name: /^Open Claims/ }).waitFor();
		await page.getByRole('button', { name: 'New Denial' }).click();
		await page.locator('input[name="service_start_date"]').fill('2026-01-10');
		await page.locator('input[name="billed_amount"]').fill('250.50');
		await page
			.locator('textarea[name="initial_note"]')
			.fill('Verification denial note');
		await page.getByRole('button', { name: 'Create Denial', exact: true }).click();
		await page.getByRole('button', { name: 'Create Denial', exact: true }).waitFor({
			state: 'hidden'
		});
		await captureProof(page, outDir, '01-created');

		await page.getByTitle('Actions', { exact: true }).click();
		await page.getByRole('button', { name: 'Edit', exact: true }).click();
		await page.locator('input[name="paid_amount"]').fill('100');
		await page.locator('input[name="is_closed"]').check();
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await page.getByRole('button', { name: /Closed Claims/ }).click();
		await captureProof(page, outDir, '02-closed');

		const { data: denials } = await db.from('denials').select('*').eq('patient_id', patient.id);
		if (!denials?.length || !denials[0].is_closed) {
			throw new Error('Denial was not closed after save');
		}
		writeFileSync(
			resolve(outDir, 'result.json'),
			JSON.stringify(
				{
					feature: 'create-update-denial',
					ok: true,
					denialId: denials[0].id,
					paid_amount: denials[0].paid_amount
				},
				null,
				2
			),
			{ mode: 0o600 }
		);
	} finally {
		await deleteSyntheticPatient(db, patient.id);
	}
}

async function driveCloseDenialAsPaid(page, outDir) {
	const db = serviceClient();
	const { data: patient, error: patientError } = await db
		.from('patients')
		.insert({
			first_name: 'Synthetic',
			last_name: `ClosePaid-${Date.now()}`,
			date_of_birth: '1992-02-02'
		})
		.select()
		.single();
	if (patientError) throw patientError;

	const { data: denial, error: denialError } = await db
		.from('denials')
		.insert({
			patient_id: patient.id,
			service_start_date: '2026-02-10',
			service_end_date: '2026-02-12',
			billed_amount: 250.5,
			follow_up_date: '2026-06-15',
			is_closed: false
		})
		.select()
		.single();
	if (denialError) throw denialError;

	try {
		await signIn(page, 'admin');
		await page.goto(`${APP_URL}/record/${patient.id}`);
		await page.getByRole('button', { name: 'Close as paid' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.waitFor();
		await dialog.getByLabel('Note').fill('VERIFY-CLOSE-PAID');
		await dialog.getByRole('button', { name: 'Close denial' }).click();
		await page.getByText('Denial closed as paid').waitFor();
		await captureProof(page, outDir, '01-closed-as-paid');

		const updated = await db.from('denials').select('*').eq('id', denial.id).single();
		if (!updated.data?.is_closed || updated.data.paid_amount !== 250.5) {
			throw new Error('Denial not closed as paid in database');
		}
		writeFileSync(
			resolve(outDir, 'result.json'),
			JSON.stringify(
				{
					feature: 'close-denial-as-paid',
					ok: true,
					denialId: denial.id,
					paid_amount: updated.data.paid_amount
				},
				null,
				2
			),
			{ mode: 0o600 }
		);
	} finally {
		await deleteSyntheticPatient(db, patient.id);
	}
}

async function driveDeniedAccess(page, outDir) {
	await signIn(page, 'denied');
	const response = await page.goto(`${APP_URL}/record`);
	if (response?.status() !== 403) {
		throw new Error(`Expected 403 for denied persona, got ${response?.status()}`);
	}
	await page.getByRole('heading', { name: '403', exact: true }).waitFor();
	await page.getByText("You don't have permission to access this page.", { exact: true }).waitFor();
	await captureProof(page, outDir, '01-denied');
	writeFileSync(
		resolve(outDir, 'result.json'),
		JSON.stringify({ feature: 'denied-access', ok: true, status: 403 }, null, 2),
		{ mode: 0o600 }
	);
}

async function cmdDrive(featureId) {
	loadTestEnv();
	const meta = readMeta();
	if (!meta?.previewPid || !isPidAlive(meta.previewPid)) {
		throw new Error('No owned preview. Run launch + doctor first.');
	}
	if (!existsSync(fixturesPath)) {
		throw new Error('Fixtures missing. Run seed first.');
	}

	const drivers = {
		'sign-in-sign-out': driveSignInSignOut,
		'create-patient': driveCreatePatient,
		'create-update-denial': driveCreateUpdateDenial,
		'close-denial-as-paid': driveCloseDenialAsPaid,
		'denied-access': driveDeniedAccess
	};
	const driver = drivers[featureId];
	if (!driver) usage(1);

	await withBrowser(featureId, driver);
	console.log(`Drive ok: ${featureId}`);
	console.log(`Evidence: ${resolve(artifactsRoot, featureId)}`);
}

async function cmdCleanup() {
	const meta = readMeta();
	if (meta?.previewPid && isPidAlive(meta.previewPid)) {
		try {
			process.kill(-meta.previewPid, 'SIGTERM');
		} catch {
			try {
				process.kill(meta.previewPid, 'SIGTERM');
			} catch {
				/* ignore */
			}
		}
		console.log(`Stopped preview pid ${meta.previewPid}`);
	}
	for (const path of [pidPath, metaPath]) {
		if (existsSync(path)) unlinkSync(path);
	}

	try {
		await teardownPersonas();
		console.log('Removed seeded personas.');
	} catch (error) {
		console.warn(`Persona teardown skipped: ${error.message}`);
	}

	// Keep Docker volumes for faster next launch; stop containers only.
	const down = spawnSync('npm', ['run', 'test:backend:down'], {
		cwd: repoRoot,
		encoding: 'utf8',
		env: process.env,
		stdio: 'inherit'
	});
	if (down.status !== 0) {
		console.warn('test:backend:down reported a failure; inspect docker compose.');
	}

	console.log(`Cleanup done. Evidence retained under ${artifactsRoot}`);
}

const [command, featureId] = process.argv.slice(2);
if (!command) usage(1);

try {
	if (command === 'launch') await cmdLaunch();
	else if (command === 'doctor') await cmdDoctor();
	else if (command === 'seed') await seedPersonas();
	else if (command === 'drive') {
		if (!featureId) usage(1);
		await cmdDrive(featureId);
	} else if (command === 'cleanup') await cmdCleanup();
	else usage(1);
} catch (error) {
	console.error(error.message || error);
	process.exitCode = 1;
}
