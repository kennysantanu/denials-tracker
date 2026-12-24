import { randomUUID } from 'node:crypto';
import { credentials, expect, test, signIn } from '../../tests/e2e/fixtures';

test.describe('Authentication', () => {
	test('signed-out protected request preserves its deep link', async ({ request }) => {
		const response = await request.get('/dashboard?from=auth-test', { maxRedirects: 0 });
		expect(response.status()).toBe(303);
		expect(response.headers()['location']).toBe(
			'/signin?redirectTo=%2Fdashboard%3Ffrom%3Dauth-test'
		);
	});

	test('invalid credentials display an error without authenticating', async ({ page }) => {
		await page.goto('/signin');
		await page.getByRole('textbox', { name: 'Email' }).fill('invalid@example.com');
		await page.locator('input[name="password"]').fill('wrongpassword1');
		await page.locator('button[type="submit"]').click();
		await expect(page.getByText('Invalid email or password.', { exact: true })).toBeVisible();
		await expect(page).toHaveURL(/\/signin$/);
		const response = await page.request.get('/api/v1/audit/export', { maxRedirects: 0 });
		expect(response.status()).toBe(401);
	});

	test('valid sign-in reaches records and sign-out revokes access', async ({ page }) => {
		await signIn(page);
		await expect(page).toHaveURL(/\/record$/);
		await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
		await expect(page).toHaveURL(/\/signin$/);
		const protectedResponse = await page.request.get('/dashboard', { maxRedirects: 0 });
		expect(protectedResponse.status()).toBe(303);
		expect(protectedResponse.headers()['location']).toBe('/signin?redirectTo=%2Fdashboard');
		const apiResponse = await page.request.get('/api/v1/audit/export', { maxRedirects: 0 });
		expect(apiResponse.status()).toBe(401);
	});

	test('reader can read records', async ({ page }) => {
		await signIn(page, 'reader');
		const allowed = await page.request.get('/record', { maxRedirects: 0 });
		expect(allowed.status()).toBe(200);
	});

	test('ungranted user receives the patient.read denial', async ({ page }) => {
		await signIn(page, 'denied');
		// Page load errors render the HTML error boundary, not an API JSON response.
		const response = await page.goto('/record');
		expect(response?.status()).toBe(403);
		await expect(page.getByRole('heading', { name: '403', exact: true })).toBeVisible();
		await expect(
			page.getByText("You don't have permission to access this page.", { exact: true })
		).toBeVisible();
	});

	test('excessive failed sign-in attempts trigger the rate limit', async ({ page, dbAdmin }) => {
		const parsedMaxAttempts = Number.parseInt(process.env.MAX_LOGIN_ATTEMPTS ?? '', 10);
		const maxAttempts =
			Number.isNaN(parsedMaxAttempts) || parsedMaxAttempts <= 0 ? 5 : parsedMaxAttempts;
		const uiAttempts = Math.min(maxAttempts, 5);

		const initialReset = await dbAdmin.from('audit_log').delete().eq('action', 'login_failed');
		expect(initialReset.error).toBeNull();

		try {
			await page.goto('/signin');
			await page.getByRole('textbox', { name: 'Email' }).fill('ratelimit@example.com');

			for (let attempt = 0; attempt < uiAttempts; attempt++) {
				await page.locator('input[name="password"]').fill(`wrongpassword-${attempt}`);
				await Promise.all([
					page.waitForResponse(
						(res) => res.url().includes('/signin') && res.request().method() === 'POST'
					),
					page.locator('button[type="submit"]').click()
				]);
				await expect(page.getByText('Invalid email or password.', { exact: true })).toBeVisible();
			}

			// Wait for the non-blocking audit writes to land and capture the normalized IP written by /signin.
			let recordedIp: string | null = null;
			await expect
				.poll(async () => {
					const { data, error } = await dbAdmin
						.from('audit_log')
						.select('ip_address')
						.eq('action', 'login_failed');
					if (error) throw error;
					const ip = data?.[0]?.ip_address;
					recordedIp = typeof ip === 'string' ? ip : null;
					return data?.length ?? 0;
				})
				.toBe(uiAttempts);
			expect(recordedIp).toBeTruthy();

			// When the test harness configures MAX_LOGIN_ATTEMPTS > 5 (e.g. 100), backfill the remaining
			// rows via write_event with the exact normalized IP recorded by /signin so the next UI submit hits 429.
			if (maxAttempts > uiAttempts) {
				for (let i = 0; i < maxAttempts - uiAttempts; i++) {
					const seed = await dbAdmin.rpc('write_event', {
						p_stream: 'audit',
						p_actor_ref: null,
						p_request_id: randomUUID(),
						p_ip: recordedIp,
						p_user_agent: null,
						p_payload: {
							action: 'login_failed',
							resource_type: 'session',
							details: { email: 'ratelimit@example.com' }
						}
					});
					expect(seed.error).toBeNull();
				}
			}

			await page.locator('input[name="password"]').fill('wrongpassword-blocked');
			await Promise.all([
				page.waitForResponse(
					(res) => res.url().includes('/signin') && res.request().method() === 'POST'
				),
				page.locator('button[type="submit"]').click()
			]);
			await expect(
				page.getByText('Too many failed login attempts. Please try again later.', { exact: true })
			).toBeVisible();
			await expect(page.getByText('Invalid email or password.', { exact: true })).not.toBeVisible();
		} finally {
			const cleanup = await dbAdmin.from('audit_log').delete().eq('action', 'login_failed');
			if (cleanup.error) throw cleanup.error;
		}
	});

	test('successful sign-in omits email from audit details while failed sign-in retains normalized email', async ({
		page,
		dbAdmin
	}) => {
		const reader = credentials('reader');
		const failedEmailRaw = `Failed.Audit.${randomUUID()}@Example.COM`;
		const failedEmailNormalized = failedEmailRaw.trim().toLowerCase();

		const boundary = await dbAdmin
			.from('audit_log')
			.select('id')
			.order('id', { ascending: false })
			.limit(1);
		expect(boundary.error).toBeNull();
		const auditBoundary = boundary.data?.[0]?.id ?? 0;

		try {
			// Failed sign-in retains normalized email, IP, and timestamp without actor attribution.
			await page.goto('/signin');
			await page.getByRole('textbox', { name: 'Email' }).fill(failedEmailRaw);
			await page.locator('input[name="password"]').fill('wrongpassword-audit');
			await Promise.all([
				page.waitForResponse(
					(res) => res.url().includes('/signin') && res.request().method() === 'POST'
				),
				page.locator('button[type="submit"]').click()
			]);
			await expect(page.getByText('Invalid email or password.', { exact: true })).toBeVisible();

			let failedRow: {
				user_id: string | null;
				actor_ref: string | null;
				action: string;
				resource_type: string;
				ip_address: unknown;
				created_at: string;
				details: unknown;
			} | null = null;
			await expect
				.poll(async () => {
					const { data, error } = await dbAdmin
						.from('audit_log')
						.select('user_id, actor_ref, action, resource_type, ip_address, created_at, details')
						.gt('id', auditBoundary)
						.eq('action', 'login_failed')
						.eq('resource_type', 'session')
						.contains('details', { email: failedEmailNormalized });
					if (error) throw error;
					failedRow = data?.[0] ?? null;
					return data?.length ?? 0;
				})
				.toBe(1);
			expect(failedRow).toMatchObject({
				user_id: null,
				actor_ref: null,
				action: 'login_failed',
				resource_type: 'session',
				details: { email: failedEmailNormalized }
			});
			expect(typeof failedRow!.ip_address).toBe('string');
			expect(failedRow!.created_at).toBeTruthy();

			// Successful sign-in records actor attribution and omits email from details.
			await signIn(page, 'reader');

			let successRow: {
				user_id: string | null;
				actor_ref: string | null;
				action: string;
				resource_type: string;
				details: unknown;
			} | null = null;
			await expect
				.poll(async () => {
					const { data, error } = await dbAdmin
						.from('audit_log')
						.select('user_id, actor_ref, action, resource_type, details')
						.gt('id', auditBoundary)
						.eq('action', 'login')
						.eq('resource_type', 'session')
						.eq('user_id', reader.id);
					if (error) throw error;
					successRow = data?.[0] ?? null;
					return data?.length ?? 0;
				})
				.toBe(1);
			expect(successRow).toEqual({
				user_id: reader.id,
				actor_ref: reader.id,
				action: 'login',
				resource_type: 'session',
				details: null
			});
		} finally {
			const cleanup = await dbAdmin
				.from('audit_log')
				.delete()
				.gt('id', auditBoundary)
				.eq('action', 'login_failed')
				.contains('details', { email: failedEmailNormalized });
			if (cleanup.error) throw cleanup.error;
		}
	});
});
