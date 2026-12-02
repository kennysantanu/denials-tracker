# Denied access

Denied access shows that a signed-in user with no granted permissions receives a 403 on Patient Records instead of PHI content.

## Sub-features

- `denied-signin` authenticates the seeded `denied` persona.
- `denied-record-403` returns HTTP 403 for `/record` with heading `403`.
- `denied-message` shows `You don't have permission to access this page.`

## How to get to it (user POV)

- Sign in with the ungranted seeded user.
- Navigate to `/record` (or follow the post-login redirect that loads records).

## Driving it with verify-dt

Preconditions:

- App healthy; doctor passes.
- Seeded `denied` persona exists (empty permission set).

- **Sign in denied.** Run `.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs drive denied-access`. Sign in as `denied` (helper still expects `/record` URL after auth cookies are set — if login lands on an error boundary first, continue to assert 403 content).
- **Open records.** GET `/record` yields status 403. Heading `403` and the permission message are visible. Capture `01-denied`.
- **Proof.** `result.json` has `ok: true` and `status: 403`.

## Gotchas

- The denied persona can authenticate; auth success is not authorization success.
- Page load errors render the HTML error boundary, not a JSON API body.
- Do not use service-role reads of patient tables as a substitute for this UI proof.
