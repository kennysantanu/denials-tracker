---- MODULE CloseDenialAsPaid ----
\* Models concurrent close-as-paid vs multi-statement updateDenial for one denial.
\*
\* Code mapping (one model step = one indivisible step in code):
\*   CloseAsPaid(w)
\*     -> public.close_denial_as_paid in
\*        supabase/migrations/20261201000001_close_denial_as_paid.sql
\*     (SECURITY DEFINER plpgsql transaction: SELECT … FOR UPDATE, then
\*      UPDATE denials, INSERT denials_labels Paid, INSERT notes, INSERT audit_log)
\*     Client: closeDenialAsPaid in src/lib/server/db/denials.ts
\*     Action: closeDenialAsPaid in
\*        src/routes/(app)/record/[patientId]/+page.server.ts
\*
\*   UpdateRow(w) / ReplaceLabels(w)
\*     -> updateDenial in src/lib/server/db/denials.ts
\*     UpdateRow: denials UPDATE (one Postgrest round-trip)
\*     ReplaceLabels: public.replace_denial_labels in
\*        supabase/migrations/20261202000001_replace_denial_labels.sql
\*     (one plpgsql transaction: SELECT … FOR UPDATE, delete labels, insert
\*      caller labels, re-attach Paid when closed with positive paid_amount)
\*     Action: updateDenial in
\*        src/routes/(app)/record/[patientId]/+page.server.ts
\*
\* Bounds: one denial, two workers, at most two successful closes lifetime,
\* each worker at most one updateDenial attempt, Paid label present and
\* unambiguous, workers always authorized. Permissions, IP/UA, note text,
\* and amount validation are out of scope.

EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS Workers, CanUpdate
\* Workers is a set of two distinct worker ids, e.g. {w1, w2}.
\* CanUpdate is TRUE to allow updateDenial interleaving, FALSE for
\* close-as-paid-only race checking.

VARIABLES
  isClosed,         \* denials.is_closed
  paidAmount,       \* 0 = unset / non-positive; 1 = a stored positive paid_amount
  hasPaidLabel,     \* denials_labels row for the unique Paid label
  noteCount,        \* notes rows written by close_denial_as_paid
  auditCount,       \* audit_log rows with action = close_as_paid
  closeSuccesses,   \* lifetime successful CloseAsPaid calls
  closesSinceOpen,  \* successful CloseAsPaid calls since last reopen
  updatesLeft,      \* remaining updateDenial attempts per worker
  pc,               \* per-worker program counter
  wantClosed,       \* updateDenial intended is_closed
  wantPaidLabel     \* updateDenial intended Paid label after replace

vars == <<
  isClosed, paidAmount, hasPaidLabel, noteCount, auditCount,
  closeSuccesses, closesSinceOpen, updatesLeft, pc, wantClosed, wantPaidLabel
>>

PcValues == {"idle", "replace_labels"}
MaxCloseSuccesses == 2

TypeOK ==
  /\ isClosed \in BOOLEAN
  /\ paidAmount \in {0, 1}
  /\ hasPaidLabel \in BOOLEAN
  /\ noteCount \in Nat
  /\ auditCount \in Nat
  /\ closeSuccesses \in Nat
  /\ closesSinceOpen \in Nat
  /\ updatesLeft \in [Workers -> {0, 1}]
  /\ pc \in [Workers -> PcValues]
  /\ wantClosed \in [Workers -> BOOLEAN]
  /\ wantPaidLabel \in [Workers -> BOOLEAN]

Init ==
  /\ isClosed = FALSE
  /\ paidAmount = 0
  /\ hasPaidLabel = FALSE
  /\ noteCount = 0
  /\ auditCount = 0
  /\ closeSuccesses = 0
  /\ closesSinceOpen = 0
  /\ updatesLeft = [w \in Workers |-> 1]
  /\ pc = [w \in Workers |-> "idle"]
  /\ wantClosed \in [Workers -> BOOLEAN]
  /\ wantPaidLabel \in [Workers -> BOOLEAN]

----------------------------------------------------------------------------
\* Atomic close_denial_as_paid transaction (holds FOR UPDATE for the whole body).

CloseAsPaid(w) ==
  /\ pc[w] = "idle"
  /\ closeSuccesses < MaxCloseSuccesses
  /\ IF isClosed
     THEN
       \* already_closed: return ok=false, no writes
       /\ UNCHANGED vars
     ELSE
       \* Success path: close, set amount, attach Paid, one note, one audit
       /\ isClosed' = TRUE
       /\ paidAmount' = 1
       /\ hasPaidLabel' = TRUE
       /\ noteCount' = noteCount + 1
       /\ auditCount' = auditCount + 1
       /\ closeSuccesses' = closeSuccesses + 1
       /\ closesSinceOpen' = closesSinceOpen + 1
       /\ UNCHANGED <<updatesLeft, pc, wantClosed, wantPaidLabel>>

----------------------------------------------------------------------------
\* updateDenial: denial row update, then atomic replace_denial_labels RPC.

UpdateRow(w) ==
  /\ pc[w] = "idle"
  /\ updatesLeft[w] = 1
  /\ isClosed' = wantClosed[w]
  \* Edit form always sends paid_amount; model only cares whether a
  \* positive amount remains when the row stays closed-as-paid.
  /\ paidAmount' = IF wantClosed[w] THEN paidAmount ELSE 0
  \* Reopen clears the per-open close count so a later close-as-paid is a
  \* new intentional cycle, not a duplicate race.
  /\ closesSinceOpen' = IF wantClosed[w] THEN closesSinceOpen ELSE 0
  /\ updatesLeft' = [updatesLeft EXCEPT ![w] = 0]
  /\ pc' = [pc EXCEPT ![w] = "replace_labels"]
  /\ UNCHANGED <<
       hasPaidLabel, noteCount, auditCount, closeSuccesses,
       wantClosed, wantPaidLabel
     >>

\* Atomic label replace: locks the denial, replaces labels, and keeps Paid
\* whenever the locked row is closed with a positive paid amount.
ReplaceLabels(w) ==
  /\ pc[w] = "replace_labels"
  /\ hasPaidLabel' =
       IF isClosed /\ paidAmount = 1 THEN TRUE ELSE wantPaidLabel[w]
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ UNCHANGED <<
       isClosed, paidAmount, noteCount, auditCount, closeSuccesses,
       closesSinceOpen, updatesLeft, wantClosed, wantPaidLabel
     >>

\* Stutter when every worker is idle and no further close/update is chosen.
Done ==
  /\ \A w \in Workers : pc[w] = "idle"
  /\ UNCHANGED vars

----------------------------------------------------------------------------

Next ==
  \/ \E w \in Workers : CloseAsPaid(w)
  \/ /\ CanUpdate
     /\ \E w \in Workers :
          UpdateRow(w) \/ ReplaceLabels(w)
  \/ Done

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------------
\* Properties (plain-language harm in the skill file).

\* Note and audit rows stay paired with successful closes.
CloseEffectsMatched ==
  /\ noteCount = auditCount
  /\ closeSuccesses = noteCount

\* Within one open stretch (since init or last reopen), at most one
\* successful close-as-paid — the dual-RPC race the SQL FOR UPDATE guards.
AtMostOneClosePerOpenStretch ==
  closesSinceOpen <= 1

\* After a successful close-as-paid in the current open stretch, any quiet
\* state that still shows the denial closed must keep the paid amount and
\* Paid label. Intentional reopen (is_closed=false) clears closesSinceOpen
\* and starts a new stretch; closed-without-Paid after that stretch's
\* close-as-paid is not allowed.
QuiescentPaidComposition ==
  \/ closesSinceOpen = 0
  \/ \E w \in Workers : pc[w] # "idle"
  \/ ~isClosed
  \/ /\ paidAmount = 1
     /\ hasPaidLabel

====
