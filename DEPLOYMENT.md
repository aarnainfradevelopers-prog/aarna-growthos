# Deploying

Aarna CRM is one **Next.js** application (CRM screens and API together), started by `server.js`, with its own
**PostgreSQL** database (Supabase or any Postgres 14+). `/` is the CRM home page with the Login button; every CRM screen
lives under `/admin/…`. It has no connection to any website, and it needs **a new, empty database** — it never imports
or reads data from anywhere else.

> **Hosting check:** the app needs a host that runs Node.js 20.19+ (Hostinger Node.js hosting or a VPS).

## 1. Create the database
1. On supabase.com create a **new** project (Mumbai / ap-south-1 is closest to Hyderabad) with a strong database
   password. Any other empty PostgreSQL database works too.
2. Project Settings › Database › **Connection string** › **Session pooler** (works from IPv4 hosts). Copy the URI and
   put your password in place of `[YOUR-PASSWORD]`. That string is your `DATABASE_URL` — keep it secret.

You don't need Supabase's anon / service_role keys: the server talks to Postgres directly.

## 2. Create the tables and the first administrator
Pick one way:

- **The setup page (no terminal):** deploy, open `https://aarnainfradevelopers.in/setup`, enter the one-time code from the
  runtime log (`SETUP NEEDED` line), paste the connection string, create the tables, then create the first Super Admin.
- **From a terminal:** put `DATABASE_URL=...` in `.env`, then
  ```bash
  npm install             # also builds the app
  npm run db:setup        # creates the CRM tables + roles, permissions, pipeline stages, lead sources, settings
  npm run create-admin    # asks for name, email and password; no default password exists
  ```
- **SQL editor:** paste `database/aarna_crm.sql` (the complete database — tables and starting configuration — in one
  file) and run it once; create the admin with `npm run create-admin`
  or the `ADMIN_EMAIL` / `ADMIN_PASSWORD` variables (README › Admin accounts).

Setup only runs on an **empty** database; it refuses to touch a database that already has tables. The CRM starts with
no business data — add projects and units in **Property inventory**, then leads, customers and bookings.
If the database was created by an older version of the CRM, the app reports a schema version problem at start-up and
in `/api/health` (it never changes the database itself).

**Upgrading with live data:** back up first, then in Supabase › SQL Editor run, once each and in this order:
- from v59 (schema crm-9): `database/upgrade_crm-9_to_crm-10.sql`
- from v58 (schema crm-8): `database/upgrade_crm-8_to_crm-9.sql`, then `database/upgrade_crm-9_to_crm-10.sql`
- from v57 (schema crm-7): `database/upgrade_crm-7_to_crm-8.sql`, `database/upgrade_crm-8_to_crm-9.sql`, then `database/upgrade_crm-9_to_crm-10.sql`
- from v55 / v56 (schema crm-6): `database/upgrade_crm-6_to_crm-7.sql`, `database/upgrade_crm-7_to_crm-8.sql`, `database/upgrade_crm-8_to_crm-9.sql`, then `database/upgrade_crm-9_to_crm-10.sql`

Each file runs in one transaction and keeps every existing record. Then deploy the new code. For an older schema, back up anything you need, run `database/drop_all.sql`, then
`database/aarna_crm.sql`.

## 5a. Option A — Hostinger Node.js hosting (hPanel)
Upload the **whole project** (or connect the GitHub repo). In hPanel's Node.js app settings:

| Setting | Value |
|---|---|
| Node.js version | 20.19 or newer (22 recommended) |
| Framework preset | **Next.js** (or "Other / Express" — both work) |
| Root / application directory | the project root (the folder containing `package.json`, `src/` and `server.js`) |
| Build command | `npm run build` |
| Output directory | leave **empty** / default (`.next`) — never `public` |
| Start command / entry file | `npm start` / `server.js` |

The build compiles the API's command-line tools (`dist-server/`) and runs `next build` (output in `.next/`). It needs
about 1–1.5 GB of memory for a minute or two; if Hostinger reports the build was killed (out of memory), build on your
computer with `npm install` and upload the project **including** the `.next/` and `dist-server/` folders.

**You don't depend on the build command being run.** The build also runs automatically during `npm install`
(a `postinstall` step, skipped when the build is already up to date), and if `server.js` finds no build when it starts,
it shows a "Preparing the CRM" page (HTTP 503, refreshes every 30 s), builds once, and switches to the real app
by itself — the first start can take 3–5 minutes. Progress and any error are written to `aarna-build.log` in the app folder.

**Easiest — the setup page.** After the first deploy, open `https://aarnainfradevelopers.in/setup`. It asks for a one-time
setup code (shown in hPanel › your Node.js app › Logs, in the line starting `SETUP NEEDED`), then walks through:
1. pasting the Supabase **Session pooler** connection string (tested, then saved to `aarna.env` in the domain folder),
2. creating the tables and the starting configuration,
3. creating the first Super Admin login.
When all three are done, `/setup` switches itself off (404).

Or give the app its settings by hand — `DATABASE_URL` (from step 1) and `SITE_URL=https://aarnainfradevelopers.in` — in
**either** of two ways:

- **hPanel environment variables** (Node.js app › Settings › Environment variables), then **redeploy**; or
- **a settings file that survives redeploys:** in File Manager, open the domain's folder (the one that contains
  `public_html` and `hbuilds`), create a file named `aarna.env` with one setting per line, then restart the app:
  ```
  DATABASE_URL=postgresql://postgres.abcdxyz:YourPassword@aws-0-ap-south-1.pooler.supabase.com:5432/postgres
  SITE_URL=https://darkslategrey-ostrich-378970.hostingersite.com
  ```
  This folder is not public (only `public_html` is).

**Password with symbols?** Set it separately as `DATABASE_PASSWORD` (exactly as typed, no encoding) and leave
`[YOUR-PASSWORD]` in `DATABASE_URL` untouched — the app then takes host/user/port from the URL and the password from
`DATABASE_PASSWORD`.

**One rule for which value is used:** a `DATABASE_URL` set in the hPanel environment variables **always** wins over
`aarna.env` (including one saved by `/setup`). Use one place, not both. The first runtime-log line says which one is in
use (`DATABASE_URL set (from hosting panel)` or `(from settings file …)`), and `/api/health` shows `databaseSource`.

On Hostinger, logs and the setup lock file go to `aarna-storage/` in that same domain folder automatically, so they
survive redeploys. (Elsewhere, set `STORAGE_DIR` to a folder outside the deployed app.) The other settings have sensible defaults (see `.env.example`). Leave `HOST` and `PORT` unset;
Hostinger assigns the port. Attach the domain and enable SSL. Cron (every 15–60 minutes, optional): `npm run cron` from the project root — overdue-task and overdue-payment
reminders, and clean-up of expired sessions.

## 5b. Option B — VPS (Ubuntu) with PM2 + nginx
```bash
sudo apt install -y nginx && sudo npm i -g pm2
cd /var/www/aarna && npm install            # installs and builds (.next/ and dist-server/)
pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
sudo cp /var/www/aarna/deploy-config/nginx.conf /etc/nginx/sites-available/aarna
sudo ln -s /etc/nginx/sites-available/aarna /etc/nginx/sites-enabled/ && sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d aarnainfradevelopers.in -d www.aarnainfradevelopers.in   # deploy-config/nginx.conf is already set up for aarnainfradevelopers.in
```
PM2 runs two app instances (sessions and rate limits are in the database, so that's safe) and the 15-minute cron.

## 5c. Lead integrations (optional)
1. Set `SITE_URL` to the public **https** address (Meta and the portals only call https URLs) and, optionally,
   `INTEGRATIONS_KEY` to encrypt stored tokens. Restart.
2. Open **Lead Integrations** (Super Admin / Admin) and follow the steps on each card. Meta: create a Business app at
   developers.facebook.com, add Webhooks (and WhatsApp), save the App ID + App Secret, then paste the callback URL and
   Verify Token into Meta. Facebook Lead Ads needs a Page access token (System User token recommended) with
   `pages_show_list, pages_read_engagement, pages_manage_metadata, pages_manage_ads, ads_management, leads_retrieval`
   and Leads Access for your app in Business Settings. Your Meta app must be in Live mode for real leads.
3. Portals: switch the portal on, then send its push URL to the portal (99acres, MagicBricks, Housing.com and NoBroker
   set up "lead push"/CRM integration per account through their sales or account managers). Until then, download leads
   from the portal dashboard and use **Import Leads** (CSV).
4. Webhooks are public endpoints (`/api/hooks/meta`, `/api/hooks/portals/...`): if Cloudflare/WAF rules challenge bots,
   allow these paths. Meta requests are verified by signature; portal requests by the secret in the URL (regenerate it
   any time from the card).

## 5e. Campaigns & automations (optional)
1. `SITE_URL` must be the public **https** address: tracking links, unsubscribe links and provider webhooks are built from it.
2. **E-mail:** set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM` and restart. For bulk mail use
   a sending service (Amazon SES, Zoho ZeptoMail, Brevo…) rather than a mailbox, and publish its SPF and DKIM records for
   your domain; mailbox plans cap daily sends.
3. **WhatsApp:** connect WhatsApp Business in Lead Integrations (add the WhatsApp Business Account ID to list approved
   templates). Templates are created and approved in Meta's WhatsApp Manager.
4. **SMS (MSG91):** register your sender ID (header) and templates on the DLT portal, add them in MSG91, then save the
   MSG91 auth key and sender ID in **Templates & Audiences › Setup** and paste the Delivery Report webhook shown there into
   MSG91 › Settings › Webhook.
5. **AI voice calls (Bland AI):** save the Bland API key (checked on save) and, optionally, the caller number you bought
   in Bland. Call results come back automatically.
6. The app sends queued messages and starts scheduled campaigns once a minute while it runs. If your host can put the
   app to sleep, also run `npm run cron` every 5–15 minutes. To run the job only from cron, set `CAMPAIGN_WORKER=off`.
7. Allow `/api/t/*` and `/api/hooks/msg91/*`, `/api/hooks/bland/*` through any Cloudflare/WAF bot rules.

## 5d. Site visit images
Photos are stored in `<STORAGE_DIR>/site-visit-photos` by default. On Hostinger, set `STORAGE_DIR` to a folder outside
the deployed app (for example `/home/<user>/aarna-storage`) so redeploys don't remove photos, and include it in your
backups. Alternatively set `PHOTO_STORAGE=database` to keep photos in Supabase. Photos are compressed to roughly
0.3–0.6 MB each; check your Supabase plan's database size first. If a proxy limits request size, allow at least 10 MB
for `/api/admin/visit-albums/*/photos`.

## 6. Search engines
The CRM is private. `/robots.txt` disallows everything and every screen sends `X-Robots-Tag: noindex, nofollow`.
There is no sitemap.

## 7. Verify
- `https://aarnainfradevelopers.in/` → the CRM home page with a **Login** button → `/admin/login`; after signing in you land on
  the dashboard (`/admin/dashboard`). Opening `/admin/leads` in a private window goes straight to the sign-in page.
- `/login` → sign-in. `/no-such-page` returns HTTP 404 with a link back to the CRM home.
- Add a project and a unit (Property inventory) and open it in Availability; reserve it, release it; add a lead, a task and a site visit; move the lead on the Pipeline board;
  create a quotation, a booking and a paid instalment, and check it appears in Accounts.
- Add an employee linked to your login, check in and out from My workspace, apply for leave and approve it, prepare
  last month's payroll, approve it and download a payslip PDF.
- `npm test` with `TEST_DATABASE_URL` pointing at a throw-away empty database runs the full API test suite.

## Troubleshooting: admin login says "Requests from this origin are not allowed"
The check recognises the site's own address behind Hostinger's proxy, including the temporary
`*.hostingersite.com` domain. Also set `SITE_URL` to the address you actually use (e-mails use it).

## Troubleshooting: `npm ci` fails with EUSAGE
`npm ci` needs a `package-lock.json`. Use `npm install`, which creates it on first run; commit the generated
`package-lock.json` afterwards to pin exact versions.

## Troubleshooting: the Next.js build fails
Open `aarna-build.log`. Common causes: the Node.js version is below 20.19 (choose 22), the build ran out of memory
(build on your computer and upload `.next/` and `dist-server/` with the project), or `npm install` didn't finish
(re-deploy). Type errors never stop the build (`npm run typecheck` reports them separately).

## Troubleshooting: "503 Service Unavailable — The server is temporarily busy"
The web server is trying to run the Node app, but the app isn't answering. Open
`https://aarnainfradevelopers.in/api/health`:

| What you see | Meaning | Fix |
|---|---|---|
| Nothing loads / still 503 | The app crashed before starting | hPanel › the app › **Runtime logs**; also `aarna-startup-error.log` (project root) and `STORAGE_DIR/logs/aarna-startup.log` (or the system temp folder) |
| `"database": "not_configured"` | `DATABASE_URL` isn't set | Add it in hPanel's environment variables and redeploy |
| `"database": "password_placeholder"` | `[YOUR-PASSWORD]` was left in | Replace it, brackets included, with the real password |
| `"database": "url_invalid"` | Password has `@ # / ? %` or spaces, or the string is cut | Reset the DB password to letters + numbers, copy the string again |
| `"database": "direct_connection"` | `db.xxxx.supabase.co` (IPv6-only) | Use the **Session pooler** string from Supabase › Connect |
| `"database": "pooler_user"` | User is `postgres` instead of `postgres.<ref>` | Copy the Session pooler string exactly |
| `"database": "auth_failed"` / `"wrong_project"` | Wrong password / project | Reset the password in Supabase and copy the string again |
| `"database": "unreachable"` / `"timeout"` | Server can't reach Supabase | Check the project isn't paused; use the Session pooler (port 5432) |
| `"database": "schema_mismatch"` | Tables were made by another script, or only partly | If the Supabase project is only for this CRM: SQL Editor › `drop schema public cascade; create schema public;`, then `/setup` |
| `"database": "tables_missing"` | Supabase project is empty | `npm run db:setup`, open `/setup`, or run `database/aarna_crm.sql` in the SQL Editor |

Every `database` value comes with a `databaseFix` line saying what to change. The same reason code appears in
the error message the app itself shows.
| "Preparing the CRM for the first time" | First start: the app is building itself | Wait 3–5 minutes; the page refreshes on its own |
| "The CRM build failed" | The automatic build hit an error | Read `aarna-build.log` in the app folder (File Manager) and send it to your developer |
| `"appBuild": "missing"` | The Next.js build (`.next/BUILD_ID`) is missing | Build command `npm run build`, or restart the app (it builds itself) |
| `"storage": "not_writable"` | Uploads folder can't be written | Set `STORAGE_DIR` to a folder you own |
| `"status": "ok"` | Everything works | — |

The app listens on whatever the host provides in `PORT` (a port number, or a socket path on LiteSpeed), and it
starts even when the database is misconfigured, so the page above can tell you what's wrong.

## Troubleshooting: "403 Forbidden — Access to this resource on the server is denied!"
That page comes from Hostinger's web server (LiteSpeed), not from this app. It means the domain is being served as
plain files and the Node app isn't answering. Check, in order:
1. **Is the Node app running?** hPanel › your Node.js app should show *Running*. Open its logs: a database error
   (a wrong or missing `DATABASE_URL`, or the password still reading `[YOUR-PASSWORD]`) or `Site build missing`
   (build didn't run) stops it.
2. **Is the domain attached to the Node app**, rather than to the old `public_html`? Remove or rename old files in
   `public_html` (keep a backup).
3. **Was it deployed as a static site?** If hPanel set an output directory or a static/"export" mode, change the app
   to Next.js / Node.js with the settings in step 5a. A static deploy can't run the forms, the dashboard or the API.
4. **Do old `.htaccess` rules remain?** Leftover `Deny`/`Require all denied` rules produce this 403.
   Delete the old `.htaccess` from `public_html`.
5. **File permissions** (static fallback only): folders 755, files 644.

## Updating later
Upload the new project version and redeploy (hPanel) or `git pull && npm install && pm2 reload aarna` (VPS). The build
reruns automatically. If a release changes the database, its notes say so; check the runtime log for
`database schema OK` after the first start.

## Rolling back
Redeploy the previous zip of this CRM. Earlier website + CRM versions (v41 and before) used a different database
layout and can't run on this database; keep their old database if you might need them.
