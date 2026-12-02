# Create a patient

Create patient lets an editor open the Add patient form on Patient Records, submit demographics, and see the new patient appear in the list.

## Sub-features

- `patient-form-open` reveals the create form from `Add patient`.
- `patient-create` persists first name, last name, and date of birth.
- `patient-list-visible` shows the new last name in the records list after submit.

## How to get to it (user POV)

- Sign in as a user with `patient.create`.
- On `/record`, choose `Add patient`.
- Fill Date of birth, Last name, First name, then choose `Create patient`.

## Driving it with verify-dt

Preconditions:

- App healthy; doctor passes.
- Seeded `editor` persona available.
- No existing patient with the driver’s unique last-name marker.

- **Open form.** Run `.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs drive create-patient`. After sign-in, choose `Add patient`.
- **Enter demographics.** Fill `date_of_birth` `1991-04-15`, unique `last_name`, `first_name` `Synthetic`.
- **Create.** Choose `Create patient`. The list shows the marker last name (`01-patient-list`).
- **Confirm persistence.** Driver reads the `patients` row via service role, then deletes that synthetic patient. `result.json` includes the created id.

## Gotchas

- Readers without `patient.create` do not see `Add patient`; that denial is out of scope for this feature file.
- Duplicate warnings may appear for similar names/DOB; use a unique last-name marker per run.
- Deleting the synthetic patient is fixture cleanup, not evidence cleanup — keep screenshots.
