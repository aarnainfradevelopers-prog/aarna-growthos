# Security model

**Secrets** — the database connection string (and optional SMTP credentials) live only in `.env`, `aarna.env` or the
hosting panel's environment variables. Nothing secret reaches the browser bundle; the app connects to Postgres directly
and uses no Supabase API keys.

**Database exposure** — `database/aarna_crm.sql` enables Row Level Security on every table and revokes the Supabase `anon` and
`authenticated` roles, so no CRM data is reachable through Supabase's REST/GraphQL API. Connections use TLS
(`DATABASE_SSL=require`; `verify` adds certificate checks).

**Authentication** — passwords hashed with `crypto.scrypt` (N=2¹⁵, r=8, 16-byte salt, constant-time comparison),
minimum 12 characters with letters and numbers. Unknown emails take the same time as wrong passwords. Five failed
sign-ins lock the account for 15 minutes; sign-in attempts are rate-limited per IP. Session tokens are 256-bit random
values in an `HttpOnly; Secure; SameSite=Strict` `__Host-` cookie; only their SHA-256 is stored. Sessions expire after
2 hours idle / 12 hours absolute and are revoked on password change, role or permission change, or deactivation.

**Authorisation (RBAC)** — every admin route in `src/server/routes.ts` names its permission and the router checks it
before the handler runs. Record-level scoping: without `leads.view_all` / `visits.view_all` / `tasks.view_all` a user
sees and changes only records assigned to or created by them, and can assign only to themselves. Unit availability
can be changed only with `availability.manage`, and only through the availability service (status history + audit). Only a Super Admin can
create, edit or remove Super Admins; at least one active Super Admin always remains.

**Salary & personal data** — salary structures, payroll and payslips need `payroll.view`; changes need `payroll.manage`,
approval `payroll.approve`. Bank account, IFSC, PAN and UAN are removed from every employee response for users without
`payroll.view` and can only be changed with `payroll.manage`. The audit log records *that* a salary structure, bank detail
or payslip amount changed, never the values. An employee can download only their own payslips, and only after approval.
Payslip PDFs show the bank account masked (XXXX1234) and are sent with `Cache-Control: no-store`. Downloads and exports
are audited. Approved months are locked against attendance and leave changes.

**CSRF** — per-session token in `X-CSRF-Token` on every state-changing request, plus Origin / Sec-Fetch-Site checks and
SameSite=Strict cookies.

**Input** — every endpoint validates against an explicit allow-list of fields and types; unknown fields are dropped.
All SQL values are bound parameters; table and column names never come from input. Request bodies are JSON only and
capped at 1 MB; file uploads are not accepted. Database constraints (unique, foreign keys, checks) back up the
application rules and are reported as field messages.

**Headers** — HSTS (on HTTPS), nosniff, Referrer-Policy, Permissions-Policy, frame protection, a locked-down CSP on
API responses; `X-Robots-Tag: noindex` and `/robots.txt` disallows everything.

**Audit** — sign-ins, failed sign-ins and every create / update / delete / assign / export, with field-level diffs,
user and IP, in `audit_logs`.

**Exports** — CSV/XLSX cells starting with `= + - @` are prefixed to block spreadsheet formula injection.

These behaviours are covered by `test/integration.test.mjs`.

## Supabase API lock-down
Every table has Row Level Security enabled and the `anon` / `authenticated` roles revoked, so the project's public
API keys can't read anything; only the app's server (the table owner) can. Databases created with v46–v50 left six
tables open (integrations, lead_inbox, lead_duplicate_dismissals, visit_albums, visit_photos, visit_photo_blobs); the
app now refuses to treat such a database as current, and recreating it from `database/aarna_crm.sql` closes them. If
your Supabase anon key was ever published, rotate the integration tokens (Lead Integrations › each card) as a
precaution.

## Lead integration webhooks
- `POST /api/hooks/meta` is accepted only with a valid `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the
  saved App Secret, compared in constant time); without a saved secret the endpoint refuses everything. The GET
  verification echoes the challenge only for the CRM-generated verify token.
- Portal URLs carry a 48-hex-character random token compared in constant time; unknown tokens get 404. Each portal can
  be switched off or given a new URL instantly. Both endpoints are rate-limited per IP and capped at 1 MB / 200 records.
- Graph API calls send `appsecret_proof`. Tokens and secrets are write-only in the UI and API (only the last 4 characters
  are shown); with `INTEGRATIONS_KEY` they are stored AES-256-GCM encrypted.
- Raw enquiry payloads are kept in `lead_inbox` for 365 days (cleared by `npm run cron`), visible to users with
  `leads.view_all`; fields that look like tokens or secrets are never copied onto leads.

## Site visit images
- **Access:** every image request is authenticated and permission-checked per upload (own vs all). A user without access
  gets 404, so they can't even tell whether a photo exists. File names are random 192-bit values; images are never
  public.
- **File checks:** the type comes from the file's own bytes (JPEG/PNG/WebP only), and the image size from its header.
  Original file names are cleaned before they are stored.
- **Response headers:** images are served with `Content-Security-Policy: sandbox`, `nosniff` and
  `Cache-Control: private`.
- **Privacy:** browser compression removes EXIF metadata, including GPS. With `sharp` installed, the server strips it as
  well.

## Dependency pins (`overrides` in package.json)
`next` ships its own postcss pinned to 8.4.31, and Tailwind CSS 3 depends on postcss-selector-parser 6.x. Both have
published advisories (postcss: CVE-2026-45623, CVE-2026-73646, CVE-2026-69153, CVE-2026-41305; selector parser:
CVE-2026-104844). `overrides` forces every copy to the patched releases — postcss ≥ 8.5.23 and
postcss-selector-parser ≥ 7.1.6. After changing them: delete `node_modules` and `package-lock.json`, run `npm install`,
then `npm ls postcss postcss-selector-parser` and `npm audit`.

`sharp` (optional; used to re-compress site visit photos on the server) is pinned to ≥ 0.35.5, both in
`optionalDependencies` and in `overrides`. The override matters because Next.js also lists sharp as one of its own
optional dependencies. Earlier versions bundle libvips, libheif and librsvg builds with published advisories
(GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c, GHSA-wq5f-xc86-pv6w). Check with `npm ls sharp` (every copy should be
0.35.5 or later). As defence in depth, the CRM passes only files whose bytes identify them as JPEG, PNG or WebP to
sharp, so SVG (librsvg) and HEIF (libheif) input never reaches it. sharp 0.35 needs Node.js 20.9 or later; this project
already requires 20.19.
