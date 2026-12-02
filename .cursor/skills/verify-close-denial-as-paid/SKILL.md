---
name: verify-close-denial-as-paid
description: "Model-check the close-as-paid denial race and its interleaving with updateDenial (TLA+/TLC via /statechart). Use when changing close_denial_as_paid, closeDenialAsPaid, updateDenial, replace_denial_labels, or the record page close/update actions — concurrency, duplicate notes/audits, or Closed/Paid composition."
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
| `UpdateRow` / `ReplaceLabels` | `updateDenial` in `src/lib/server/db/denials.ts` (denials UPDATE, then `replace_denial_labels` RPC); `public.replace_denial_labels` in `supabase/migrations/20261202000001_replace_denial_labels.sql` (one plpgsql transaction with `SELECT … FOR UPDATE`, label wipe/insert, Paid preserved when closed with positive `paid_amount`); action `updateDenial` in `src/routes/(app)/record/[patientId]/+page.server.ts` |

## Tool and why

**TLA+ with TLC**, run through the pstack **`/statechart`** skill. The question is whether events can happen in a bad order across an atomic SQL close and a multi-statement TypeScript update. That is a model-checker problem, not a code-level proof over TypeScript/plpgsql. Do not invent another runner: read `/statechart` and use it on the model files in this skill. Pin expectations to TLC via `tla2tools` **v1.7.4** (the jar `/statechart` installs).

## Bounds and assumptions

- One denial, two workers (`w1`, `w2`).
- At most two successful closes lifetime (`MaxCloseSuccesses`); each worker at most one `updateDenial` attempt (keeps the state space finite).
- Paid label exists and is unambiguous (SQL codes `paid_label_missing` / `paid_label_ambiguous` are out of scope).
- Workers are authenticated and hold the permissions the real actions check (`denial.close`+`denial.read` for close; `denial.update` for edit).
- Amount/note/IP/UA validation is out of scope; successful close always stores a positive paid amount (`paidAmount = 1` in the model).
- `CloseAsPaid` is one indivisible step (matches one Postgres transaction). `updateDenial` is two steps: row update, then atomic `replace_denial_labels` (matches two committed round-trips; label wipe/insert is no longer split).
- App-level `denial.closed` audit after the RPC (in the SvelteKit action) is out of scope; the model counts only the SQL `audit_log` row with action `close_as_paid`.
- Intentional reopen via `updateDenial` (`is_closed = false`) then a later close-as-paid is a new open stretch, not a duplicate race.

## Properties

1. **`CloseEffectsMatched`** — each successful close-as-paid adds exactly one closure note and one `close_as_paid` audit.
2. **`AtMostOneClosePerOpenStretch`** — since init or the last reopen, at most one successful close-as-paid (dual-RPC race the SQL `FOR UPDATE` + `already_closed` guard).
3. **`QuiescentPaidComposition`** — after a successful close-as-paid in the current open stretch (`closesSinceOpen > 0`), when every worker is idle, if the denial is still closed then paid amount and Paid label are both present. Intentional reopen clears the stretch; closed-without-Paid in a stretch that still has a successful close-as-paid is not allowed.

## How to run

Model directory (repo root–relative):

`.cursor/skills/verify-close-denial-as-paid/model/`

Files:

- `CloseDenialAsPaid.tla` — model + invariants
- `CloseDenialAsPaid.cfg` — race-only (`CanUpdate = FALSE`); **must pass**
- `CloseDenialAsPaidUpdatesRace.cfg` — `CanUpdate = TRUE`, race/pairing invariants only; **must pass**
- `CloseDenialAsPaidComposition.cfg` — `CanUpdate = TRUE` + composition invariant; **must pass**
- `view.mjs` — plain-English chart labels for `/statechart`

Follow **`/statechart`** on `CloseDenialAsPaid.tla` with each config and `view.mjs`. Put `/statechart` output in a fresh scratch directory outside the repo. Read every TLC result with `/statechart` (shortest bug path in plain words on failure; state chart on pass). Do not copy `/statechart` CLI paths into scripts — they change by machine and release.

### 1. Race check (must pass)

Config: `CloseDenialAsPaid.cfg`.  
Expect: TLC success.

### 2. Updates race check (must pass)

Config: `CloseDenialAsPaidUpdatesRace.cfg`.  
Expect: TLC success (`CloseEffectsMatched`, `AtMostOneClosePerOpenStretch` hold even when `updateDenial` can reopen).

### 3. Composition check (must pass)

Config: `CloseDenialAsPaidComposition.cfg`.  
Expect: TLC success, including `QuiescentPaidComposition`. A failure here after the `replace_denial_labels` fix means the model drifted or the product regressed — replay the `/statechart` path against `updateDenial` / `replace_denial_labels`.

## Fixed finding (composition)

**Property:** `QuiescentPaidComposition`  
**Former harm:** A denial could stay closed after close-as-paid while losing its Paid label because `updateDenial` deleted all labels then inserted a set that omitted Paid, without locking across those statements.

**Fix:** `public.replace_denial_labels` locks the denial (`FOR UPDATE`), replaces labels in one transaction, and re-attaches Paid when the locked row is closed with a positive `paid_amount`. `updateDenial` calls that RPC instead of separate delete/insert round-trips.

## Real bug vs modeling error

| Signal | Treat as |
| --- | --- |
| Failure on `CloseDenialAsPaid.cfg` or `CloseDenialAsPaidUpdatesRace.cfg` | Likely **real bug** or broken close model — replay the `/statechart` path against the SQL function / `updateDenial` |
| Failure on `QuiescentPaidComposition` with composition config | Likely **real bug** or model drift vs `replace_denial_labels` — replay against the RPC and `updateDenial` |
| Failure that needs a step the code cannot take (e.g. close without `FOR UPDATE` while SQL still has it, or split label delete/insert while RPC is atomic) | **Modeling error** — fix the model, not the property |
| Pass on composition config while label replace is again multi-statement without Paid enforcement | **Suspicious pass** — re-read `updateDenial` vs `ReplaceLabels` |

## Break test (skill must be able to fail)

Before trusting a green race check after you change the model or covered close path:

1. Scratch-edit the model’s `CloseAsPaid` to always take the success writes (drop the `isClosed` / `already_closed` branch), matching a SQL function that lost that guard.
2. Re-run `/statechart` with `CloseDenialAsPaid.cfg`.
3. Confirm `AtMostOneClosePerOpenStretch` fails with two successful closes in one open stretch.
4. Discard the scratch edit and re-run until the race check passes again.

Optionally mirror the same break in a disposable copy of the SQL function when you need evidence against the database text; never commit that break.

For composition: scratch-edit `ReplaceLabels` to set `hasPaidLabel' = wantPaidLabel[w]` (drop the closed+paid keep), re-run composition config, confirm `QuiescentPaidComposition` fails, then restore.

## Updating this verification

- Keep model steps aligned with indivisible code steps; rename actions only when the code’s nouns change.
- Move **Sync commit** forward only after you confirm the model still describes the covered files at that commit and re-run all three configs.
- For drift after merges you did not recheck, use `/maintain-formal-verification-skill`.

## Sync commit

- **SHA:** `9f34e3db3fc7aef228164c355fc1f088583348ac`
- **Subject:** `Make replace_denial_labels SECURITY DEFINER for Paid lookup.`
- Replace both placeholders in the same commit that lands the product fix + model sync; advance them only after a later sync re-run.
