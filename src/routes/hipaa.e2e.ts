import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../lib/supabase';
import { credentials, expect, test, signIn } from '../../tests/e2e/fixtures';

const SYNTHETIC_PHI_AGENT = 'Synthetic PHI agent Jane Doe DOB 1990-01-01';
const AUDIT_SETTLE_MS = 350;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function latestAuditId(dbAdmin: SupabaseClient<Database>): Promise<number> {
	const result = await dbAdmin
		.from('audit_log')
		.select('id')
		.order('id', { ascending: false })
		.limit(1);
	if (result.error) throw result.error;
	return result.data[0]?.id ?? 0;
}

async function auditRowsSince(
	dbAdmin: SupabaseClient<Database>,
	boundary: number,
	userId: string,
	endpoint: string
) {
	const result = await dbAdmin
		.from('audit_log')
		.select('id, action, resource_type, resource_id, user_agent, ip_address, details')
		.gt('id', boundary)
		.eq('user_id', userId)
		.eq('details->>endpoint', endpoint)
		.order('id', { ascending: true });
	if (result.error) throw result.error;
	return result.data;
}

type AuditRow = Awaited<ReturnType<typeof auditRowsSince>>[number];

function extractRequestId(row: AuditRow): string {
	expect(row.details).not.toBeNull();
	expect(typeof row.details).toBe('object');
	expect(Array.isArray(row.details)).toBe(false);
	const requestId = (row.details as Record<string, unknown>).requestId;
	expect(requestId).toEqual(expect.stringMatching(UUID_PATTERN));
	return requestId as string;
}

/**
 * Waits for a fire-and-forget audit row to land, pauses for a bounded settle
 * window so delayed duplicate writes can surface, and verifies exactly one
 * row with a distinct UUID requestId exists after the boundary.
 */
async function waitForSingleAuditRow(
	dbAdmin: SupabaseClient<Database>,
	boundary: number,
	userId: string,
	endpoint: string,
	seenRequestIds: Set<string> = new Set()
): Promise<AuditRow> {
	await expect
		.poll(async () => (await auditRowsSince(dbAdmin, boundary, userId, endpoint)).length)
		.toBeGreaterThan(0);
	await new Promise((resolve) => setTimeout(resolve, AUDIT_SETTLE_MS));
	const rows = await auditRowsSince(dbAdmin, boundary, userId, endpoint);
	expect(rows).toHaveLength(1);
	const [row] = rows;
	const requestId = extractRequestId(row);
	expect(Array.from(seenRequestIds)).not.toContain(requestId);
	seenRequestIds.add(requestId);
	return row;
}

test.describe('HIPAA security controls', () => {
	test('patient pages and API responses cannot be cached', async ({ page }) => {
		await signIn(page);
		for (const path of ['/record', '/api/health']) {
			const response = await page.request.get(path, { maxRedirects: 0 });
			expect(response.status()).toBe(200);
			expect(response.headers()['cache-control']).toBe('no-store');
		}
	});

	test('signed-out audit export is exactly 401, not a followed sign-in page', async ({
		request
	}) => {
		const response = await request.get('/api/v1/audit/export', {
			maxRedirects: 0,
			headers: { Accept: 'application/json' }
		});
		expect(response.status()).toBe(401);
		expect(await response.json()).toEqual({ message: 'Unauthorized' });
		expect(response.headers()['cache-control']).toBe('no-store');
	});

	test('security headers protect the sign-in page', async ({ request }) => {
		const response = await request.get('/signin', { maxRedirects: 0 });
		expect(response.status()).toBe(200);
		const headers = response.headers();
		expect(headers['x-content-type-options']).toBe('nosniff');
		expect(headers['x-frame-options']).toBe('DENY');
		expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
		expect(headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
	});

	test('idle signout form posts to signout', async ({ page }) => {
		await signIn(page);
		const form = page.locator('#idle-signout-form');
		await expect(form).toBeAttached();
		await expect(form).toHaveAttribute('action', '/signout');
		await expect(form).toHaveAttribute('method', 'POST');
	});

	test('reader cannot view or export audit logs', async ({ page }) => {
		await signIn(page, 'reader');
		const view = await page.request.get('/setting/admin/audit', { maxRedirects: 0 });
		expect(view.status()).toBe(403);
		const exported = await page.request.get('/api/v1/audit/export', {
			maxRedirects: 0,
			headers: { Accept: 'application/json' }
		});
		expect(exported.status()).toBe(403);
		expect(await exported.json()).toEqual({
			message: 'Forbidden: missing permission "audit.export"'
		});
	});

	test('admin can view and export audit logs without caching PHI', async ({ page }) => {
		await signIn(page, 'admin');
		const view = await page.request.get('/setting/admin/audit', { maxRedirects: 0 });
		expect(view.status()).toBe(200);
		expect(view.headers()['cache-control']).toBe('no-store');
		const exported = await page.request.get('/api/v1/audit/export', { maxRedirects: 0 });
		expect(exported.status()).toBe(200);
		expect(exported.headers()['cache-control']).toBe('no-store');
		expect(exported.headers()['content-type']).toBe('text/csv; charset=utf-8');
		expect((await exported.text()).split('\n')[0]).toBe(
			'id,created_at,user_id,action,resource_type,resource_id,ip_address,user_agent,details'
		);
	});

	test('patient search persists one PHI-free audit row per search branch', async ({
		page,
		dbAdmin,
		testPatient
	}) => {
		const structuredLastName = `Structured-${randomUUID()}`;
		const structuredDob = '1991-02-02';
		const { data: structuredPatients, error: insertError } = await dbAdmin
			.from('patients')
			.insert([
				{
					first_name: 'SyntheticAlpha',
					last_name: structuredLastName,
					date_of_birth: structuredDob
				},
				{
					first_name: 'SyntheticBeta',
					last_name: structuredLastName,
					date_of_birth: structuredDob
				}
			])
			.select('id, first_name, last_name, date_of_birth');
		if (insertError) throw insertError;
		try {
			await signIn(page);
			const editorId = credentials('editor').id;
			const testStartBoundary = await latestAuditId(dbAdmin);
			const seenRequestIds = new Set<string>();
			const searches = [
				{
					path: `/api/v1/patients?q=${encodeURIComponent(testPatient.last_name)}`,
					expectedIds: [testPatient.id],
					phi: [testPatient.last_name, testPatient.first_name, testPatient.date_of_birth]
				},
				{
					path: `/api/v1/patients?last_name=${encodeURIComponent(structuredLastName)}&dob=${structuredDob}`,
					expectedIds: structuredPatients.map((patient) => patient.id),
					phi: [structuredLastName, 'SyntheticAlpha', 'SyntheticBeta', structuredDob]
				}
			];

			for (const search of searches) {
				const boundary = await latestAuditId(dbAdmin);
				const response = await page.request.get(search.path, {
					headers: { 'user-agent': SYNTHETIC_PHI_AGENT }
				});
				expect(response.status()).toBe(200);
				const body = await response.json();
				expect(
					body.patients
						.map((patient: { id: number }) => patient.id)
						.sort((a: number, b: number) => a - b)
				).toEqual([...search.expectedIds].sort((a, b) => a - b));
				const row = await waitForSingleAuditRow(
					dbAdmin,
					boundary,
					editorId,
					'/api/v1/patients',
					seenRequestIds
				);
				expect(row).toMatchObject({
					action: 'view',
					resource_type: 'patients',
					resource_id: null,
					user_agent: null
				});
				expect(row.details).toEqual({
					endpoint: '/api/v1/patients',
					resultCount: search.expectedIds.length,
					requestId: expect.stringMatching(UUID_PATTERN)
				});
				const serialized = JSON.stringify(row);
				for (const phi of [...search.phi, 'Synthetic PHI agent']) {
					expect(serialized).not.toContain(phi);
				}
			}

			const allRows = await auditRowsSince(
				dbAdmin,
				testStartBoundary,
				editorId,
				'/api/v1/patients'
			);
			expect(allRows).toHaveLength(2);
			expect(allRows.map((row) => (row.details as { resultCount: number }).resultCount)).toEqual([
				1, 2
			]);
			expect(seenRequestIds.size).toBe(2);
		} finally {
			const { error: cleanupError } = await dbAdmin
				.from('patients')
				.delete()
				.in(
					'id',
					structuredPatients.map((patient) => patient.id)
				);
			if (cleanupError) throw cleanupError;
		}
	});

	test('patient denials persists one PHI-free audit row with the patient resource ID', async ({
		page,
		dbAdmin,
		testPatient
	}) => {
		const { data: insertedDenials, error: insertError } = await dbAdmin
			.from('denials')
			.insert([
				{
					patient_id: testPatient.id,
					service_start_date: '2026-01-10',
					service_end_date: '2026-01-11',
					is_closed: false,
					billed_amount: 125
				},
				{
					patient_id: testPatient.id,
					service_start_date: '2026-02-15',
					service_end_date: null,
					is_closed: true,
					billed_amount: 250
				}
			])
			.select('id');
		if (insertError) throw insertError;
		try {
			await signIn(page);
			const editorId = credentials('editor').id;
			const boundary = await latestAuditId(dbAdmin);
			const response = await page.request.get(`/api/v1/patients/${testPatient.id}/denials`, {
				headers: { 'user-agent': SYNTHETIC_PHI_AGENT }
			});
			expect(response.status()).toBe(200);
			const body = await response.json();
			expect(body.denials).toHaveLength(2);
			expect(
				body.denials
					.map((denial: { id: number }) => denial.id)
					.sort((a: number, b: number) => a - b)
			).toEqual(insertedDenials.map((denial) => denial.id).sort((a, b) => a - b));
			const row = await waitForSingleAuditRow(
				dbAdmin,
				boundary,
				editorId,
				'/api/v1/patients/[patientId]/denials'
			);
			expect(row).toMatchObject({
				action: 'view',
				resource_type: 'patient',
				resource_id: String(testPatient.id),
				user_agent: null
			});
			expect(row.details).toEqual({
				endpoint: '/api/v1/patients/[patientId]/denials',
				resultCount: 2,
				requestId: expect.stringMatching(UUID_PATTERN)
			});
			const serialized = JSON.stringify(row);
			for (const phi of [
				testPatient.last_name,
				testPatient.first_name,
				testPatient.date_of_birth,
				'2026-01-10',
				'2026-01-11',
				'2026-02-15',
				'Synthetic PHI agent'
			]) {
				expect(serialized).not.toContain(phi);
			}
		} finally {
			const { error: cleanupError } = await dbAdmin
				.from('denials')
				.delete()
				.in(
					'id',
					insertedDenials.map((denial) => denial.id)
				);
			if (cleanupError) throw cleanupError;
		}
	});

	test('file listing persists one PHI-free audit row per distinct date query', async ({
		page,
		dbAdmin
	}) => {
		const dateA = '2021-07-14';
		const dateB = '2021-07-15';
		const filesForA = [
			`2021/07/14/synthetic-files-Jane-Doe-${randomUUID()}.pdf`,
			`2021/07/14/synthetic-files-John-Smith-${randomUUID()}.pdf`
		];
		const filesForB = [`2021/07/15/synthetic-files-Alex-Roe-${randomUUID()}.pdf`];
		const allFileNames = [...filesForA, ...filesForB];
		const { error: insertError } = await dbAdmin.from('files').insert([
			{
				name: filesForA[0],
				created_at: `${dateA}T12:00:00.000Z`,
				size: 128,
				mimetype: 'application/pdf',
				metadata: { status: 'In Progress' }
			},
			{
				name: filesForA[1],
				created_at: `${dateA}T12:01:00.000Z`,
				size: 256,
				mimetype: 'application/pdf',
				metadata: { status: 'Completed' }
			},
			{
				name: filesForB[0],
				created_at: `${dateB}T12:00:00.000Z`,
				size: 64,
				mimetype: 'application/pdf',
				metadata: { status: 'Completed' }
			}
		]);
		if (insertError) throw insertError;
		try {
			await signIn(page);
			const editorId = credentials('editor').id;
			const testStartBoundary = await latestAuditId(dbAdmin);
			const seenRequestIds = new Set<string>();
			const queries = [
				{
					date: dateA,
					expectedNames: filesForA,
					expectedStatus: 'in-progress',
					phi: [...filesForA, dateA, 'Jane-Doe', 'John-Smith']
				},
				{
					date: dateB,
					expectedNames: filesForB,
					expectedStatus: 'completed',
					phi: [...filesForB, dateB, 'Alex-Roe']
				}
			];

			for (const query of queries) {
				const boundary = await latestAuditId(dbAdmin);
				const response = await page.request.get(`/api/v1/files?date=${query.date}`, {
					headers: { 'user-agent': SYNTHETIC_PHI_AGENT }
				});
				expect(response.status()).toBe(200);
				const body = await response.json();
				expect(body.files.map((file: { name: string }) => file.name).sort()).toEqual(
					[...query.expectedNames].sort()
				);
				expect(body.dateStatuses[query.date]).toBe(query.expectedStatus);
				const row = await waitForSingleAuditRow(
					dbAdmin,
					boundary,
					editorId,
					'/api/v1/files',
					seenRequestIds
				);
				expect(row).toMatchObject({
					action: 'view',
					resource_type: 'file',
					resource_id: null,
					user_agent: null
				});
				expect(row.details).toEqual({
					endpoint: '/api/v1/files',
					resultCount: query.expectedNames.length,
					requestId: expect.stringMatching(UUID_PATTERN)
				});
				const serialized = JSON.stringify(row);
				for (const phi of [...query.phi, 'Synthetic PHI agent']) {
					expect(serialized).not.toContain(phi);
				}
			}

			const allRows = await auditRowsSince(dbAdmin, testStartBoundary, editorId, '/api/v1/files');
			expect(allRows).toHaveLength(2);
			expect(allRows.map((row) => (row.details as { resultCount: number }).resultCount)).toEqual([
				2, 1
			]);
			expect(seenRequestIds.size).toBe(2);
		} finally {
			const { error: cleanupError } = await dbAdmin.from('files').delete().in('name', allFileNames);
			if (cleanupError) throw cleanupError;
		}
	});

	test('file preview persists one grant row without the URL, token, or user agent', async ({
		page,
		dbAdmin
	}) => {
		const name = `synthetic-preview-${randomUUID()}.pdf`;
		const upload = await dbAdmin.storage
			.from('files')
			.upload(name, new Blob(['%PDF-1.4 synthetic'], { type: 'application/pdf' }), {
				contentType: 'application/pdf'
			});
		if (upload.error) throw upload.error;
		try {
			await signIn(page);
			const editorId = credentials('editor').id;
			const boundary = await latestAuditId(dbAdmin);
			const response = await page.request.get(
				`/api/file-preview?name=${encodeURIComponent(name)}`,
				{ headers: { 'user-agent': SYNTHETIC_PHI_AGENT } }
			);
			expect(response.status()).toBe(200);
			const { signedUrl } = await response.json();
			const token = new URL(signedUrl).searchParams.get('token');
			expect(token).toBeTruthy();
			const row = await waitForSingleAuditRow(dbAdmin, boundary, editorId, '/api/file-preview');
			expect(row).toMatchObject({
				action: 'view',
				resource_type: 'file',
				resource_id: name,
				user_agent: null
			});
			expect(row.details).toEqual({
				endpoint: '/api/file-preview',
				signedUrlGranted: true,
				expiresIn: 120,
				requestId: expect.stringMatching(UUID_PATTERN)
			});
			const serialized = JSON.stringify(row);
			expect(serialized).not.toContain(signedUrl);
			expect(serialized).not.toContain(token!);
			expect(serialized).not.toContain('Synthetic PHI agent');
		} finally {
			const removed = await dbAdmin.storage.from('files').remove([name]);
			if (removed.error) throw removed.error;
		}
	});
});
