---
name: verify-close-denial-as-paid
description: "Model-check the close-as-paid denial race and its interleaving with updateDenial (TLA+/TLC via /statechart). Use when changing close_denial_as_paid, closeDenialAsPaid, updateDenial, or the record page close/update actions — concurrency, duplicate notes/audits, or Closed/Paid composition."
---

# Verify close-denial-as-paid

Formally checks one promise of Denials Tracker: **within one open stretch, closing a denial as paid never duplicates its note or audit under concurrent closes; and a denial that stays closed after a successful close-as-paid keeps its paid amount and Paid label once every in-flight edit finishes.**

Harm if broken: staff see duplicate closure notes / audit rows for the same open stretch, or a closed denial that lost its Paid label / paid amount after a concurrent edit — billing follow-up and audit trails go wrong.

## When to run

Run this skill when a change touches any covered path below. If unsure, run it. If the covered code changed after the sync commit, treat the check as stale until you re-read code vs model (or use `/maintain-formal-verification-skill`).

## Covered code

| Model step | Code |
| --- | --- |
| `CloseAsPaid(w)` | `public.close_denial_as_paid` in `supabase/migrations/20261201000001_close_denial_as_paid.sql` (whole plpgsql body = one DB transaction with `SELECT … FOR UPDATE`); client `closeDenialAsPaid` in `src/lib/server/db/denials.ts`; action `closeDenialAsPaid` in `src/routes/(app)/record/[patientId]/+page.server.ts` |
| `UpdateRow` / `DeleteLabels` / `InsertLabels` | `updateDenial` in `src/lib/server/db/denials.ts` (three separate Postgrest calls); action `updateDenial` in `src/routes/(app)/record/[patientId]/+page.server.ts` |

## Tool and why

**TLA+ with TLC**, run through the pstack **`/statechart`** skill. The question is whether events can happen in a bad order across an atomic SQL close and a multi-statement TypeScript update. That is a model-checker problem, not a code-level proof over TypeScript/plpgsql. Do not invent another runner: read `/statechart` and use it on the model files in this skill. Pin expectations to TLC via `tla2tools` **v1.7.4** (the jar `/statechart` installs).

## Bounds and assumptions

- One denial, two workers (`w1`, `w2`).
- At most two successful closes lifetime (`MaxCloseSuccesses`); each worker at most one `updateDenial` attempt (keeps the state space finite).
- Paid label exists and is unambiguous (SQL codes `paid_label_missing` / `paid_label_ambiguous` are out of scope).
- Workers are authenticated and hold the permissions the real actions check (`denial.close`+`denial.read` for close; `denial.update` for edit).
- Amount/note/IP/UA validation is out of scope; successful close always stores a positive paid amount (`paidAmount = 1` in the model).
- `CloseAsPaid` is one indivisible step (matches one Postgres transaction). `updateDenial` is three steps (matches three committed statements with no cross-statement denial lock).
- App-level `denial.closed` audit after the RPC (in the SvelteKit action) is out of scope; the model counts only the SQL `audit_log` row with action `close_as_paid`.
- Intentional reopen via `updateDenial` (`is_closed = false`) then a later close-as-paid is a new open stretch, not a duplicate race.

## Properties

1. **`CloseEffectsMatched`** — each successful close-as-paid adds exactly one closure note and one `close_as_paid` audit.
2. **`AtMostOneClosePerOpenStretch`** — since init or the last reopen, at most one successful close-as-paid (dual-RPC race the SQL `FOR UPDATE` + `already_closed` guard).
3. **`QuiescentPaidComposition`** — after at least one successful close, when every worker is idle, if the denial is still closed then paid amount and Paid label are both present. Reopen is allowed; closed-without-Paid is not.

## How to run

Model directory (repo root–relative):

`.cursor/skills/verify-close-denial-as-paid/model/`

Files:

- `CloseDenialAsPaid.tla` — model + invariants
- `CloseDenialAsPaid.cfg` — race-only (`CanUpdate = FALSE`); **must pass**
- `CloseDenialAsPaidUpdatesRace.cfg` — `CanUpdate = TRUE`, race/pairing invariants only; **must pass**
- `CloseDenialAsPaidComposition.cfg` — `CanUpdate = TRUE` + composition invariant; **currently fails** (finding below)
- `view.mjs` — plain-English chart labels for `/statechart`

Follow **`/statechart`** on `CloseDenialAsPaid.tla` with each config and `view.mjs`. Put `/statechart` output in a fresh scratch directory outside the repo. Read every TLC result with `/statechart` (shortest bug path in plain words on failure; state chart on pass). Do not copy `/statechart` CLI paths into scripts — they change by machine and release.

### 1. Race check (must pass)

Config: `CloseDenialAsPaid.cfg`.  
Expect: TLC success.

### 2. Updates race check (must pass)

Config: `CloseDenialAsPaidUpdatesRace.cfg`.  
Expect: TLC success (`CloseEffectsMatched`, `AtMostOneClosePerOpenStretch` hold even when `updateDenial` can reopen).

### 3. Composition check (known finding on current code)

Config: `CloseDenialAsPaidComposition.cfg`.  
Expect: **`QuiescentPaidComposition` violated**; the other invariants still hold. Do **not** weaken the invariant or the model to make it pass, and do not change product code unless a human asks. Treat a pass here as suspicious (model may have drifted).

## Known finding (composition)

**Property:** `QuiescentPaidComposition`  
**Harm:** A denial can stay closed after close-as-paid while losing its Paid label because `updateDenial` deletes all labels then inserts a set that omits Paid, without locking across those statements.

**Shortest counterexample (code words), as reported by `/statechart`:**

1. An `updateDenial` starts and leaves the denial open with an edit in flight.
2. `close_denial_as_paid` succeeds (denial closed, paid amount set, Paid label attached, note + audit written) while that edit is still in flight.
3. The in-flight `updateDenial` clears `denials_labels`.
4. The in-flight `updateDenial` inserts labels that omit Paid.
5. Both workers idle: denial is **closed without Paid**.

`CloseEffectsMatched` and `AtMostOneClosePerOpenStretch` are not violated by this path.

## Real bug vs modeling error

| Signal | Treat as |
| --- | --- |
| Failure on `CloseDenialAsPaid.cfg` or `CloseDenialAsPaidUpdatesRace.cfg` | Likely **real bug** or broken close model — replay the `/statechart` path against the SQL function / `updateDenial` |
| Failure on `QuiescentPaidComposition` with composition config | **Known finding** above, until product code gains cross-statement protection or a single SQL update path |
| Failure that needs a step the code cannot take (e.g. close without `FOR UPDATE` while SQL still has it) | **Modeling error** — fix the model, not the property |
| Pass on composition config without a product fix for label replace | **Suspicious pass** — re-read `updateDenial` vs `DeleteLabels`/`InsertLabels` |

## Break test (skill must be able to fail)

Before trusting a green race check after you change the model or covered close path:

1. Scratch-edit the model’s `CloseAsPaid` to always take the success writes (drop the `isClosed` / `already_closed` branch), matching a SQL function that lost that guard.
2. Re-run `/statechart` with `CloseDenialAsPaid.cfg`.
3. Confirm `AtMostOneClosePerOpenStretch` fails with two successful closes in one open stretch.
4. Discard the scratch edit and re-run until the race check passes again (composition check still fails with the known finding).

Optionally mirror the same break in a disposable copy of the SQL function when you need evidence against the database text; never commit that break.

## Updating this verification

- Keep model steps aligned with indivisible code steps; rename actions only when the code’s nouns change.
- Move **Sync commit** forward only after you confirm the model still describes the covered files at that commit and re-run all three configs.
- For drift after merges you did not recheck, use `/maintain-formal-verification-skill`.

## Sync commit

- **SHA:** `4774eff8f8e188fe26128af570ad1c99f7c8334f`
- **Subject:** `Add formal verification skill for close-as-paid races.`
- Replace both placeholders in the same commit that lands this skill; advance them only after a later sync re-run.
