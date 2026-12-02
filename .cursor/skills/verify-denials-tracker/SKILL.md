---
name: verify-denials-tracker
description: "Drive the Denials Tracker web UI against the disposable local test Supabase stack (Playwright + verify-dt). Use when proving sign-in, patient/denial workflows, close-as-paid, or permission denials on a real browser path — not unit mocks."
---

# Verify Denials Tracker

Agent-facing control skill for the **Denials Tracker** SvelteKit web app. Primary surface is the authenticated browser UI on loopback. Supporting surfaces (REST under `/api/v1`, Supabase RLS) are exercised only as side-effect checks named in feature files. Never point this skill at staging, production, or a shared clinic `.env`.

## Launch

Isolation is hard: host ports **4173** (app), **58000** (Supabase API), and **55432** (Postgres) are fixed. Only one verification instance may run per machine. If those ports are taken by something this run did not start, stop and fix that first — do not reuse a foreign session.

From the repo root:

```sh
chmod +x .cursor/skills/verify-denials-tracker/bin/verify-dt.mjs
.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs launch
.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs seed
```

What `launch` does:

1. Starts the disposable Docker test backend (`npm run test:backend:up`) which creates/uses mode-0600 `.env.test.local`, applies migrations, and waits for REST readiness on `http://127.0.0.1:58000`.
2. Builds the Node adapter bundle with that test env loaded into the process.
3. Starts `npm run preview -- --host 127.0.0.1 --port 4173 --strictPort` as a child process owned by this run.
4. Waits until `GET http://127.0.0.1:4173/api/health` returns `{ "status": "ok" }`.

Ready means health is ok **and** `seed` has written `.test-data/fixtures.json` with admin/editor/reader/denied personas. Health alone is not enough to drive authenticated journeys.

Teardown: always finish with `verify-dt.mjs cleanup` (see Cleanup). After a failed iteration, run cleanup before the next launch so ports and personas are not stranded.

## Doctor

```sh
.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs doctor
```

Read-only. Pass only when all of these hold:

- `.env.test.local` loads through the fail-closed test-backend loader (`TEST_BACKEND=local`, loopback Supabase URL/ORIGIN/DB).
- An owned preview pid from this skill’s `.run/meta.json` is still alive.
- `GET /api/health` returns `{ "status": "ok" }`.
- Compose status for the checkout-specific test project is reachable via `npm run test:backend:status`.

If doctor fails, do not drive. Rerun launch/seed or cleanup as appropriate.

## Drive

Harness: **Playwright Chromium** through `verify-dt.mjs drive <feature-id>`, using the same accessible names and form `name=` attributes as the repo’s E2E suite (`tests/e2e/fixtures.ts`, `src/routes/*.e2e.ts`).

```sh
.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs doctor
.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs drive sign-in-sign-out
```

Stable handles (prefer these over coordinates):

| UI control | Handle |
| --- | --- |
| Email | `getByRole('textbox', { name: 'Email' })` |
| Password | `locator('input[name="password"]')` |
| Sign in | `getByRole('button', { name: /sign in/i })` |
| Sign out | `getByRole('button', { name: 'Sign Out', exact: true })` |
| Records heading | `getByRole('heading', { name: 'Patient Records' })` |
| Add patient | `getByRole('button', { name: 'Add patient' })` |
| Create patient | `getByRole('button', { name: 'Create patient' })` |
| New Denial | `getByRole('button', { name: 'New Denial' })` |
| Create Denial | `getByRole('button', { name: 'Create Denial', exact: true })` |
| Denial actions | `getByTitle('Actions', { exact: true })` |
| Close as paid | `getByRole('button', { name: 'Close as paid' })` |
| Close denial dialog confirm | dialog `getByRole('button', { name: 'Close denial' })` |

Read `.cursor/skills/verify-denials-tracker/features/README.md`, then the feature file for the journey. Drive every entry point the map lists for that feature, or report the unmet precondition — never claim a skipped entry point was verified via a different path.

## Evidence

Proof directory (survives cleanup):

`.cursor/skills/verify-denials-tracker/artifacts/<feature-id>/`

Each successful drive writes:

- `NN-<state>.png` — full-page screenshots of the action and resulting state
- `NN-<state>.aria.yml` — ARIA snapshots paired with those screens
- `result.json` — feature id, ok flag, and any non-PHI identifiers needed to confirm side effects

Proof standards:

- Exercise the real browser path (sign-in form, record UI, dialogs). Do not call internal DB helpers as a substitute for the user action under test.
- Capture before/after (or action + resulting state), not only the final screen.
- Confirm side effects where the feature file requires them (patient/denial rows, notes, redirects, 403 body).
- Synthetic fixtures only. Treat screenshots and traces as sensitive even when synthetic; do not commit artifact binaries.

## Cleanup

```sh
.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs cleanup
```

Cleanup:

1. Sends SIGTERM to the **preview process group started by launch** (never `pkill` by name).
2. Removes `.run/preview.pid` and `.run/meta.json`.
3. Runs the E2E global teardown to delete seeded auth users/roles recorded in `.test-data/fixtures.json`.
4. Runs `npm run test:backend:down` (containers stop; volumes retained for the next launch, same as docs/testing.md).

Cleanup must **not** delete `.cursor/skills/verify-denials-tracker/artifacts/`. After cleanup, confirm evidence files still exist at that path.

## Helpers

Executable helper (invocation examples above):

`.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs`

| Subcommand | Purpose |
| --- | --- |
| `launch` | Test backend up + build + owned preview |
| `doctor` | Read-only readiness |
| `seed` | Synthetic admin/editor/reader/denied personas |
| `drive <feature-id>` | Playwright journey + artifacts |
| `cleanup` | Stop owned preview, tear down personas, stop test compose |

Feature ids: `sign-in-sign-out`, `create-patient`, `create-update-denial`, `close-denial-as-paid`, `denied-access`.

Prerequisites on the machine: Node >= 22, Docker, `npm ci`, `npx playwright install chromium`.
