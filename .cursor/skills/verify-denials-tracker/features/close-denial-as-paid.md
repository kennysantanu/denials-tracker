# Close denial as paid

Close as paid lets a permitted user close an open denial from the patient record via a dialog that sets the paid amount, optional note, Paid label, and moves the claim into the closed list.

## Sub-features

- `close-paid-open` opens the `Close as paid` dialog from an open denial.
- `close-paid-submit` confirms with `Close denial` and shows toast `Denial closed as paid`.
- `close-paid-state` shows Closed / Paid on the denial row and clears follow-up when one was set.

## How to get to it (user POV)

- Sign in as admin or another role with `denial.close` (and `denial.read`).
- Open `/record/<patientId>` that has an open denial.
- Choose `Close as paid` (toolbar or Actions menu).
- Optionally edit Amount paid and Note, then choose `Close denial`.

## Driving it with verify-dt

Preconditions:

- App healthy; doctor passes; `admin` persona seeded.
- Driver inserts a temp patient and an open denial with billed amount `250.50` and a follow-up date.

- **Open dialog.** Run `.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs drive close-denial-as-paid`. After admin sign-in and navigation to the patient, choose `Close as paid`. A `dialog` appears.
- **Annotate and confirm.** Fill Note `VERIFY-CLOSE-PAID`. Choose `Close denial`. Wait for text `Denial closed as paid`. Capture `01-closed-as-paid`.
- **Confirm persistence.** DB denial has `is_closed` true and `paid_amount` `250.5`. `result.json` records those values. Temp patient is deleted after proof.

## Gotchas

- Amount paid pre-fills from billed amount when unpaid; do not assume an empty field.
- Users without `denial.close` must not see the button; proving that block is a separate journey (see E2E `close-denial-as-paid.e2e.ts`).
- Stale UI against an already-closed denial shows alert `This denial is already closed` — not covered by this smoke driver; report separately if required.
