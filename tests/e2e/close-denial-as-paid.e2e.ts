import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import type { Locator } from '@playwright/test';
import { credentials, expect, signIn, test } from './fixtures';

async function expectNoVisibleFocusRing(card: Locator) {
	const paint = await card.evaluate((el) => {
		const style = getComputedStyle(el);
		return {
			focusVisible: el.matches(':focus-visible'),
			outlineStyle: style.outlineStyle,
			boxShadow: style.boxShadow
		};
	});
	expect(paint.focusVisible).toBe(false);
	expect(paint.outlineStyle).toBe('none');
	expect(paint.boxShadow).toBe('none');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function createTempRoleUser(
	dbAdmin: SupabaseClient<Database>,
	permissionKeys: string[]
): Promise<{
	userId: string;
	email: string;
	password: string;
	client: SupabaseClient<Database>;
	cleanup: () => Promise<void>;
}> {
	const suffix = randomUUID();
	const { data: role, error: roleError } = await dbAdmin
		.from('roles')
		.insert({ role_name: `temp-close-${suffix}` })
		.select('id')
		.single();
	if (roleError) throw roleError;

	if (permissionKeys.length > 0) {
		const { error: permError } = await dbAdmin
			.from('role_permissions')
			.insert(permissionKeys.map((permission_key) => ({ role_id: role.id, permission_key })));
		if (permError) {
			await dbAdmin.from('roles').delete().eq('id', role.id);
			throw permError;
		}
	}

	const email = `temp-close-${suffix}@example.test`;
	const password = `Test!9-${randomUUID()}`;
	const { data: created, error: userError } = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true,
		user_metadata: { username: `temp-close-${suffix.slice(0, 8)}` }
	});
	if (userError) {
		await dbAdmin.from('roles').delete().eq('id', role.id);
		throw userError;
	}

	const { error: assignError } = await dbAdmin.from('user_role_assignments').insert({
		user_id: created.user.id,
		role_id: role.id,
		reason: 'Temporary test user'
	});
	if (assignError) {
		await dbAdmin.auth.admin.deleteUser(created.user.id);
		await dbAdmin.from('roles').delete().eq('id', role.id);
		throw assignError;
	}

	const client = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{ auth: { persistSession: false, autoRefreshToken: false } }
	);
	const { error: signInError } = await client.auth.signInWithPassword({ email, password });
	if (signInError) {
		await dbAdmin.auth.admin.deleteUser(created.user.id);
		await dbAdmin.from('roles').delete().eq('id', role.id);
		throw signInError;
	}

	return {
		userId: created.user.id,
		email,
		password,
		client,
		cleanup: async () => {
			await dbAdmin.auth.admin.deleteUser(created.user.id);
			await dbAdmin.from('roles').delete().eq('id', role.id);
		}
	};
}

test('closes an open denial as paid, expands and focuses Closed Claims, and writes one note and one minimized audit row', async ({
	page,
	testPatient,
	dbAdmin
}) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-02-10',
			service_end_date: '2026-02-12',
			billed_amount: 250.5,
			paid_amount: null,
			follow_up_date: '2026-06-15',
			is_closed: false
		})
		.select()
		.single();
	expect(insertError).toBeNull();

	const admin = credentials('admin');
	const noteMarker = `EOB-REF-${randomUUID().slice(0, 8)}`;

	await signIn(page, 'admin');
	await page.goto(`/record/${testPatient.id}`);
	const openCard = page.locator(`[data-denial-id="${denial!.id}"]`);
	await openCard.getByText('Service date', { exact: true }).click();
	await expect(openCard).toBeFocused();
	await expectNoVisibleFocusRing(openCard);

	const browserUserAgent = await page.evaluate(() => navigator.userAgent);
	expect(browserUserAgent.length).toBeGreaterThan(0);
	expect(browserUserAgent).not.toMatch(/^node\b/i);

	const quickButton = page.getByRole('button', { name: 'Close as paid' });
	await expect(quickButton).toBeVisible();
	await quickButton.click();

	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	const amountInput = dialog.getByLabel(/Amount paid/i);
	await expect(amountInput).toBeFocused();
	await expect(amountInput).toHaveValue('250.50');
	await expect(dialog.getByText(/clears the follow-up date of 06\/15\/2026/)).toBeVisible();

	await dialog.getByLabel('Note').fill(noteMarker);
	await dialog.getByRole('button', { name: 'Close denial' }).click();

	await expect(dialog).not.toBeVisible();
	await expect(page.getByText('Denial closed as paid')).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/record/${testPatient.id}$`));

	const closedDenial = page.locator(`[data-denial-id="${denial!.id}"]`);
	await expect(closedDenial).toBeVisible();
	await expect(closedDenial).toBeFocused();
	await expectNoVisibleFocusRing(closedDenial);
	await expect(closedDenial.getByText('Closed', { exact: true })).toBeVisible();
	await expect(closedDenial.getByText('$250.50').first()).toBeVisible();
	await expect(closedDenial.locator('span.rounded-full', { hasText: /^Paid$/i })).toBeVisible();
	await expect(closedDenial.getByText(/Follow-up:/)).not.toBeVisible();

	const updated = await dbAdmin.from('denials').select('*').eq('id', denial!.id).single();
	expect(updated.error).toBeNull();
	expect(updated.data?.is_closed).toBe(true);
	expect(updated.data?.paid_amount).toBe(250.5);
	expect(updated.data?.follow_up_date).toBeNull();

	const notes = await dbAdmin.from('notes').select('note, created_by').eq('denial_id', denial!.id);
	expect(notes.error).toBeNull();
	expect(notes.data).toEqual([{ note: `${noteMarker}\nPaid: $250.50`, created_by: admin.id }]);

	const labels = await dbAdmin
		.from('denials_labels')
		.select('label_id, labels(label_name)')
		.eq('denial_id', denial!.id);
	expect(labels.error).toBeNull();
	expect(labels.data?.some((row) => row.labels?.label_name.toLowerCase() === 'paid')).toBe(true);

	const audits = await dbAdmin
		.from('audit_log')
		.select('user_id, action, resource_type, resource_id, ip_address, user_agent, details')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(denial!.id))
		.eq('action', 'close_as_paid');
	expect(audits.error).toBeNull();
	expect(audits.data).toHaveLength(1);

	const [auditRow] = audits.data!;
	expect(auditRow.user_id).toBe(admin.id);
	expect(auditRow.ip_address).toMatch(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/);
	expect(auditRow.user_agent).toBe(browserUserAgent);
	expect(Object.keys((auditRow.details ?? {}) as Record<string, unknown>).sort()).toEqual([
		'endpoint',
		'requestId'
	]);
	const details = auditRow.details as Record<string, unknown>;
	expect(details.endpoint).toBe('/record/[patientId]?/closeDenialAsPaid');
	expect(details.requestId).toEqual(expect.stringMatching(UUID_RE));

	const serializedAudit = JSON.stringify(auditRow);
	for (const forbidden of [
		testPatient.last_name,
		testPatient.date_of_birth,
		noteMarker,
		'250.50',
		'2026-06-15'
	]) {
		expect(serializedAudit).not.toContain(forbidden);
	}

	await expect
		.poll(async () => {
			const events = await dbAdmin
				.from('app_events')
				.select('event_name, permission_key, subject_denial_id, request_id, metadata')
				.eq('event_name', 'denial.closed')
				.eq('subject_denial_id', denial!.id);
			if (events.error) throw events.error;
			return events.data;
		})
		.toEqual([
			{
				event_name: 'denial.closed',
				permission_key: 'denial.close',
				subject_denial_id: denial!.id,
				request_id: details.requestId,
				metadata: {
					is_closed: true,
					via: 'close_as_paid',
					request_id: details.requestId,
					page_request_id: expect.stringMatching(UUID_RE)
				}
			}
		]);
});

test('enforces positive amount for stored zero, uses default note when blank, and tolerates pre-attached Paid label', async ({
	page,
	testPatient,
	dbAdmin
}) => {
	const { data: paidLabel, error: labelError } = await dbAdmin
		.from('labels')
		.select('id')
		.ilike('label_name', 'paid')
		.single();
	expect(labelError).toBeNull();

	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-03-01',
			billed_amount: 300,
			paid_amount: 0,
			is_closed: false
		})
		.select()
		.single();
	expect(insertError).toBeNull();

	const { error: linkError } = await dbAdmin
		.from('denials_labels')
		.insert({ denial_id: denial!.id, label_id: paidLabel!.id });
	expect(linkError).toBeNull();

	await signIn(page, 'editor');
	await page.goto(`/record/${testPatient.id}`);

	await page.getByTitle('Actions', { exact: true }).click();
	await page.locator('div.absolute').getByRole('button', { name: 'Close as paid' }).click();

	const dialog = page.getByRole('dialog');
	const amountInput = dialog.getByLabel(/Amount paid/i);
	await expect(amountInput).toHaveValue('');

	await amountInput.fill('0');
	await dialog.getByRole('button', { name: 'Close denial' }).click();
	await expect(dialog.getByRole('alert')).toHaveText('Enter a paid amount greater than zero.');

	await amountInput.fill('175.25');
	await dialog.getByRole('button', { name: 'Close denial' }).click();
	await expect(dialog).not.toBeVisible();

	const notes = await dbAdmin.from('notes').select('note').eq('denial_id', denial!.id);
	expect(notes.error).toBeNull();
	expect(notes.data).toEqual([{ note: 'Denial closed as paid.' }]);

	const links = await dbAdmin
		.from('denials_labels')
		.select('label_id')
		.eq('denial_id', denial!.id)
		.eq('label_id', paidLabel!.id);
	expect(links.error).toBeNull();
	expect(links.data).toHaveLength(1);
});

test('allows a role with denial.close and without note.create or denial.update to close and write the closure note', async ({
	page,
	testPatient,
	dbAdmin
}) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-03-05',
			billed_amount: 120,
			is_closed: false
		})
		.select()
		.single();
	expect(insertError).toBeNull();

	const closer = await createTempRoleUser(dbAdmin, ['patient.read', 'denial.read', 'denial.close']);
	try {
		await page.goto('/signin');
		await page.locator('input[name="email"]').fill(closer.email);
		await page.locator('input[name="password"]').fill(closer.password);
		await page.getByRole('button', { name: /sign in/i }).click();
		await expect(page).toHaveURL(/\/record$/);

		await page.goto(`/record/${testPatient.id}`);
		await expect(page.getByRole('button', { name: 'Close as paid' })).toBeVisible();
		await page.getByRole('button', { name: 'Close as paid' }).click();

		const dialog = page.getByRole('dialog');
		await dialog.getByLabel(/Amount paid/i).fill('88.50');
		await dialog.getByRole('button', { name: 'Close denial' }).click();
		await expect(dialog).not.toBeVisible();

		const notes = await dbAdmin
			.from('notes')
			.select('note, created_by')
			.eq('denial_id', denial!.id);
		expect(notes.error).toBeNull();
		expect(notes.data).toEqual([{ note: 'Denial closed as paid.', created_by: closer.userId }]);

		const audits = await dbAdmin
			.from('audit_log')
			.select('user_id, action')
			.eq('resource_type', 'denial')
			.eq('resource_id', String(denial!.id))
			.eq('action', 'close_as_paid');
		expect(audits.error).toBeNull();
		expect(audits.data).toEqual([{ user_id: closer.userId, action: 'close_as_paid' }]);
	} finally {
		await closer.cleanup();
	}
});

test('blocks users without denial.close across UI, page action, and direct RPC', async ({
	page,
	testPatient,
	dbAdmin,
	readerDb
}) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-03-10',
			billed_amount: 400,
			is_closed: false
		})
		.select()
		.single();
	expect(insertError).toBeNull();

	await signIn(page, 'reader');
	await page.goto(`/record/${testPatient.id}`);
	await expect(page.getByRole('button', { name: 'Close as paid' })).not.toBeVisible();

	const response = await page.request.post(`/record/${testPatient.id}?/closeDenialAsPaid`, {
		form: { id: String(denial!.id), paid_amount: '400.00' },
		headers: { Origin: 'http://127.0.0.1:4173' }
	});
	expect(response.status()).toBe(403);

	const readerRpc = await readerDb.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: denial!.id,
		p_paid_amount: 400
	});
	expect(readerRpc.error?.code).toBe('42501');

	const updaterOnly = await createTempRoleUser(dbAdmin, [
		'patient.read',
		'denial.read',
		'denial.update'
	]);
	try {
		const updaterRpc = await updaterOnly.client.rpc('close_denial_as_paid', {
			p_patient_id: testPatient.id,
			p_denial_id: denial!.id,
			p_paid_amount: 400
		});
		expect(updaterRpc.error?.code).toBe('42501');
	} finally {
		await updaterOnly.cleanup();
	}

	const untouched = await dbAdmin
		.from('denials')
		.select('is_closed, paid_amount')
		.eq('id', denial!.id)
		.single();
	expect(untouched.data).toEqual({ is_closed: false, paid_amount: null });
	const notes = await dbAdmin.from('notes').select('id').eq('denial_id', denial!.id);
	expect(notes.data).toEqual([]);
	const audits = await dbAdmin
		.from('audit_log')
		.select('id')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(denial!.id))
		.eq('action', 'close_as_paid');
	expect(audits.data).toEqual([]);
});

test('handles stale UI close and concurrent RPC close idempotently with zero duplicate writes', async ({
	page,
	testPatient,
	dbAdmin,
	editorDb
}) => {
	const { data: denials, error: insertError } = await dbAdmin
		.from('denials')
		.insert([
			{
				patient_id: testPatient.id,
				service_start_date: '2026-04-01',
				billed_amount: 200,
				is_closed: false
			},
			{
				patient_id: testPatient.id,
				service_start_date: '2026-04-02',
				billed_amount: 310,
				is_closed: false
			}
		])
		.select();
	expect(insertError).toBeNull();
	const [staleDenial, raceDenial] = denials!;

	await signIn(page, 'editor');
	await page.goto(`/record/${testPatient.id}`);

	await page
		.locator(`[data-denial-id="${staleDenial.id}"]`)
		.getByRole('button', { name: 'Close as paid' })
		.click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();

	const firstClose = await editorDb.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: staleDenial.id,
		p_paid_amount: 200
	});
	expect(firstClose.error).toBeNull();
	expect(firstClose.data).toMatchObject({ ok: true });

	await dialog.getByRole('button', { name: 'Close denial' }).click();
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('alert')).toHaveText('This denial is already closed');

	const staleNotes = await dbAdmin.from('notes').select('id').eq('denial_id', staleDenial.id);
	expect(staleNotes.data).toHaveLength(1);
	const staleAudits = await dbAdmin
		.from('audit_log')
		.select('id')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(staleDenial.id))
		.eq('action', 'close_as_paid');
	expect(staleAudits.data).toHaveLength(1);

	const [r1, r2] = await Promise.all([
		editorDb.rpc('close_denial_as_paid', {
			p_patient_id: testPatient.id,
			p_denial_id: raceDenial.id,
			p_paid_amount: 310
		}),
		editorDb.rpc('close_denial_as_paid', {
			p_patient_id: testPatient.id,
			p_denial_id: raceDenial.id,
			p_paid_amount: 310
		})
	]);
	expect(r1.error).toBeNull();
	expect(r2.error).toBeNull();
	const outcomes = [r1.data, r2.data] as Array<{ ok: boolean; code?: string }>;
	expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
	expect(outcomes.filter((o) => !o.ok && o.code === 'already_closed')).toHaveLength(1);

	const raceNotes = await dbAdmin.from('notes').select('id').eq('denial_id', raceDenial.id);
	expect(raceNotes.data).toHaveLength(1);
	const raceAudits = await dbAdmin
		.from('audit_log')
		.select('id')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(raceDenial.id))
		.eq('action', 'close_as_paid');
	expect(raceAudits.data).toHaveLength(1);
});

test('rejects wrong patient pairing and ambiguous Paid labels without modifying the denial', async ({
	testPatient,
	dbAdmin,
	editorDb
}) => {
	const { data: otherPatient, error: patientError } = await dbAdmin
		.from('patients')
		.insert({
			first_name: 'Other',
			last_name: `Synthetic-${randomUUID()}`,
			date_of_birth: '1988-05-05'
		})
		.select('id')
		.single();
	expect(patientError).toBeNull();

	const { data: denial, error: denialError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-04-10',
			billed_amount: 150,
			is_closed: false
		})
		.select('id')
		.single();
	expect(denialError).toBeNull();

	let duplicateLabelId: number | null = null;
	try {
		const mismatch = await editorDb.rpc('close_denial_as_paid', {
			p_patient_id: otherPatient!.id,
			p_denial_id: denial!.id,
			p_paid_amount: 150
		});
		expect(mismatch.error).toBeNull();
		expect(mismatch.data).toEqual({ ok: false, code: 'denial_not_found' });

		const { data: dupLabel, error: dupError } = await dbAdmin
			.from('labels')
			.insert({ label_name: 'PAID', bg_color: '#dcfce7', txt_color: '#166534' })
			.select('id')
			.single();
		expect(dupError).toBeNull();
		duplicateLabelId = dupLabel!.id;

		const ambiguous = await editorDb.rpc('close_denial_as_paid', {
			p_patient_id: testPatient.id,
			p_denial_id: denial!.id,
			p_paid_amount: 150
		});
		expect(ambiguous.error).toBeNull();
		expect(ambiguous.data).toEqual({ ok: false, code: 'paid_label_ambiguous' });

		const stillOpen = await dbAdmin
			.from('denials')
			.select('is_closed')
			.eq('id', denial!.id)
			.single();
		expect(stillOpen.data?.is_closed).toBe(false);
		const notes = await dbAdmin.from('notes').select('id').eq('denial_id', denial!.id);
		expect(notes.data).toEqual([]);
		const audits = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('resource_type', 'denial')
			.eq('resource_id', String(denial!.id))
			.eq('action', 'close_as_paid');
		expect(audits.data).toEqual([]);
	} finally {
		if (duplicateLabelId !== null) {
			await dbAdmin.from('labels').delete().eq('id', duplicateLabelId);
		}
		await dbAdmin.from('patients').delete().eq('id', otherPatient!.id);
	}
});

test('blocks a role with denial.close without denial.read across page action and direct RPC without leaking denial state', async ({
	page,
	testPatient,
	dbAdmin
}) => {
	const { data: denials, error: insertError } = await dbAdmin
		.from('denials')
		.insert([
			{
				patient_id: testPatient.id,
				service_start_date: '2026-05-01',
				billed_amount: 180,
				is_closed: false
			},
			{
				patient_id: testPatient.id,
				service_start_date: '2026-05-02',
				billed_amount: 220,
				paid_amount: 220,
				is_closed: true
			}
		])
		.select('id, is_closed');
	expect(insertError).toBeNull();
	const openDenial = denials!.find((d) => !d.is_closed)!;
	const closedDenial = denials!.find((d) => d.is_closed)!;

	const closeOnly = await createTempRoleUser(dbAdmin, ['patient.read', 'denial.close']);
	try {
		await page.goto('/signin');
		await page.locator('input[name="email"]').fill(closeOnly.email);
		await page.locator('input[name="password"]').fill(closeOnly.password);
		await page.getByRole('button', { name: /sign in/i }).click();
		await expect(page).toHaveURL(/\/record$/);

		const actionResponse = await page.request.post(`/record/${testPatient.id}?/closeDenialAsPaid`, {
			form: { id: String(openDenial.id), paid_amount: '180.00' },
			headers: { Origin: 'http://127.0.0.1:4173' }
		});
		expect(actionResponse.status()).toBe(403);

		for (const targetDenialId of [openDenial.id, closedDenial.id, 999_999_999]) {
			const rpc = await closeOnly.client.rpc('close_denial_as_paid', {
				p_patient_id: testPatient.id,
				p_denial_id: targetDenialId,
				p_paid_amount: 180
			});
			expect(rpc.data).toBeNull();
			expect(rpc.error?.code).toBe('42501');
			expect(rpc.error?.message).toContain('denial.read');
		}

		const stillOpen = await dbAdmin
			.from('denials')
			.select('is_closed, paid_amount')
			.eq('id', openDenial.id)
			.single();
		expect(stillOpen.data).toEqual({ is_closed: false, paid_amount: null });
		const notes = await dbAdmin.from('notes').select('id').eq('denial_id', openDenial.id);
		expect(notes.data).toEqual([]);
		const audits = await dbAdmin
			.from('audit_log')
			.select('id')
			.eq('resource_type', 'denial')
			.eq('resource_id', String(openDenial.id))
			.eq('action', 'close_as_paid');
		expect(audits.data).toEqual([]);
	} finally {
		await closeOnly.cleanup();
	}
});

test('generates request_id inside the function, rejects caller-supplied p_request_id, resolves audit ip_address/user_agent from params or headers, rejects CIDR networks, and caps user_agent length', async ({
	testPatient,
	dbAdmin,
	editorDb
}) => {
	const { data: denials, error: insertError } = await dbAdmin
		.from('denials')
		.insert([
			{
				patient_id: testPatient.id,
				service_start_date: '2026-05-10',
				billed_amount: 140,
				is_closed: false
			},
			{
				patient_id: testPatient.id,
				service_start_date: '2026-05-11',
				billed_amount: 160,
				is_closed: false
			},
			{
				patient_id: testPatient.id,
				service_start_date: '2026-05-12',
				billed_amount: 180,
				is_closed: false
			},
			{
				patient_id: testPatient.id,
				service_start_date: '2026-05-13',
				billed_amount: 190,
				is_closed: false
			},
			{
				patient_id: testPatient.id,
				service_start_date: '2026-05-14',
				billed_amount: 210,
				is_closed: false
			},
			{
				patient_id: testPatient.id,
				service_start_date: '2026-05-15',
				billed_amount: 220,
				is_closed: false
			}
		])
		.select('id');
	expect(insertError).toBeNull();
	const [
		validHeaderDenial,
		malformedIpDenial,
		cidrAndLongAgentDenial,
		explicitParamDenial,
		ipOnlyDenial,
		emptyAgentDenial
	] = denials!;

	const forgedRequestId = randomUUID();
	const forgedRpc = await (
		editorDb as unknown as {
			rpc: (
				fn: string,
				args: Record<string, unknown>
			) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
		}
	).rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: validHeaderDenial.id,
		p_paid_amount: 140,
		p_request_id: forgedRequestId
	});
	expect(forgedRpc.error).not.toBeNull();
	expect(forgedRpc.error?.code).toBe('PGRST202');

	const customAgent = `CloseAsPaidTestAgent/${randomUUID().slice(0, 8)}`;
	const clientWithHeaders = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false },
			global: {
				headers: {
					'x-forwarded-for': '203.0.113.42, 198.51.100.7',
					'user-agent': customAgent
				}
			}
		}
	);
	const signInValid = await clientWithHeaders.auth.signInWithPassword(credentials('editor'));
	expect(signInValid.error).toBeNull();

	const validRpc = await clientWithHeaders.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: validHeaderDenial.id,
		p_paid_amount: 140
	});
	expect(validRpc.error).toBeNull();
	const validResult = validRpc.data as { ok: boolean; request_id?: string };
	expect(validResult.ok).toBe(true);
	expect(validResult.request_id).toEqual(expect.stringMatching(UUID_RE));

	const validAudit = await dbAdmin
		.from('audit_log')
		.select('ip_address, user_agent, details')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(validHeaderDenial.id))
		.eq('action', 'close_as_paid')
		.single();
	expect(validAudit.error).toBeNull();
	expect(validAudit.data?.ip_address).toBe('203.0.113.42');
	expect(validAudit.data?.user_agent).toBe(customAgent);
	const validDetails = (validAudit.data?.details ?? {}) as Record<string, unknown>;
	expect(Object.keys(validDetails).sort()).toEqual(['endpoint', 'requestId']);
	expect(validDetails.requestId).toBe(validResult.request_id);

	const malformedAgent = `MalformedIpAgent/${randomUUID().slice(0, 8)}`;
	const clientWithMalformedIp = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false },
			global: {
				headers: {
					'x-forwarded-for': 'not-an-ip-address',
					'user-agent': malformedAgent
				}
			}
		}
	);
	const signInMalformed = await clientWithMalformedIp.auth.signInWithPassword(
		credentials('editor')
	);
	expect(signInMalformed.error).toBeNull();

	const malformedRpc = await clientWithMalformedIp.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: malformedIpDenial.id,
		p_paid_amount: 160
	});
	expect(malformedRpc.error).toBeNull();
	expect(malformedRpc.data).toMatchObject({ ok: true });

	const malformedAudit = await dbAdmin
		.from('audit_log')
		.select('ip_address, user_agent')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(malformedIpDenial.id))
		.eq('action', 'close_as_paid')
		.single();
	expect(malformedAudit.error).toBeNull();
	expect(malformedAudit.data?.ip_address).toBeNull();
	expect(malformedAudit.data?.user_agent).toBe(malformedAgent);

	const longAgent = `LongAgent/${'x'.repeat(700)}`;
	const clientWithCidrAndLongAgent = createClient<Database>(
		process.env.PUBLIC_SUPABASE_URL!,
		process.env.PUBLIC_SUPABASE_ANON_KEY!,
		{
			auth: { persistSession: false, autoRefreshToken: false },
			global: {
				headers: {
					'x-forwarded-for': '10.0.0.0/8, 198.51.100.7',
					'user-agent': longAgent
				}
			}
		}
	);
	const signInCidr = await clientWithCidrAndLongAgent.auth.signInWithPassword(
		credentials('editor')
	);
	expect(signInCidr.error).toBeNull();

	const cidrRpc = await clientWithCidrAndLongAgent.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: cidrAndLongAgentDenial.id,
		p_paid_amount: 180
	});
	expect(cidrRpc.error).toBeNull();
	expect(cidrRpc.data).toMatchObject({ ok: true });

	const cidrAudit = await dbAdmin
		.from('audit_log')
		.select('ip_address, user_agent')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(cidrAndLongAgentDenial.id))
		.eq('action', 'close_as_paid')
		.single();
	expect(cidrAudit.error).toBeNull();
	expect(cidrAudit.data?.ip_address).toBeNull();
	expect(cidrAudit.data?.user_agent).toBe(longAgent.slice(0, 512));

	const explicitAgent = `ExplicitParamAgent/${randomUUID().slice(0, 8)}`;
	const explicitRpc = await clientWithHeaders.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: explicitParamDenial.id,
		p_paid_amount: 190,
		p_ip_address: '198.51.100.77',
		p_user_agent: explicitAgent
	});
	expect(explicitRpc.error).toBeNull();
	expect(explicitRpc.data).toMatchObject({ ok: true });

	const explicitAudit = await dbAdmin
		.from('audit_log')
		.select('ip_address, user_agent')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(explicitParamDenial.id))
		.eq('action', 'close_as_paid')
		.single();
	expect(explicitAudit.error).toBeNull();
	expect(explicitAudit.data?.ip_address).toBe('198.51.100.77');
	expect(explicitAudit.data?.user_agent).toBe(explicitAgent);

	// Providing p_ip_address without p_user_agent must not fall back to request headers.
	const ipOnlyRpc = await clientWithHeaders.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: ipOnlyDenial.id,
		p_paid_amount: 210,
		p_ip_address: '198.51.100.88'
	});
	expect(ipOnlyRpc.error).toBeNull();
	expect(ipOnlyRpc.data).toMatchObject({ ok: true });

	const ipOnlyAudit = await dbAdmin
		.from('audit_log')
		.select('ip_address, user_agent')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(ipOnlyDenial.id))
		.eq('action', 'close_as_paid')
		.single();
	expect(ipOnlyAudit.error).toBeNull();
	expect(ipOnlyAudit.data?.ip_address).toBe('198.51.100.88');
	expect(ipOnlyAudit.data?.user_agent).toBeNull();

	// Passing an explicit empty p_user_agent disables header fallback and stores NULL.
	const emptyAgentRpc = await clientWithHeaders.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: emptyAgentDenial.id,
		p_paid_amount: 220,
		p_user_agent: ''
	});
	expect(emptyAgentRpc.error).toBeNull();
	expect(emptyAgentRpc.data).toMatchObject({ ok: true });

	const emptyAgentAudit = await dbAdmin
		.from('audit_log')
		.select('ip_address, user_agent')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(emptyAgentDenial.id))
		.eq('action', 'close_as_paid')
		.single();
	expect(emptyAgentAudit.error).toBeNull();
	expect(emptyAgentAudit.data?.ip_address).toBeNull();
	expect(emptyAgentAudit.data?.user_agent).toBeNull();
});

test('stores NULL user_agent (not the server Node agent) when the browser request omits User-Agent', async ({
	page,
	baseURL,
	testPatient,
	dbAdmin
}) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-05-18',
			billed_amount: 175,
			is_closed: false
		})
		.select('id')
		.single();
	expect(insertError).toBeNull();

	await signIn(page, 'admin');
	const origin = baseURL ?? 'http://127.0.0.1:4173';
	const cookies = await page.context().cookies(origin);
	const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
	expect(cookieHeader.length).toBeGreaterThan(0);

	const body = new URLSearchParams({
		id: String(denial!.id),
		paid_amount: '175.00'
	}).toString();

	const target = new URL(`/record/${testPatient.id}?/closeDenialAsPaid`, origin);
	const statusCode = await new Promise<number>((resolve, reject) => {
		const req = httpRequest(
			{
				protocol: target.protocol,
				hostname: target.hostname,
				port: target.port,
				path: `${target.pathname}${target.search}`,
				method: 'POST',
				headers: {
					Origin: origin,
					Accept: 'application/json',
					'Content-Type': 'application/x-www-form-urlencoded',
					'Content-Length': Buffer.byteLength(body),
					Cookie: cookieHeader
				}
			},
			(res) => {
				res.resume();
				res.on('end', () => resolve(res.statusCode ?? 0));
			}
		);
		req.on('error', reject);
		req.write(body);
		req.end();
	});

	expect(statusCode).toBe(200);

	const updated = await dbAdmin
		.from('denials')
		.select('is_closed, paid_amount')
		.eq('id', denial!.id)
		.single();
	expect(updated.error).toBeNull();
	expect(updated.data).toEqual({ is_closed: true, paid_amount: 175 });

	const audits = await dbAdmin
		.from('audit_log')
		.select('ip_address, user_agent')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(denial!.id))
		.eq('action', 'close_as_paid');
	expect(audits.error).toBeNull();
	expect(audits.data).toHaveLength(1);
	expect(audits.data![0].ip_address).toMatch(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/);
	expect(audits.data![0].user_agent).toBeNull();
	expect(audits.data![0].user_agent ?? '').not.toMatch(/node/i);
});

test('close_denial_as_paid RPC rejects blank, non-numeric, negative, zero, and sub-cent amounts and accepts a valid amount', async ({
	testPatient,
	dbAdmin,
	editorDb
}) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-05-20',
			billed_amount: 200,
			is_closed: false
		})
		.select('id')
		.single();
	expect(insertError).toBeNull();

	const rawRpc = editorDb as unknown as {
		rpc: (
			fn: string,
			args: Record<string, unknown>
		) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
	};

	const invalidCases: Array<{ label: string; amount: unknown; expectedCode: string }> = [
		{ label: 'blank string', amount: '', expectedCode: '22P02' },
		{ label: 'null (blank)', amount: null, expectedCode: '22023' },
		{ label: 'non-numeric text', amount: 'abc', expectedCode: '22P02' },
		{ label: 'NaN', amount: 'NaN', expectedCode: '22023' },
		{ label: 'Infinity', amount: 'Infinity', expectedCode: '22023' },
		{ label: '-Infinity', amount: '-Infinity', expectedCode: '22023' },
		{ label: 'negative integer', amount: -1, expectedCode: '22023' },
		{ label: 'negative cents', amount: -0.01, expectedCode: '22023' },
		{ label: 'zero', amount: 0, expectedCode: '22023' },
		{ label: 'more than two decimals (1.005)', amount: 1.005, expectedCode: '22023' },
		{ label: 'more than two decimals (12.345)', amount: 12.345, expectedCode: '22023' }
	];

	for (const { label, amount, expectedCode } of invalidCases) {
		const result = await rawRpc.rpc('close_denial_as_paid', {
			p_patient_id: testPatient.id,
			p_denial_id: denial!.id,
			p_paid_amount: amount
		});
		expect(result.data, `expected null data for ${label}`).toBeNull();
		expect(result.error, `expected error for ${label}`).not.toBeNull();
		expect(result.error?.code, `unexpected error code for ${label}`).toBe(expectedCode);
	}

	const stillOpen = await dbAdmin
		.from('denials')
		.select('is_closed, paid_amount')
		.eq('id', denial!.id)
		.single();
	expect(stillOpen.data).toEqual({ is_closed: false, paid_amount: null });
	const noNotes = await dbAdmin.from('notes').select('id').eq('denial_id', denial!.id);
	expect(noNotes.data).toEqual([]);
	const noLabels = await dbAdmin
		.from('denials_labels')
		.select('label_id')
		.eq('denial_id', denial!.id);
	expect(noLabels.data).toEqual([]);
	const noAudits = await dbAdmin
		.from('audit_log')
		.select('id')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(denial!.id))
		.eq('action', 'close_as_paid');
	expect(noAudits.data).toEqual([]);

	const validResult = await editorDb.rpc('close_denial_as_paid', {
		p_patient_id: testPatient.id,
		p_denial_id: denial!.id,
		p_paid_amount: 123.45
	});
	expect(validResult.error).toBeNull();
	const payload = validResult.data as {
		ok: boolean;
		denial_id: number;
		paid_amount: number;
		request_id: string;
	};
	expect(payload).toMatchObject({
		ok: true,
		denial_id: denial!.id,
		paid_amount: 123.45
	});
	expect(payload.request_id).toEqual(expect.stringMatching(UUID_RE));

	const closed = await dbAdmin
		.from('denials')
		.select('is_closed, paid_amount')
		.eq('id', denial!.id)
		.single();
	expect(closed.data).toEqual({ is_closed: true, paid_amount: 123.45 });
	const notesAfter = await dbAdmin.from('notes').select('note').eq('denial_id', denial!.id);
	expect(notesAfter.data).toEqual([{ note: 'Denial closed as paid.' }]);
	const labelsAfter = await dbAdmin
		.from('denials_labels')
		.select('label_id, labels(label_name)')
		.eq('denial_id', denial!.id);
	expect(labelsAfter.data?.some((row) => row.labels?.label_name.toLowerCase() === 'paid')).toBe(
		true
	);
	const auditsAfter = await dbAdmin
		.from('audit_log')
		.select('details')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(denial!.id))
		.eq('action', 'close_as_paid');
	expect(auditsAfter.data).toHaveLength(1);
	expect((auditsAfter.data![0].details as Record<string, unknown>).requestId).toBe(
		payload.request_id
	);
});

test('replace_denial_labels keeps Paid after close-as-paid when the edit omits it', async ({
	testPatient,
	dbAdmin,
	editorDb
}) => {
	const { data: otherLabel, error: otherLabelError } = await dbAdmin
		.from('labels')
		.insert({
			label_name: `Other-${randomUUID().slice(0, 8)}`,
			bg_color: '#e2e8f0',
			txt_color: '#1e293b'
		})
		.select('id')
		.single();
	expect(otherLabelError).toBeNull();

	const { data: denial, error: denialError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-05-01',
			billed_amount: 400,
			is_closed: false
		})
		.select('id')
		.single();
	expect(denialError).toBeNull();

	try {
		const { error: seedLabelError } = await dbAdmin.from('denials_labels').insert({
			denial_id: denial!.id,
			label_id: otherLabel!.id
		});
		expect(seedLabelError).toBeNull();

		// Composition counterexample path: edit starts, close-as-paid wins the
		// row, then label replace runs without Paid in the caller set.
		const { error: rowUpdateError } = await editorDb
			.from('denials')
			.update({
				service_start_date: '2026-05-01',
				billed_amount: 400,
				paid_amount: null,
				is_closed: false
			})
			.eq('id', denial!.id);
		expect(rowUpdateError).toBeNull();

		const closed = await editorDb.rpc('close_denial_as_paid', {
			p_patient_id: testPatient.id,
			p_denial_id: denial!.id,
			p_paid_amount: 400
		});
		expect(closed.error).toBeNull();
		expect(closed.data).toMatchObject({ ok: true });

		const replaced = await editorDb.rpc('replace_denial_labels', {
			p_denial_id: denial!.id,
			p_label_ids: [otherLabel!.id]
		});
		expect(replaced.error).toBeNull();

		const denialAfter = await dbAdmin
			.from('denials')
			.select('is_closed, paid_amount')
			.eq('id', denial!.id)
			.single();
		expect(denialAfter.data).toEqual({ is_closed: true, paid_amount: 400 });

		const labelsAfter = await dbAdmin
			.from('denials_labels')
			.select('label_id, labels(label_name)')
			.eq('denial_id', denial!.id);
		const names = (labelsAfter.data ?? []).map((row) =>
			(row.labels?.label_name ?? '').toLowerCase()
		);
		expect(names.some((name) => name === 'paid')).toBe(true);
		expect(names.some((name) => name.startsWith('other-'))).toBe(true);
		expect(names).toHaveLength(2);
	} finally {
		await dbAdmin.from('denials_labels').delete().eq('denial_id', denial!.id);
		await dbAdmin.from('notes').delete().eq('denial_id', denial!.id);
		await dbAdmin.from('denials').delete().eq('id', denial!.id);
		await dbAdmin.from('labels').delete().eq('id', otherLabel!.id);
	}
});
