# Denials Tracker verification map

This directory is the maintained source for verifying user-facing behavior of Denials Tracker. Read this index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Disposable test backend on `http://127.0.0.1:58000` and app preview on `http://127.0.0.1:4173`.
- Env only from `.env.test.local` (fail-closed). Never a deployment `.env`.
- Seeded personas in `.test-data/fixtures.json` via `verify-dt.mjs seed`.
- `verify-dt.mjs doctor` reports owned preview pid, health ok, and test env ok.
- Never drive an instance that was not started by `verify-dt.mjs launch`.
- Only one checkout may own ports 4173 / 58000 / 55432 at a time.

## Driving conventions

- Start every recipe from the baseline unless its preconditions say otherwise.
- Prefer ARIA roles and accessible names; fall back to `name=` attributes used by the Svelte forms.
- Run journeys through `.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs drive <feature-id>`.
- Restore or delete synthetic patients/denials created by a mutation when the driver finishes.
- Do not remove proof artifacts during cleanup.

## Proof and skip reporting

- Capture the user action and the resulting state (screenshots + ARIA + `result.json`).
- Mutation proof includes a second view of stored state (UI and/or DB row check named in the feature file).
- Record the feature ID with every artifact under `artifacts/<feature-id>/`.
- Report an unreachable path with the attempted step and unmet precondition.
- Do not report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 and one paragraph of user-visible behavior, then exactly these H2s in order:

1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with verify-dt`
4. `Gotchas`

## Features

- [Sign in and sign out](./sign-in-sign-out.md) — credential gate, records landing, session revoke.
- [Create a patient](./create-patient.md) — add-patient form on Patient Records.
- [Create and update a denial](./create-update-denial.md) — new denial, edit, close via Save.
- [Close denial as paid](./close-denial-as-paid.md) — quick-close dialog, note, paid state.
- [Denied access](./denied-access.md) — ungranted persona blocked from `/record`.
