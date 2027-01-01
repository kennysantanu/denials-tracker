# Knowledge Base

The Knowledge Base stores clinic workflows, procedures, and operational reference pages in PostgreSQL. Pages are flat Markdown documents with normalized tags, searchable heading sections, revision history, and rename-safe `[[Page Title]]` links from denial notes, authorization notes, and other Knowledge Base pages.

Knowledge Base pages are for operational workflows only. Do not store PHI, patient identifiers, or direct links to patient, denial, or authorization records. Every create, update, restore, and import runs server-side PHI lint checks and rejects matches before writing.

## Permissions and routes

| Surface | Path | Required permissions |
| --- | --- | --- |
| Staff browse, search, tags, view | `/knowledge`, `/knowledge/tags`, `/knowledge/[slug]` | `knowledge.read` |
| Staff create and edit | `/knowledge/new`, `/knowledge/[slug]/edit` | `knowledge.read` and `knowledge.write` |
| Staff history, delete, restore | `/knowledge/history`, `/knowledge/[slug]/history` | Explicit `knowledge.manage`, plus `knowledge.read` and `admin.read` |
| Session JSON read, search, suggest | `GET /api/v1/knowledge`, `GET /api/v1/knowledge/[slug]`, `POST /api/v1/knowledge/suggestions` | `knowledge.read` |
| Session JSON create and replace | `POST /api/v1/knowledge`, `PATCH /api/v1/knowledge/[slug]` | `knowledge.read` and `knowledge.write` |

All Knowledge Base HTML routes return `Cache-Control: no-store`. All `/api/v1/knowledge/*` endpoints return `Cache-Control: private, no-store`.

---

## Staff guide

### Find a page

- Results update as staff type on `/knowledge`, and the address bar keeps a link to the current search and tag. Press `/` to move to the search box. The page lists up to 20 matching sections; add words or a tag to narrow a longer list.
- The side rail lists recently updated pages and the most used tags. On phones, both open from controls above the page list. `/knowledge/tags` lists every tag and can filter by name. Choosing a tag there keeps the current search.
- Search, tag filters, and paging also work without JavaScript.

### Read a page

- A page with headings shows its contents on the left on wide screens and above the text on small screens. Each entry has a control that copies a link to that section.
- **Copy link** copies the page address. When the browser does not allow automatic copying, which includes sites served over plain HTTP on a local network, the address appears selected so it can be copied by hand.
- The header shows the author, the last update, and the last editor when that is someone else. Accounts without a username appear as unknown.
- For staff who can write, a `[[Page Title]]` link with no matching page has a dashed underline and opens a new page with that title filled in.

### Write and edit

- **Preview** renders the draft on the server without saving it. A note appears when the draft has changed since the last preview.
- `Ctrl+S` or `⌘S` saves. `Tab` indents the text; press `Escape`, then `Tab`, to leave the field.
- The editor warns before leaving with unsaved changes. Drafts are kept only in the open tab.
- If someone else saves first, nothing is overwritten. The editor combines changes that do not overlap and asks which text to keep for the rest. The result is saved only when the writer saves again, and it is checked against the latest version once more. Without JavaScript, the latest text is shown beside the submitted draft instead.

### Delete and restore

These actions need the recovery permissions listed above.

1. Open **History** on the page, then **Actions** and **Delete page**.
2. Type the page title to confirm. Deleting hides the page from readers, search, and the AI, and keeps its revisions and reserved titles.
3. To bring a page back, open **Deleted pages** from `/knowledge`, choose the page, and select **View snapshot** on an earlier revision. The snapshot shows how it differs from the deleted page. Select **Restore this revision**.

Restoring adds a new revision and never removes history. If the page changed after the history was opened, the action is refused and the latest state is shown.

---

## Hermes and automated session client guide

Hermes and other automated Knowledge Base clients use the application's standard session authentication model. Do not share a staff user's personal login and do not create a separate static API token.

### Account and role setup

1. Provision a dedicated normal user account for Hermes.
2. Assign a least-privilege role containing only `knowledge.read` and `knowledge.write` (or `knowledge.read` alone if the client only reads).
3. Do not assign `knowledge.manage`, `admin.*`, or PHI permissions to the automated role.

### Sign in with a cookie jar

Submit the standard sign-in form at `POST /signin` with `application/x-www-form-urlencoded` fields (`email` and `password`), storing session cookies in a private cookie jar (`umask 077`):

```sh
umask 077
ORIGIN="https://denials.example.internal"

curl -sS -i \
  -c "$COOKIE_JAR" -b "$COOKIE_JAR" \
  -H "Origin: $ORIGIN" \
  --data-urlencode "email=$HERMES_EMAIL" \
  --data-urlencode "password=$HERMES_PASSWORD" \
  "$ORIGIN/signin"
```

A successful sign-in returns `303` and writes the Supabase session cookies into `$COOKIE_JAR`.

### `Origin` header and protocol rules

- **Native form submissions** (`POST /signin`, `POST /knowledge/new?/save`, `POST /knowledge/[slug]/edit?/save`, etc.) are protected by SvelteKit's origin check. Always send `Origin` equal to the app's configured `ORIGIN`, including the exact scheme (`http://` or `https://`) and non-default port. A mismatched `Origin` is rejected with `403`.
- **Session JSON API mutations and suggestions** (`POST /api/v1/knowledge`, `PATCH /api/v1/knowledge/[slug]`, `POST /api/v1/knowledge/suggestions`) require `Content-Type: application/json` (other media types return `415`), keep CORS closed, and reject any supplied `Origin` that does not match the request origin with `403`. Non-browser clients calling the JSON API directly may either send the matching `Origin` or omit it.
- **Plain HTTP LAN and reverse proxies:** Auth cookies are set with `Secure` automatically based on request protocol (`PROTOCOL_HEADER=x-forwarded-proto` and `HOST_HEADER=x-forwarded-host` behind a TLS proxy, or plain HTTP directly on an internal LAN). Set `AUTH_COOKIE_SECURE=true` or `false` only if you need to override automatic detection.
- Rehearse matching, missing, and mismatched `Origin` headers against a production-mode build (`ORIGIN` set) before deploying automated jobs.

### Reading, creating, and replacing pages

```sh
# List or search sections
curl -sS -b "$COOKIE_JAR" "$ORIGIN/api/v1/knowledge?q=CO-197&limit=10"

# Read a page by current or historical slug (returns canonical path and updated_at token)
curl -sS -b "$COOKIE_JAR" "$ORIGIN/api/v1/knowledge/aetna-appeals"

# Create a page (201 with canonical Location header)
curl -sS -i -b "$COOKIE_JAR" \
  -H "Origin: $ORIGIN" \
  -H "Content-Type: application/json" \
  -d '{"title":"Aetna Appeals","body_markdown":"## Filing deadlines\n\nSubmit within 180 days.","tags":["aetna","appeals"]}' \
  "$ORIGIN/api/v1/knowledge"

# Replace a page (requires exact opaque expected_updated_at from a prior read)
curl -sS -i -b "$COOKIE_JAR" -X PATCH \
  -H "Origin: $ORIGIN" \
  -H "Content-Type: application/json" \
  -d '{"title":"Aetna Appeals","body_markdown":"## Filing deadlines\n\nUpdated guidance.","tags":["aetna","appeals"],"expected_updated_at":"2026-12-30T12:00:00.123456Z"}' \
  "$ORIGIN/api/v1/knowledge/aetna-appeals"
```

Handle API status codes explicitly:

- `401 unauthenticated` or a `303` redirect to `/signin`: the session expired or was revoked. Discard the cookie jar and sign in again.
- `409 version_conflict`: the page changed after your read. Re-read `GET /api/v1/knowledge/[slug]` (or the `canonical_path` in the error body), merge changes, and retry with the new `updated_at` token.
- `409 title_reserved`: another page owns the normalized title claim. See the reserved-title runbook below.
- `413 payload_too_large`: request body exceeded the endpoint byte limit (320 KiB for JSON page writes, 8 KiB for suggestions, 1 MiB for HTML editor forms).
- `503 write_status_unknown` (`ambiguous_commit: true`): a write timed out or hit a gateway error after dispatch. Read the target page or list before retrying so you do not duplicate or overwrite work.

### Session expiry and password rotation (`PASSWORD_EXPIRY_DAYS`)

- **Session idle timeout:** Staff sessions respect the configured idle timeout (`SESSION_TIMEOUT_MINUTES`, default 15 minutes in app preferences). Automated clients should treat `401` responses as a trigger to establish a fresh session.
- **Password expiry:** Passwords expire after `PASSWORD_EXPIRY_DAYS` (default `90` days). When the account's password expires, navigating to `/knowledge` redirects `302` to `/setting/manage/account?expired=1`.
- **Rotation schedule:** Schedule Hermes password rotation before the `PASSWORD_EXPIRY_DAYS` window elapses (for example every 60–75 days for a 90-day policy):
  1. Rotate the account password via `/setting/manage/account` (or an authorized admin reset followed by signing in and setting the new password).
  2. Update the secret stored in the Hermes deployment configuration.
  3. Delete the old cookie jar file, sign in with the new password to establish a fresh session, and verify a read against `GET /api/v1/knowledge`.

---

## Reserved-title (`409 title_reserved`) admin runbook

When a page is renamed or deleted, its previous normalized titles remain recorded in `public.knowledge_aliases` so existing `[[Title]]` links in notes continue resolving safely and no other page can silently take over an old title.

If a writer attempts to create or rename a page to a title claimed by another page, the server returns `409 title_reserved` with the generic message:

> This title is reserved. Choose another title or contact a Knowledge Base administrator.

The error intentionally reveals no information about the owning page or whether it is deleted.

### Resolution steps

1. **Normalize the requested title** using the canonical title-key rules: apply Unicode NFKC normalization, trim leading and trailing whitespace, collapse runs of whitespace to a single space, and convert to lowercase.
2. **Check live pages and deleted-page history first** (requires `knowledge.read` for live pages and explicit `knowledge.manage`, `knowledge.read`, and `admin.read` for recovery views):
   - Search active pages at `/knowledge` or `GET /api/v1/knowledge`.
   - Check `/knowledge/history` for deleted pages that may own the title.
3. **Run a read-only alias lookup when UI views do not identify the owner** (for example when the title is an older historical alias of a renamed page). Have an authorized database operator run:
   ```sql
   SELECT
     a.key AS title_key,
     a.is_current,
     p.id AS page_id,
     p.title AS current_title,
     p.slug AS current_slug,
     p.deleted_at
   FROM public.knowledge_aliases a
   JOIN public.knowledge_pages p ON p.id = a.page_id
   WHERE a.kind = 'title'
     AND a.key = '<normalized_title_key>';
   ```
4. **Choose the authorized action based on ownership:**
   - **The intended page owns the claim and is active:** edit that existing page directly. A writer can rename that same page back to its own historical title to reclaim it.
   - **The intended page owns the claim and is deleted:** open `/knowledge/<current_slug>/history` (from `/knowledge/history`), inspect a live revision snapshot, and restore it. Once restored, edit the page as needed.
   - **A different page needs a distinct identity:** pick an unclaimed title.

Renaming or deleting the owning page preserves its historical claims. Releasing or transferring a title claim to a different page is unsupported, including through ad hoc SQL edits.

---

## Privileged incident purge

Normal deletion is a soft delete that preserves revisions and aliases for recovery. Permanent hard deletion is an incident-response procedure executed only by an authorized database operator (for example, if unauthorized sensitive content was written and must be purged):

1. Suspend affected Knowledge Base writes during incident handling.
2. Identify the affected `page_id` UUIDs and associated aliases under incident controls.
3. Check other Knowledge Base pages, source snapshots, chat transcripts, and any other stored surfaces for copied text.
4. Transactionally remove dependent rows before deleting the page (delete `restore` revisions before earlier revisions they reference):
   ```sql
   BEGIN;
   DELETE FROM public.knowledge_sections WHERE page_id IN (<page_ids>);
   DELETE FROM public.knowledge_import_sources WHERE page_id IN (<page_ids>);
   DELETE FROM public.knowledge_aliases WHERE page_id IN (<page_ids>);
   DELETE FROM public.knowledge_revisions WHERE page_id IN (<page_ids>) AND operation = 'restore';
   DELETE FROM public.knowledge_revisions WHERE page_id IN (<page_ids>);
   DELETE FROM public.knowledge_pages WHERE id IN (<page_ids>);
   COMMIT;
   ```
5. Preserve metadata-only audit evidence and record the operator, affected page IDs, timestamp, and disposition in the incident record.
6. Inventory affected database dumps, retained backup archives, replicas, and recovery copies; quarantine them and document authorized disposition or restore-time purge.
7. Take and verify a clean backup once remediation is complete (see [Back up and restore](backup-restore.md)).

---

## Operator migration and one-time import

Run migrations and one-time Markdown imports from a separate pinned checkout on the deployment host using Node 22 (`npm ci`) and two operator-only env files outside the checkout and source snapshot:

- **`$KB_MIGRATE_ENV`**: supplies Compose interpolation variables including `DATABASE_URL`. For bundled Supabase, pass both `docker-compose.yml` and `docker-compose.supabase.yml` with the running stack's `--project-name` so the `migrate` container joins the stack network and reaches `db`. For app-only deployments, pass only `docker-compose.yml`.
- **`$KB_IMPORT_ENV`**: supplies host-reachable `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for the host Node importer process.

```sh
# 1. Apply pending migrations
docker compose --env-file "$KB_MIGRATE_ENV" --project-name "$KB_STACK_PROJECT" \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  run --rm --no-deps --build migrate

# 2. Dry-run and apply the one-time import from a frozen read-only source root
npm ci
node --env-file="$KB_IMPORT_ENV" scripts/import-knowledge.mjs --dry-run \
  --root "$KB_FROZEN_ROOT" --actor "$KB_IMPORT_ACTOR" --manifest "$KB_MANIFEST"
node --env-file="$KB_IMPORT_ENV" scripts/import-knowledge.mjs --apply \
  --root "$KB_FROZEN_ROOT" --actor "$KB_IMPORT_ACTOR" --manifest "$KB_MANIFEST"
```

Keep manifests, env files, and dry-run reports in a protected operator directory outside the repository and source snapshot.

### Read helpers for the staff pages

Migration `20261231000001_add_knowledge_ux_read_helpers.sql` adds two read-only functions for signed-in staff. It changes no table, policy, or existing function.

- `get_knowledge_actor_usernames(p_page_id, p_revision_ids)` returns the usernames shown as author, last editor, and revision author. It accepts page and revision IDs only, never user IDs, and returns no account data other than the username. Page labels need `knowledge.read`. Revision labels and deleted pages need the recovery permissions. One call accepts at most 26 revisions.
- `knowledge_excerpt_source` returns the first 1,024 characters of a section the caller can already read, so page lists do not load full page text.

Apply the migration before deploying the application build that uses it. Until the functions exist, pages still open, but authors appear as unknown and lists have no excerpts. When rolling the application back, leave the functions installed; earlier builds do not call them.
