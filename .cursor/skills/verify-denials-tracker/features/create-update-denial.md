# Create and update a denial

Create and update denial lets an editor open a patient record, add an open denial with an initial note, edit paid amount and closed state, and confirm the denial appears under Closed Claims.

## Sub-features

- `denial-create` opens `New Denial` and persists service date, billed amount, and initial note.
- `denial-edit` opens Actions → Edit, sets paid amount, checks closed, and Saves.
- `denial-closed-section` shows the denial under Closed Claims after save.

## How to get to it (user POV)

- Sign in as editor.
- Open `/record/<patientId>` for a patient the user can read.
- Choose `New Denial`, fill the form, choose `Create Denial`.
- Open the denial Actions menu, choose `Edit`, change fields, choose `Save`.
- Expand `Closed Claims` when the denial is closed.

## Driving it with verify-dt

Preconditions:

- App healthy; doctor passes; editor seeded.
- Driver inserts a temporary patient (or reuse a disposable one) before opening the record.

- **Open patient.** Run `.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs drive create-update-denial`. After sign-in, go to the temp patient’s record and wait for heading `Open Claims`.
- **Create.** Choose `New Denial`. Fill `service_start_date` `2026-01-10`, `billed_amount` `250.50`, `initial_note` `Verification denial note`. Choose `Create Denial`. Capture `01-created`.
- **Update.** Open Actions → `Edit`. Set `paid_amount` `100`, check `is_closed`, choose `Save`.
- **Confirm closed UI.** Choose `Closed Claims` and capture `02-closed`.
- **Confirm persistence.** DB shows `is_closed` true and `paid_amount` 100. Driver deletes the temp patient afterward.

## Gotchas

- Create Denial stays mounted until the enhance cycle finishes; wait for the button to hide before asserting.
- Actions menus are per-denial; after close, open Closed Claims before Edit/Delete.
- Reader persona must not see `New Denial` — covered under denied/reader journeys, not this driver.
