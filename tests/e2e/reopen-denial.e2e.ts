import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/lib/supabase';
import { credentials, expect, signIn, test } from './fixtures';

const ORIGIN = 'http://127.0.0.1:4173';
const FORM_HEADERS = { Origin: ORIGIN, Accept: 'text/html' };

async function createTempRoleUser(
	dbAdmin: SupabaseClient<Database>,
	permissionKeys: string[]
): Promise<{
	userId: string;
	email: string;
	password: string;
	cleanup: () => Promise<void>;
}> {
	const suffix = randomUUID();
	const { data: role, error: roleError } = await dbAdmin
		.from('roles')
		.insert({ role_name: `temp-reopen-${suffix}` })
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

	const email = `temp-reopen-${suffix}@example.test`;
	const password = `Test!9-${randomUUID()}`;
	const { data: created, error: userError } = await dbAdmin.auth.admin.createUser({
		email,
		password,
		email_confirm: true,
		user_metadata: { username: `temp-reopen-${suffix.slice(0, 8)}` }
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

	return {
		userId: created.user.id,
		email,
		password,
		cleanup: async () => {
			await dbAdmin.auth.admin.deleteUser(created.user.id);
			await dbAdmin.from('roles').delete().eq('id', role.id);
		}
	};
}

test('reopens a closed paid denial from the menu and keeps the paid amount, label, and trimmed reason', async ({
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
			billed_amount: 250.5,
			paid_amount: 80.25,
			is_closed: true
		})
		.select('id')
		.single();
	expect(insertError).toBeNull();

	const { error: linkError } = await dbAdmin.from('denials_labels').insert({
		denial_id: denial!.id,
		label_id: paidLabel!.id
	});
	expect(linkError).toBeNull();

	const editor = credentials('editor');
	const trimmedReason = 'Reopened after appeal';

	await signIn(page, 'editor');
	await page.goto(`/record/${testPatient.id}`);
	await page.getByRole('button', { name: /Closed Claims/ }).click();

	const card = page.locator(`[data-denial-id="${denial!.id}"]`);
	await card.getByTitle('Actions', { exact: true }).click();
	await card.getByRole('menuitem', { name: 'Reopen', exact: true }).click();

	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	const reasonInput = dialog.getByLabel(/Reason/i);
	await expect(reasonInput).toBeFocused();
	await reasonInput.fill(`  ${trimmedReason}  `);
	await dialog.getByRole('button', { name: 'Reopen denial' }).click();

	await expect(dialog).not.toBeVisible();
	await expect(page.getByText('Denial reopened')).toBeVisible();
	await expect(card).toBeVisible();
	await expect(card).toBeFocused();
	await expect(card.getByText('Open', { exact: true })).toBeVisible();
	await expect(card.getByText('$80.25').first()).toBeVisible();

	const updated = await dbAdmin
		.from('denials')
		.select('is_closed, paid_amount')
		.eq('id', denial!.id)
		.single();
	expect(updated.error).toBeNull();
	expect(updated.data).toEqual({ is_closed: false, paid_amount: 80.25 });

	const labels = await dbAdmin
		.from('denials_labels')
		.select('label_id, labels(label_name)')
		.eq('denial_id', denial!.id);
	expect(labels.error).toBeNull();
	expect(labels.data?.some((row) => row.labels?.label_name.toLowerCase() === 'paid')).toBe(true);

	const notes = await dbAdmin.from('notes').select('note, created_by').eq('denial_id', denial!.id);
	expect(notes.error).toBeNull();
	expect(notes.data).toEqual([{ note: trimmedReason, created_by: editor.id }]);

	await expect
		.poll(async () => {
			const events = await dbAdmin
				.from('app_events')
				.select('event_name, permission_key, metadata')
				.eq('event_name', 'denial.reopened')
				.eq('subject_denial_id', denial!.id);
			if (events.error) throw events.error;
			return events.data;
		})
		.toEqual([
			{
				event_name: 'denial.reopened',
				permission_key: 'denial.reopen',
				metadata: { reason: trimmedReason }
			}
		]);

	const audits = await dbAdmin
		.from('audit_log')
		.select('action, resource_type, details')
		.eq('resource_type', 'denial')
		.eq('resource_id', String(denial!.id))
		.eq('action', 'reopen');
	expect(audits.error).toBeNull();
	expect(audits.data).toHaveLength(1);
	expect(audits.data?.[0].action).toBe('reopen');
	expect(audits.data?.[0].resource_type).toBe('denial');
	expect(JSON.stringify(audits.data?.[0])).not.toContain(trimmedReason);
});

test('disables submit for an empty reason and rejects a blank reopen post', async ({
	page,
	testPatient,
	dbAdmin
}) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-03-02',
			billed_amount: 100,
			is_closed: true
		})
		.select('id')
		.single();
	expect(insertError).toBeNull();

	await signIn(page, 'editor');
	await page.goto(`/record/${testPatient.id}`);
	await page.getByRole('button', { name: /Closed Claims/ }).click();

	const card = page.locator(`[data-denial-id="${denial!.id}"]`);
	await card.getByTitle('Actions', { exact: true }).click();
	await card.getByRole('menuitem', { name: 'Reopen', exact: true }).click();

	const dialog = page.getByRole('dialog');
	const submit = dialog.getByRole('button', { name: 'Reopen denial' });
	await expect(submit).toBeDisabled();
	await dialog.getByLabel(/Reason/i).fill('   ');
	await expect(submit).toBeDisabled();

	const response = await page.request.post(`/record/${testPatient.id}?/reopenDenial`, {
		form: { id: String(denial!.id), reason: '' },
		headers: FORM_HEADERS
	});
	expect(response.status()).toBe(400);

	const updated = await dbAdmin.from('denials').select('is_closed').eq('id', denial!.id).single();
	expect(updated.data?.is_closed).toBe(true);
	const events = await dbAdmin
		.from('app_events')
		.select('id')
		.eq('event_name', 'denial.reopened')
		.eq('subject_denial_id', denial!.id);
	expect(events.data).toEqual([]);
});

test('open denial menu has no Reopen item', async ({ page, testPatient, dbAdmin }) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-03-03',
			billed_amount: 40,
			is_closed: false
		})
		.select('id')
		.single();
	expect(insertError).toBeNull();

	await signIn(page, 'editor');
	await page.goto(`/record/${testPatient.id}`);
	const card = page.locator(`[data-denial-id="${denial!.id}"]`);
	await card.getByTitle('Actions', { exact: true }).click();
	await expect(card.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
	await expect(card.getByRole('menuitem', { name: 'Reopen', exact: true })).toHaveCount(0);
});

test('a user without denial.reopen cannot reopen from the menu or a direct post', async ({
	page,
	testPatient,
	dbAdmin
}) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-03-04',
			billed_amount: 60,
			paid_amount: 60,
			is_closed: true
		})
		.select('id')
		.single();
	expect(insertError).toBeNull();

	const updater = await createTempRoleUser(dbAdmin, [
		'patient.read',
		'denial.read',
		'denial.update'
	]);
	try {
		await page.goto('/signin');
		await page.locator('input[name="email"]').fill(updater.email);
		await page.locator('input[name="password"]').fill(updater.password);
		await page.getByRole('button', { name: /sign in/i }).click();
		await expect(page).toHaveURL(/\/record$/);
		await page.goto(`/record/${testPatient.id}`);
		await page.getByRole('button', { name: /Closed Claims/ }).click();

		const card = page.locator(`[data-denial-id="${denial!.id}"]`);
		await card.getByTitle('Actions', { exact: true }).click();
		await expect(card.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
		await expect(card.getByRole('menuitem', { name: 'Reopen', exact: true })).toHaveCount(0);

		const response = await page.request.post(`/record/${testPatient.id}?/reopenDenial`, {
			form: { id: String(denial!.id), reason: 'Should be forbidden' },
			headers: FORM_HEADERS
		});
		expect(response.status()).toBe(403);

		const updated = await dbAdmin.from('denials').select('is_closed').eq('id', denial!.id).single();
		expect(updated.data?.is_closed).toBe(true);
		const events = await dbAdmin
			.from('app_events')
			.select('id')
			.eq('event_name', 'denial.reopened')
			.eq('subject_denial_id', denial!.id);
		expect(events.data).toEqual([]);
	} finally {
		await updater.cleanup();
	}
});

test('a second reopen returns already_open and does not add another note or event', async ({
	page,
	testPatient,
	dbAdmin
}) => {
	const { data: denial, error: insertError } = await dbAdmin
		.from('denials')
		.insert({
			patient_id: testPatient.id,
			service_start_date: '2026-03-05',
			billed_amount: 70,
			paid_amount: 70,
			is_closed: true
		})
		.select('id')
		.single();
	expect(insertError).toBeNull();

	await signIn(page, 'editor');
	const actionUrl = `/record/${testPatient.id}?/reopenDenial`;
	const first = await page.request.post(actionUrl, {
		form: { id: String(denial!.id), reason: 'First reason' },
		headers: FORM_HEADERS
	});
	expect(first.status()).toBe(200);

	await expect
		.poll(async () => {
			const events = await dbAdmin
				.from('app_events')
				.select('id')
				.eq('event_name', 'denial.reopened')
				.eq('subject_denial_id', denial!.id);
			if (events.error) throw events.error;
			return events.data?.length ?? 0;
		})
		.toBe(1);

	const second = await page.request.post(actionUrl, {
		form: { id: String(denial!.id), reason: 'Second reason' },
		headers: FORM_HEADERS
	});
	expect(second.status()).toBe(409);
	expect(await second.text()).toContain('already_open');

	const notes = await dbAdmin.from('notes').select('note').eq('denial_id', denial!.id);
	expect(notes.data).toEqual([{ note: 'First reason' }]);
	const events = await dbAdmin
		.from('app_events')
		.select('id')
		.eq('event_name', 'denial.reopened')
		.eq('subject_denial_id', denial!.id);
	expect(events.data).toHaveLength(1);
});

test('edit cannot change is_closed, and a direct update post leaves the stored flag alone', async ({
	page,
	testPatient,
	dbAdmin
}) => {
	const { data: denials, error: insertError } = await dbAdmin
		.from('denials')
		.insert([
			{
				patient_id: testPatient.id,
				service_start_date: '2026-03-06',
				billed_amount: 90,
				is_closed: false
			},
			{
				patient_id: testPatient.id,
				service_start_date: '2026-03-07',
				billed_amount: 110,
				is_closed: true
			}
		])
		.select('id, is_closed, service_start_date');
	expect(insertError).toBeNull();
	const openDenial = denials!.find((row) => !row.is_closed)!;
	const closedDenial = denials!.find((row) => row.is_closed)!;

	await signIn(page, 'editor');
	await page.goto(`/record/${testPatient.id}`);
	const openCard = page.locator(`[data-denial-id="${openDenial.id}"]`);
	await openCard.getByTitle('Actions', { exact: true }).click();
	await openCard.getByRole('menuitem', { name: 'Edit', exact: true }).click();
	await expect(openCard.locator('input[name="is_closed"]')).toHaveCount(0);

	const closeAttempt = await page.request.post(`/record/${testPatient.id}?/updateDenial`, {
		form: {
			id: String(openDenial.id),
			service_start_date: openDenial.service_start_date,
			is_closed: 'true'
		},
		headers: FORM_HEADERS
	});
	expect(closeAttempt.status()).toBe(200);

	const opened = await dbAdmin.from('denials').select('is_closed').eq('id', openDenial.id).single();
	expect(opened.data?.is_closed).toBe(false);
	await expect
		.poll(async () => {
			const result = await dbAdmin
				.from('app_events')
				.select('event_name, metadata')
				.eq('event_name', 'denial.updated')
				.eq('resource_id', String(openDenial.id));
			if (result.error) throw result.error;
			return result.data;
		})
		.toEqual([{ event_name: 'denial.updated', metadata: { is_closed: false } }]);
	const closedEvents = await dbAdmin
		.from('app_events')
		.select('id')
		.eq('event_name', 'denial.closed')
		.eq('resource_id', String(openDenial.id));
	expect(closedEvents.data).toEqual([]);

	const reopenAttempt = await page.request.post(`/record/${testPatient.id}?/updateDenial`, {
		form: {
			id: String(closedDenial.id),
			service_start_date: closedDenial.service_start_date,
			is_closed: 'false'
		},
		headers: FORM_HEADERS
	});
	expect(reopenAttempt.status()).toBe(200);
	const stillClosed = await dbAdmin
		.from('denials')
		.select('is_closed')
		.eq('id', closedDenial.id)
		.single();
	expect(stillClosed.data?.is_closed).toBe(true);
	await expect
		.poll(async () => {
			const result = await dbAdmin
				.from('app_events')
				.select('event_name, metadata')
				.eq('event_name', 'denial.updated')
				.eq('resource_id', String(closedDenial.id));
			if (result.error) throw result.error;
			return result.data;
		})
		.toEqual([{ event_name: 'denial.updated', metadata: { is_closed: true } }]);
});
