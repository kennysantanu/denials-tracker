import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect, test as base } from './fixtures';
import { FAULT_FUNCTION_PREFIX, FAULT_TRIGGER_PREFIX, runTestDbSql } from './dbSql';

interface HealthPayload {
	status: string;
	auditWriteFailures: number;
	appEventWriteFailures: number;
	loginThrottleReadFailures: number;
}

interface LoginAuditFaultFixture {
	user: { id: string; email: string; password: string };
	triggerName: string;
	functionName: string;
	installFault: () => void;
	removeFault: () => void;
}

const AUDIT_FAULT_EMAIL_PREFIX = 'audit-fault-';

const HEALTH_KEYS = [
	'appEventWriteFailures',
	'auditWriteFailures',
	'loginThrottleReadFailures',
	'status'
];

async function fetchHealth(request: APIRequestContext): Promise<HealthPayload> {
	const response = await request.get('/api/health', { maxRedirects: 0 });
	expect(response.status()).toBe(200);
	expect(response.headers()['cache-control']).toBe('no-store');
	const body = (await response.json()) as Record<string, unknown>;
	expect(Object.keys(body).sort()).toEqual(HEALTH_KEYS);
	expect(body.status).toBe('ok');
	for (const key of ['auditWriteFailures', 'appEventWriteFailures', 'loginThrottleReadFailures']) {
		expect(typeof body[key]).toBe('number');
		expect(Number.isSafeInteger(body[key])).toBe(true);
		expect(body[key] as number).toBeGreaterThanOrEqual(0);
	}
	return body as unknown as HealthPayload;
}

const faultTest = base.extend<{ loginAuditFault: LoginAuditFaultFixture }>({
	loginAuditFault: async ({ dbAdmin }, use) => {
		const suffix = randomBytes(6).toString('hex');
		const triggerName = `${FAULT_TRIGGER_PREFIX}${suffix}`;
		const functionName = `${FAULT_FUNCTION_PREFIX}${suffix}`;
		const email = `${AUDIT_FAULT_EMAIL_PREFIX}${suffix}@example.test`;
		const password = `Test!9-${randomUUID()}`;

		const roleRes = await dbAdmin
			.from('roles')
			.insert({ role_name: `audit-fault-role-${suffix}` })
			.select('id')
			.single();
		if (roleRes.error) throw roleRes.error;
		const roleId = roleRes.data.id;

		const permRes = await dbAdmin
			.from('role_permissions')
			.insert([{ role_id: roleId, permission_key: 'patient.read' }]);
		if (permRes.error) throw permRes.error;

		const createdUser = await dbAdmin.auth.admin.createUser({
			email,
			password,
			email_confirm: true,
			user_metadata: { username: `audit-fault-${suffix}` }
		});
		if (createdUser.error || !createdUser.data.user) {
			throw createdUser.error ?? new Error('Failed to create synthetic audit fault user');
		}
		const userId = createdUser.data.user.id;

		const assignRes = await dbAdmin.from('user_role_assignments').insert({
			user_id: userId,
			role_id: roleId,
			reason: 'Synthetic audit failure test'
		});
		if (assignRes.error) throw assignRes.error;

		const installFault = () => {
			runTestDbSql(`
				CREATE OR REPLACE FUNCTION public.${functionName}()
				RETURNS trigger
				LANGUAGE plpgsql
				AS $$
				BEGIN
					IF NEW.action = 'login'
					   AND NEW.resource_type = 'session'
					   AND (NEW.user_id = '${userId}'::uuid OR NEW.actor_ref = '${userId}'::uuid) THEN
						RAISE EXCEPTION 'Simulated login audit failure' USING ERRCODE = '22023';
					END IF;
					RETURN NEW;
				END;
				$$;

				DROP TRIGGER IF EXISTS ${triggerName} ON public.audit_log;
				CREATE TRIGGER ${triggerName}
				BEFORE INSERT ON public.audit_log
				FOR EACH ROW
				EXECUTE FUNCTION public.${functionName}();
			`);
		};

		const removeFault = () => {
			// Always drop the trigger before its function.
			runTestDbSql(`
				DROP TRIGGER IF EXISTS ${triggerName} ON public.audit_log;
				DROP FUNCTION IF EXISTS public.${functionName}();
			`);
		};

		let testFailed = false;
		try {
			await use({
				user: { id: userId, email, password },
				triggerName,
				functionName,
				installFault,
				removeFault
			});
		} catch (error) {
			testFailed = true;
			throw error;
		} finally {
			// Run every cleanup step independently so one failure cannot skip later steps.
			const cleanupErrors: Error[] = [];
			const runStep = async (label: string, step: () => unknown | Promise<unknown>) => {
				try {
					const result = await step();
					if (
						result &&
						typeof result === 'object' &&
						'error' in result &&
						(result as { error: unknown }).error
					) {
						const err = (result as { error: unknown }).error;
						cleanupErrors.push(
							new Error(`${label}: ${err instanceof Error ? err.message : JSON.stringify(err)}`)
						);
					}
				} catch (error) {
					cleanupErrors.push(
						new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`)
					);
				}
			};

			await runStep('removeFault', () => removeFault());
			await runStep('delete user_role_assignments', () =>
				dbAdmin.from('user_role_assignments').delete().eq('user_id', userId)
			);
			await runStep('delete public.users', () => dbAdmin.from('users').delete().eq('id', userId));
			await runStep('delete auth user', () => dbAdmin.auth.admin.deleteUser(userId));
			await runStep('delete role_permissions', () =>
				dbAdmin.from('role_permissions').delete().eq('role_id', roleId)
			);
			await runStep('delete role', () => dbAdmin.from('roles').delete().eq('id', roleId));

			if (cleanupErrors.length > 0) {
				const summary = `loginAuditFault teardown encountered ${cleanupErrors.length} error(s):\n${cleanupErrors.map((e) => `- ${e.message}`).join('\n')}`;
				if (testFailed) {
					console.error(summary);
				} else {
					throw new AggregateError(cleanupErrors, summary);
				}
			}
		}
	}
});

faultTest(
	'forced login audit write failure increments unauthenticated /api/health counter without breaking sign-in and recovers after cleanup',
	async ({ page, request, browser, dbAdmin, loginAuditFault }) => {
		const maxAttempts = Number.parseInt(process.env.MAX_LOGIN_ATTEMPTS ?? '100', 10);
		const countRecentLoopbackFailures = () =>
			Number(
				runTestDbSql(`
					SELECT count(*)
					FROM public.audit_log
					WHERE action = 'login_failed'
					  AND ip_address IN ('127.0.0.1'::inet, '::1'::inet)
					  AND created_at >= now() - interval '15 minutes';
				`)
			);
		if (countRecentLoopbackFailures() >= maxAttempts) {
			runTestDbSql(`
				DELETE FROM public.audit_log
				WHERE action = 'login_failed'
				  AND ip_address IN ('127.0.0.1'::inet, '::1'::inet)
				  AND details->>'email' LIKE '${AUDIT_FAULT_EMAIL_PREFIX}%';
			`);
			const remainingLoopbackFailures = countRecentLoopbackFailures();
			if (remainingLoopbackFailures >= maxAttempts) {
				throw new Error(
					`Loopback login throttle is saturated (${remainingLoopbackFailures}/${maxAttempts} recent login_failed rows remain after clearing ${AUDIT_FAULT_EMAIL_PREFIX}* rows); refusing to delete unrelated login_failed rows.`
				);
			}
		}

		// Install targeted fault trigger and verify it exists on the disposable test DB.
		loginAuditFault.installFault();
		const installedTrigger = runTestDbSql(`
			SELECT tgname
			FROM pg_trigger
			WHERE tgrelid = 'public.audit_log'::regclass
			  AND NOT tgisinternal
			  AND tgname = '${loginAuditFault.triggerName}';
		`);
		expect(installedTrigger).toBe(loginAuditFault.triggerName);

		// Capture unauthenticated /api/health baseline.
		const baseline = await fetchHealth(request);

		// Sign in through the real app; best-effort audit failure must not block login.
		await page.goto('/signin');
		await page.locator('input[name="email"]').fill(loginAuditFault.user.email);
		await page.locator('input[name="password"]').fill(loginAuditFault.user.password);
		await page.getByRole('button', { name: /sign in/i }).click();
		await expect(page).toHaveURL(/\/record$/);

		// Poll unauthenticated /api/health for the auditWriteFailures increment.
		await expect
			.poll(async () => (await fetchHealth(request)).auditWriteFailures)
			.toBe(baseline.auditWriteFailures + 1);

		const afterFault = await fetchHealth(request);
		expect(afterFault.auditWriteFailures).toBe(baseline.auditWriteFailures + 1);

		// Remove the fault trigger and confirm ordinary login audits persist again.
		loginAuditFault.removeFault();
		const remainingTrigger = runTestDbSql(`
			SELECT count(*)
			FROM pg_trigger
			WHERE tgrelid = 'public.audit_log'::regclass
			  AND NOT tgisinternal
			  AND tgname = '${loginAuditFault.triggerName}';
		`);
		expect(Number(remainingTrigger)).toBe(0);

		const boundaryRow = await dbAdmin
			.from('audit_log')
			.select('id')
			.order('id', { ascending: false })
			.limit(1);
		const auditBoundary = boundaryRow.data?.[0]?.id ?? 0;

		const freshContext = await browser.newContext();
		try {
			const freshPage = await freshContext.newPage();
			await freshPage.goto('/signin');
			await freshPage.locator('input[name="email"]').fill(loginAuditFault.user.email);
			await freshPage.locator('input[name="password"]').fill(loginAuditFault.user.password);
			await freshPage.getByRole('button', { name: /sign in/i }).click();
			await expect(freshPage).toHaveURL(/\/record$/);

			await expect
				.poll(async () => {
					const { data, error } = await dbAdmin
						.from('audit_log')
						.select('id')
						.gt('id', auditBoundary)
						.eq('action', 'login')
						.eq('resource_type', 'session')
						.eq('user_id', loginAuditFault.user.id);
					if (error) throw error;
					return data.length;
				})
				.toBe(1);
		} finally {
			await freshContext.close();
		}

		const afterRecovery = await fetchHealth(request);
		expect(afterRecovery.auditWriteFailures).toBe(afterFault.auditWriteFailures);
	}
);

base(
	'audit-classifying RPC functions preserve strict search_path settings in pg_proc.proconfig',
	async () => {
		const raw = runTestDbSql(`
			SELECT COALESCE(
				json_agg(
					json_build_object(
						'name', p.proname,
						'proconfig', p.proconfig
					)
					ORDER BY p.proname
				)::text,
				'[]'
			)
			FROM pg_proc p
			JOIN pg_namespace n ON n.oid = p.pronamespace
			WHERE n.nspname = 'public'
			  AND p.proname IN ('write_event', 'close_denial_as_paid', 'replace_role_permissions');
		`);
		const rows = JSON.parse(raw) as Array<{ name: string; proconfig: string[] | null }>;
		expect(rows).toEqual([
			{ name: 'close_denial_as_paid', proconfig: ['search_path=""'] },
			{ name: 'replace_role_permissions', proconfig: ['search_path=public, pg_temp'] },
			{ name: 'write_event', proconfig: ['search_path=public, pg_temp'] }
		]);
	}
);
