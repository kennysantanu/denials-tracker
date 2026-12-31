# Denials Tracker

A full-stack, HIPAA-compliant web application for managing healthcare insurance claim denials — built for clinical environments where data security, audit accountability, and workflow efficiency are non-negotiable.

Designed and built from the ground up with a security-first architecture: PHI is never exposed in URLs, browser storage, logs, or cache. Every access event is logged. Every data mutation is controlled by server-side permission checks backed by PostgreSQL Row Level Security.

> Built with **Svelte 5 (Runes)**, **SvelteKit 2**, **TypeScript**, and a self-hosted **Supabase** backend.

---

## Key Features

### Clinical Workflow

- **Dashboard** — At-a-glance summary of open and closed denials across all patients
- **Patient records** — Full patient management with soft-delete and configurable data retention
- **Denial lifecycle** — Create, update, and resolve denials; attach notes and supporting documents; track open and closed claims
- **File attachments** — Documents attached to denials are served exclusively via signed URLs — no public bucket exposure
- **Reports** — Filterable denial reporting views
- **Knowledge Base** — Operational workflows, procedures, and reference pages with rename-safe `[[Page Title]]` links from denial and authorization notes, revision recovery, and session JSON API — see [Knowledge Base operations guide](docs/knowledge-base.md)
- **Labels & Insurance management** — Configurable payer lists and custom labels for categorizing denials

### Security & Compliance

- **Role-based access control** — Granular permission system enforced at both the server layer and PostgreSQL RLS — no client-side trust
- **Immutable audit log** — Every PHI access, data modification, and authentication event is recorded; filterable admin viewer with CSV export
- **Session security** — Configurable idle timeout with automatic logout and cross-tab session synchronization
- **Password policy** — Minimum 12 characters with complexity requirements; enforced expiry with redirect to change-password flow
- **Login lockout** — Account lockout after a configurable number of failed attempts
- **No PHI leakage** — `Cache-Control: no-store` on all protected routes; no PHI in URLs, localStorage, or error messages

### Administration

- **Admin panel** — Manage users, roles, labels, insurance payers, and application-wide preferences from a single interface
- **Audit log viewer** — Searchable, paginated PHI access log with CSV export (`/api/v1/audit/export`)
- **Self-hosted** — Full control: your infrastructure, your data, no third-party cloud dependency

### AI Assistant (Optional)

- **Local-only LLM chat** — Context-aware chat assistant powered by [LM Studio](https://lmstudio.ai/) or [Ollama](https://ollama.com/) via the OpenAI-compatible API
- **Denial context injection** — AI has access to denial records as tool input; no PHI leaves your network
- **Zero configuration env vars** — AI provider URL and model are configured through the in-app admin preferences

---

## Tech Stack

| Category      | Technology                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| Framework     | [SvelteKit 2](https://kit.svelte.dev/) + [Svelte 5](https://svelte.dev/) (Runes)                                |
| Language      | TypeScript 5.9                                                                                                  |
| UI            | [Skeleton](https://skeleton.dev/) v4 + [Tailwind CSS](https://tailwindcss.com/) 4                               |
| Theme         | Custom "Meridian" clinical theme                                                                                |
| Backend / DB  | [Supabase](https://supabase.com/) (self-hosted) — PostgreSQL, Auth, Storage, RLS                                |
| Auth          | `@supabase/ssr` — cookie-based server-side auth via SvelteKit hooks                                             |
| Forms         | [sveltekit-superforms](https://superforms.rocks/) + [Zod](https://zod.dev/) (schema validation)                 |
| AI (optional) | OpenAI SDK — [LM Studio](https://lmstudio.ai/) or [Ollama](https://ollama.com/) (local-only)                    |
| Markdown      | [marked](https://marked.js.org/) + [DOMPurify](https://github.com/cure53/DOMPurify)                             |
| Testing       | [Vitest](https://vitest.dev/) (unit/component) + [Playwright](https://playwright.dev/) (E2E)                    |
| Deployment    | Docker / Portainer (`adapter-node`) or Cloudflare Pages (`adapter-cloudflare`) — runtime selected at build time |

---

## Architecture Highlights

- **Server-first rendering** — All data loading and mutations happen in `+page.server.ts` files; no client-side API calls for sensitive operations
- **Defense in depth** — Permissions checked at the route handler level AND enforced at the database via PostgreSQL RLS policies
- **Type-safe DB layer** — Centralized database functions in `src/lib/server/db/` with generated Supabase types; no raw SQL in route files
- **Form safety** — All forms validated with Zod schemas via sveltekit-superforms; server always re-validates regardless of client state
- **Audit by default** — `logAudit()` is fire-and-forget and never blocks user flows; every `load()` and form action on PHI routes logs an event, and write failures are counted in memory for `/api/health`
- **Health endpoint** — `GET /api/health` stays unauthenticated on the on-prem LAN over plain HTTP, returns HTTP `200` with `Cache-Control: no-store`, and reports `{ status: "ok", auditWriteFailures, appEventWriteFailures, loginThrottleReadFailures }` from process memory without querying the database
- **Security headers** — HIPAA-relevant HTTP headers (`Cache-Control`, `X-Frame-Options`, etc.) applied globally via `hooks.server.ts`

---

## Testing

Use the fast unit/component loop while developing, then run browser and real
Supabase integration tests against the isolated synthetic-data backend:

```sh
npm run check
npm run check:tests
npm run test:unit:run
npm run test:backend:up
npm run test:e2e
npm run test:backend:down
```

Docker is required for the test backend; install the browser once with
`npx playwright install chromium`. Tests never use the normal deployment `.env`.
See [the testing workflow](docs/testing.md) for architecture boundaries, isolation,
CI, fixtures, coverage, and remaining gaps.

---

## Prerequisites

- [Node.js](https://nodejs.org/) >= 22 LTS
- [Docker](https://www.docker.com/) + Docker Compose
- A running [self-hosted Supabase](https://supabase.com/docs/guides/self-hosting/docker) instance

---

## Deployment

The app supports three runtime targets (Local Docker, Portainer Git stack,
Cloudflare Pages) against two backend options (self-hosted Supabase via
Docker, or Supabase Cloud).

| Target / Backend          | Self-hosted Supabase (Docker) |  Supabase Cloud   |
| ------------------------- | :---------------------------: | :---------------: |
| **Local Docker**          |  ✅ both stacks via compose   | ✅ app stack only |
| **Portainer (Git stack)** |  ✅ both stacks via compose   | ✅ app stack only |
| **Cloudflare Pages**      | ❌ (not reachable from edge)  |        ✅         |

All targets share the same source. Secrets are injected at runtime via
environment variables (`$env/dynamic/*`) — the build artifact contains no
instance-specific values, so the same image / bundle deploys anywhere.

### Required environment variables

| Variable                    |  Required   | Notes                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------- | :---------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_SUPABASE_URL`       |     ✅      | Public Supabase URL the browser hits                                                                                                                                                                                                                                                                                                                                              |
| `PUBLIC_SUPABASE_ANON_KEY`  |     ✅      | Public anon key                                                                                                                                                                                                                                                                                                                                                                   |
| `SUPABASE_SERVICE_ROLE_KEY` |     ✅      | **Secret** for admin operations and setup                                                                                                                                                                                                                                                                                                                                         |
| `ORIGIN`                    |     ✅      | Public URL of the app (`https://...`)                                                                                                                                                                                                                                                                                                                                             |
| `DATABASE_URL`              | ✅ (Docker) | Required for Docker/Portainer (used by `migrate` before `app` starts). For Supabase Cloud, use the session pooler (`aws-0-<region>.pooler.supabase.com:5432`, user `postgres.<project-ref>`); the direct `db.<ref>.supabase.co` host is IPv6-only unless the IPv4 add-on is enabled. Do not use the transaction pooler (port 6543). Cloudflare Pages runs migrations out-of-band. |
| `SUPABASE_INTERNAL_URL`     |  optional   | Docker-internal Supabase URL (set automatically by overlay)                                                                                                                                                                                                                                                                                                                       |
| `BODY_SIZE_LIMIT`           |  optional   | App upload request limit for `adapter-node` (`50M` default)                                                                                                                                                                                                                                                                                                                       |

---

### 1. Local Docker

#### App only (existing Supabase — cloud or external host)

```sh
./install.sh           # or ./install.ps1 on Windows
# Choose option [1] App only and paste in your Supabase URL / keys.
```

Or manually:

```sh
cp .env.example .env   # then edit PUBLIC_SUPABASE_URL, keys, DATABASE_URL, ORIGIN
docker compose up -d
```

`docker compose up -d` runs pending database migrations automatically before the
app starts. To re-run migrations manually (with the stack environment variables
in `.env` or exported in your shell):

```sh
docker compose run --rm migrate
```

#### App + bundled self-hosted Supabase (single host)

```sh
./install.sh
# Choose option [2] App + Supabase. Secrets and JWTs are generated for you.
```

Or manually:

```sh
cp .env.example .env   # POSTGRES_PASSWORD, JWT_SECRET, etc.
docker compose -f docker-compose.yml -f docker-compose.supabase.yml up -d
```

Brings up: app, migrate, db (Postgres 15), kong, auth (GoTrue), rest
(PostgREST), storage + imgproxy, postgres-meta, Studio.

Backups stay off until `BACKUP_UI=selfhosted`. The sidecar is the `backup`
service in `docker-compose.supabase.yml`.
Settings, then Admin, then Backups appears only when `BACKUP_UI` is `selfhosted`.
See [Back up and restore](docs/backup-restore.md).

> The bundled Supabase stack is a slim subset of the upstream
> [supabase/supabase docker setup](https://github.com/supabase/supabase/tree/master/docker)
> (Apache-2.0). Realtime, edge functions, analytics/Logflare, and the
> Supavisor pooler are intentionally omitted. Vendored files live in
> `supabase/volumes/` with the required `LICENSE` and `NOTICE.md`.

---

### 2. Portainer (Git repository stack)

Create a stack in Portainer pointing at this repository's Git URL.
Portainer will clone the repo, run `docker compose build` (no registry
needed; `pull_policy: build` keeps it from trying Docker Hub), and start
the containers.

In the stack's **Environment variables** form, set the variables from the
table above (including `DATABASE_URL`). Pending migrations run automatically
before the app starts on every deploy:

- **App only (default)**. Uses `docker-compose.yml` and points at an external
  or cloud Supabase instance.
- **Bundled self-hosted Supabase**. Also select the secondary compose file
  `docker-compose.supabase.yml` in the stack's "Additional file" field.

`.env` is **not** required (it is marked optional in compose). All values
come from the Portainer stack form.

---

### 3. Cloudflare Pages

Cloudflare Pages requires **Supabase Cloud** (or any publicly-reachable
Supabase) — the CF edge cannot reach a Docker-local backend.

**Project setup (Cloudflare dashboard → Pages → Create → Connect to Git):**

| Field                  | Value                                                       |
| ---------------------- | ----------------------------------------------------------- |
| Build command          | `npm run build:cf`                                          |
| Build output directory | `.svelte-kit/cloudflare`                                    |
| Environment variables  | `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`, `ORIGIN` |
| Secrets                | `SUPABASE_SERVICE_ROLE_KEY` (mark as encrypted)             |

The build script `npm run build:cf` sets `SK_ADAPTER=cloudflare` so
SvelteKit emits Workers-compatible output. Default builds (`npm run build`)
keep emitting `adapter-node` for Docker.

**Migrations**: run them out-of-band against your Supabase Cloud project
(`supabase db push`, the dashboard SQL editor, or the migrate container
locally pointed at your cloud `DATABASE_URL`).

**Known CF caveat**: in-memory rate limiting on the AI routes is per-isolate
on Workers (not globally enforced). For strict global rate limiting on CF,
migrate to Cloudflare KV or Durable Objects.

---

### Updating

Take a database backup before updating (see
[Back up and restore](docs/backup-restore.md) for self-hosted deployments).

- **Local Docker**: pull the target branch and redeploy with `docker compose up -d --build`. For bundled Supabase, also pass `-f docker-compose.yml -f docker-compose.supabase.yml`.
- **Portainer**: update the stack (re-pull the repository and redeploy).

On every `docker compose up` or deploy, the one-shot `migrate` service runs
first against `DATABASE_URL`. The `app` container is down while migrations run
and starts only if `migrate` exits `0`. Each SQL file runs in its own
transaction, so if a later file fails, earlier successful migrations stay
applied and `app` does not start; inspect the `migrate` logs, fix the cause,
and redeploy.

For existing installs where migrations were previously applied outside the
runner (such as Supabase Studio or `supabase db push`) and
`public._app_migrations` is empty, record the already-applied filenames and
their MD5 checksums (`md5sum supabase/migrations/<file>.sql`) in
`public._app_migrations` first, or the runner will try to re-apply them. Run
the baseline as the same role as `DATABASE_URL` (for example
`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction -f baseline.sql`).
In bundled compose mode, `db` is only reachable inside the compose network; use
`127.0.0.1` from the host shell. If the table was created in Supabase Studio as
a different role, run
`ALTER TABLE public._app_migrations OWNER TO <DATABASE_URL role>;` before
deploying:

```sql
CREATE TABLE IF NOT EXISTS public._app_migrations (
  filename text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now(),
  checksum text
);
ALTER TABLE public._app_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._app_migrations FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public._app_migrations FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON public._app_migrations FROM authenticated;
  END IF;
END $$;

INSERT INTO public._app_migrations (filename, checksum)
VALUES ('20240906215726_initial_schema.sql', '<md5-from-md5sum>')
ON CONFLICT (filename) DO NOTHING;
```

To re-run migrations manually (requires the stack environment variables in
`.env` or exported in your shell; Portainer stack values are not present in the
host shell unless exported):

```sh
docker compose run --rm migrate
```

---

### Health endpoint (`/api/health`)

`GET /api/health` is unauthenticated on the on-prem LAN over plain HTTP and makes no database query. It returns HTTP `200`, `Cache-Control: no-store`, and these exact JSON fields:

| Field                       | Meaning                                                                 |
| --------------------------- | ----------------------------------------------------------------------- |
| `status`                    | `"ok"` for liveness checks                                              |
| `auditWriteFailures`        | Failed or skipped audit writes since process start                      |
| `appEventWriteFailures`     | Failed application-event writes since process start                     |
| `loginThrottleReadFailures` | Failed or unusable attempted sign-in throttle reads since process start |

**Operating limits:**

- Counters live in process memory and saturate at `Number.MAX_SAFE_INTEGER`.
- Node deployments (`adapter-node`) report per-process counts; Cloudflare Pages (`adapter-cloudflare`) reports per-worker counts.
- A process or worker restart resets all counters to `0`, so a monitor can miss failures that happen right before a restart.
- Each failure category emits one sanitized structured warning (`category`, `reason`, and validated PostgreSQL SQLSTATE when available) on its first failure per process. Subsequent failures in that process are visible only through the `/api/health` counters.

### Reverse proxy / TLS

Docker/Portainer modes set `PROTOCOL_HEADER=x-forwarded-proto` and
`HOST_HEADER=x-forwarded-host`, so any TLS-terminating proxy (Caddy,
Nginx, Traefik, Cloudflare Tunnel) in front works out of the box.
Cloudflare Pages handles TLS automatically. Make sure `ORIGIN` matches
the public URL users type into the browser (including scheme).

### Bundled mode networking note

In bundled-Supabase mode, the app container reaches Supabase via
`SUPABASE_INTERNAL_URL=http://kong:8000` (set automatically by
`docker-compose.supabase.yml`). When unset, SSR falls back to
`PUBLIC_SUPABASE_URL` — the right behaviour for external/cloud Supabase.

---

## HIPAA Technical Safeguards

| Safeguard               | Implementation                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| Access control          | PostgreSQL RLS + server-side permission checks on every route                                      |
| Audit controls          | Immutable `audit_log` table; every PHI access and auth event recorded                              |
| Automatic logoff        | Configurable idle timeout (default 15 min) with cross-tab sync and warning modal                   |
| Password management     | 12-char minimum, complexity rules, configurable expiry, forced change flow                         |
| Transmission security   | HTTPS enforced; security headers applied at the hook layer                                         |
| PHI at rest             | Encrypted OS/infrastructure volumes                                                                |
| PHI in transit controls | `Cache-Control: no-store` on all protected routes; no PHI in URLs or browser storage               |
| Data retention          | Soft-delete with configurable retention period; admin-controlled hard delete and audit log pruning |
| AI privacy              | Local-only inference; no PHI sent to external providers                                            |

> **Disclaimer**: This software implements technical controls to support HIPAA compliance but does **not** constitute compliance on its own. Deployers are responsible for administrative safeguards, physical safeguards, BAAs, risk assessments, and operational policies required by HIPAA.

---

## License

[MIT](LICENSE)
