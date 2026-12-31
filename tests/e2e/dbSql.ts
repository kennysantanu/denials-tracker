import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

export const FAULT_TRIGGER_PREFIX = 'e2e_audit_fault_trig_';
export const FAULT_FUNCTION_PREFIX = 'e2e_audit_fault_fn_';

export function runTestDbSql(sql: string): string {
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

/**
 * Executes a multi-statement SQL script via stdin (`-f -`) with `-q` (quiet) so
 * large files such as real migrations can be tested inside rolled-back transactions
 * without hitting command-line argument length limits or noisy command tags.
 */
export function runTestDbSqlScript(sql: string): string {
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) {
		throw new Error('DATABASE_URL is not set');
	}
	const direct = spawnSync('psql', [databaseUrl, '-v', 'ON_ERROR_STOP=1', '-q', '-tA', '-f', '-'], {
		encoding: 'utf8',
		input: sql
	});
	if (!direct.error) {
		if (direct.status !== 0) {
			throw new Error(`psql script failed (${direct.status}): ${direct.stderr}`);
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
			'-q',
			'-tA',
			'-f',
			'-'
		],
		{ encoding: 'utf8', input: sql }
	);
	if (viaDocker.error) throw viaDocker.error;
	if (viaDocker.status !== 0) {
		throw new Error(
			`docker compose exec psql script failed (${viaDocker.status}): ${viaDocker.stderr}`
		);
	}
	return viaDocker.stdout.trim();
}

export function restoreAuthorizationCreateAuditSchema(): void {
	runTestDbSql(
		`INSERT INTO public.event_payload_schema (
			stream, event_key, allowed_keys, required_keys, allow_extra, allow_nested
		) VALUES (
			'audit', 'create|dialysis_authorization', ARRAY[]::text[], ARRAY[]::text[], false, false
		)
		ON CONFLICT (stream, event_key) DO UPDATE SET
			allowed_keys = EXCLUDED.allowed_keys,
			required_keys = EXCLUDED.required_keys,
			allow_extra = EXCLUDED.allow_extra,
			allow_nested = EXCLUDED.allow_nested;`
	);
}

/**
 * Removes any leftover fault-test triggers and functions on the disposable test
 * database and restores schema rows used by fault tests after interrupted runs.
 */
export function sweepAuditFaultArtifacts(): void {
	runTestDbSql(`
		DO $$
		DECLARE
			v_trig record;
			v_fn record;
		BEGIN
			FOR v_trig IN
				SELECT tgname
				FROM pg_trigger
				WHERE tgrelid = 'public.audit_log'::regclass
				  AND NOT tgisinternal
				  AND tgname LIKE '${FAULT_TRIGGER_PREFIX}%'
			LOOP
				EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.audit_log', v_trig.tgname);
			END LOOP;

			FOR v_fn IN
				SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
				FROM pg_proc p
				JOIN pg_namespace n ON n.oid = p.pronamespace
				WHERE n.nspname = 'public'
				  AND p.proname LIKE '${FAULT_FUNCTION_PREFIX}%'
			LOOP
				EXECUTE format('DROP FUNCTION IF EXISTS public.%I(%s)', v_fn.proname, v_fn.args);
			END LOOP;
		END;
		$$;

		INSERT INTO public.event_payload_schema (
			stream, event_key, allowed_keys, required_keys, allow_extra, allow_nested
		) VALUES
			('audit', 'create|dialysis_authorization', ARRAY[]::text[], ARRAY[]::text[], false, false),
			('audit', 'create|facility', ARRAY[]::text[], ARRAY[]::text[], false, false),
			('audit', 'update|facility', ARRAY[]::text[], ARRAY[]::text[], false, false)
		ON CONFLICT (stream, event_key) DO UPDATE SET
			allowed_keys = EXCLUDED.allowed_keys,
			required_keys = EXCLUDED.required_keys,
			allow_extra = EXCLUDED.allow_extra,
			allow_nested = EXCLUDED.allow_nested;
	`);
}
