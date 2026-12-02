# Sign in and sign out

Sign-in authenticates a user with email and password, lands them on Patient Records, and sign-out returns them to the sign-in screen while revoking access to protected routes.

## Sub-features

- `auth-signin-valid` reaches `/record` with a seeded editor.
- `auth-signout` returns to `/signin` and blocks `/dashboard` with a redirect.
- `auth-brand` shows the Denials Tracker heading on the sign-in page before credentials are entered.

## How to get to it (user POV)

- Open `/signin` while signed out.
- Submit the Sign In form with a valid seeded email and password.
- Choose the `Sign Out` button from an authenticated shell.

## Driving it with verify-dt

Preconditions:

- App healthy at `http://127.0.0.1:4173`.
- Seeded `editor` persona exists in `.test-data/fixtures.json`.
- `verify-dt.mjs doctor` passes.

- **Open sign-in.** Run `.cursor/skills/verify-denials-tracker/bin/verify-dt.mjs drive sign-in-sign-out`. The journey opens `/signin` and captures `01-signin` with heading `Denials Tracker`.
- **Submit credentials.** Fill Email and Password for the editor persona, then choose Sign In. The browser reaches `/record` and shows heading `Patient Records` (`02-records`).
- **Sign out.** Choose `Sign Out`. The browser returns to `/signin` (`03-signed-out`).
- **Confirm revoke.** A follow-up GET `/dashboard` returns 303 to `/signin?redirectTo=%2Fdashboard`. `result.json` records `ok: true`.

## Gotchas

- Invalid credentials must stay on `/signin` with alert `Invalid email or password.` — that path is covered by `src/routes/auth.e2e.ts`, not this driver; do not weaken this feature to skip valid sign-out proof.
- Password field has no accessible name beyond the label association; use `input[name="password"]` as the E2E suite does.
- Deep-link preservation (`/signin?redirectTo=…`) is a separate entry; if you need it, drive from a signed-out GET to a protected URL and assert the redirect query, then report that entry explicitly.
