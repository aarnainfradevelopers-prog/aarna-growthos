# Aarna CRM

A standalone real-estate sales CRM: one **Next.js** app with its own API and its own **PostgreSQL** database
(Supabase or any Postgres 14+). It has no public website and no dependency on any other system's data: `/` is the CRM
home page with a **Login** button, and every CRM screen is under `/admin/…`.

## Modules
| Module | Address | What it does |
|---|---|---|
| Dashboard | `/admin/dashboard` | KPIs with period comparison; today's follow-ups, upcoming visits, payments due and channel partners first; sales pipeline, bookings vs collections, inventory alerts, sources, top performers, recent leads and activity. Empty widgets stay compact and offer the next step (Add Follow-Up, Schedule Visit, Add First Lead, Create Project, Register Partner) |
| Lead management | `/admin/leads`, `/admin/leads/{id}` | Leads de-duplicated by phone; search, 6 filters, date range, sorting, CSV/Excel export, bulk assign; detail page with stage stepper, activity log, tasks, visits, quotations, convert to customer |
| Site visit images | `/admin/visit-images` (tab next to Site Visits) | Upload site visit photos from a phone (camera or gallery) or computer (choose or drag & drop): project, visit date, optional customer, employee filled in automatically, description, up to 30 photos per upload. Photos are compressed on the device before upload. Gallery with filters (project, employee, date range, search), album view and a full-screen viewer (swipe / arrow keys, download). Owners edit or delete their uploads; managers and admins manage all; management views all |
| Lead integrations | `/admin/integrations` | Facebook & Instagram Lead Ads and WhatsApp Business (your own Meta app); **Google Ads lead forms** (Search, YouTube, Demand Gen) by webhook with the form key — Google's "Send test data" marks it Connected without creating a lead; **LinkedIn Lead Gen Forms** pulled every 15 minutes from the Lead Sync API (token renews itself with a refresh token); separate connections for **OPV Website** (`openplotsandvillas.com`), **OPV AI Realty Tech** (`opvairealtytech.com`) and **Aarna Infra Website** (`aarnainfradevelopers.in`), each posting enquiries from its server and able to read a private feed of available units (prices optional); 99acres, MagicBricks, Housing.com, NoBroker, **Square Yards** and **Justdial** through private push URLs; CSV import; a central **Lead Inbox**; **Duplicates** review and merge. Every lead keeps its campaign (UTM source / medium / campaign and click id) for the **Leads By Campaign** report. Status is evidence-based — see below |
| Email campaigns | `/admin/campaigns/email`, `/admin/campaign/{id}` | Bulk e-mail to a saved audience through your SMTP server: personalised subject and text ({{first_name}}, {{project}}…), tracked opens and link clicks, one-click unsubscribe (List-Unsubscribe header too), send now, schedule or repeat, pause / resume / cancel, test send, per-recipient status |
| WhatsApp campaigns | `/admin/campaigns/whatsapp` | Meta-approved WhatsApp template messages from your WhatsApp Business number (same Cloud API connection as Lead Integrations), placeholders filled from lead fields, real sent / delivered / read / replied receipts from the webhook; a "STOP" reply opts the person out |
| Bulk SMS campaigns | `/admin/campaigns/sms` | DLT-approved SMS through **MSG91** (Flow API): template ID, sender ID, variables mapped to lead fields; delivery reports from MSG91's webhook |
| AI voice call campaigns | `/admin/campaigns/voice` | An AI caller from **Bland AI** phones each person with your script or pathway (5 calls a minute by default); answered / no answer / voicemail, call length, summary, transcript and recording come back and are logged on the lead |
| Campaign analytics | `/admin/campaign-analytics` | Messages and calls per channel and per day, delivery, open / read, click / reply / answer rates, opt-outs, best response, and site visits and bookings by campaign recipients within 60 days; workflow results |
| Automation workflows | `/admin/automations`, `/admin/automations/{id}` | When a lead arrives, moves to a stage, has a visit scheduled or completed, books, or goes quiet for N days (optionally only for some projects, sources or channels): wait, send a template on any channel, create a task, notify the owner or managers, move stage, assign. Each lead runs once per event; stops when the lead is won or lost unless told otherwise; history per lead |
| Scheduled campaigns | `/admin/scheduled-campaigns` | Every campaign waiting to go out across all channels, in time order, including daily / weekly / monthly repeats |
| Templates & audiences | `/admin/campaign-library` | Message templates per channel (approved WhatsApp templates picked from your account), saved audiences of leads or customers with a live count and sample, opt-out list, and provider setup (SMTP status, WhatsApp status, MSG91 key and delivery-report URL, Bland AI key) |
| Lead pipeline | `/admin/pipeline` | Kanban of your stages (drag and drop or "Move to"), lost reasons, budget and weighted value per stage |
| Property inventory | `/admin/inventory` | Projects and units/plots: name, type, block, floor, facing, size, price, location, sales executive |
| Availability | `/admin/availability` | Live status of every unit — Available, Reserved, Booked, Sold, On hold. Summary tiles, visual layout (project → block → unit tiles) and table view; filters by project, status, type, price range, size range, sales executive; reserve / hold / release / assign with a status history per unit; bulk hold or release; CSV/Excel |
| Sales & bookings | `/admin/bookings`, `/admin/bookings/{id}` | Bookings with automatic numbering, payment schedule, "mark paid", cancellation (releases the unit) |
| Site visits | `/admin/visits` | Scheduling, who accompanies, status, outcome, feedback |
| Tasks & follow-ups | `/admin/tasks` | Calls, meetings, follow-ups linked to leads/customers/bookings; overdue / today / upcoming |
| Customer management | `/admin/customers`, `/admin/customers/{id}` | Buyers, KYC (PAN), relationship manager, bookings, linked leads |
| Pricing & quotations | `/admin/quotations` (+ `/new`, `/{id}`, `/{id}/edit`) | Price components (fixed, per area, %), quotation editor with live totals, printable quotation, booking from an accepted quotation |
| Channel partners | `/admin/partners`, `/admin/partners/{id}`, `/admin/partner-hierarchy`, `/admin/partner-referrals` | Staff register brokers and firms (auto partner ID, e.g. CP-2026-0001; one per phone); KYC verification (PAN or RERA) and approval / rejection / suspension with reasons; reporting tree with sub-partners; referrals by tagging an approved partner on a lead, protected for a set number of days; per-partner referrals, bookings and earnings. Bank details visible only to finance roles |
| Commissions & payouts | `/admin/commissions` | Commission ledger calculated from bookings: the referring partner's rate plus override for up to 3 partners above them. Recalculated while pending, frozen once approved; approval only after the booking reaches the stage set in Settings; payouts with TDS post an expense to Accounts; a payout can be reversed |
| Accounts | `/admin/accounts` | Ledger of income and expenses; paid instalments post automatically; income, expenses, net, receivables |
| Reports & analytics | `/admin/reports` | Leads by source, pipeline, sales by project, sales by salesperson, income & expenses, inventory, site visits, tasks — CSV/Excel |
| Team management | `/admin/team` | Teams, monthly targets, performance leaderboard with target achievement |
| User roles & permissions | `/admin/users`, `/admin/roles` | Users (role, team, activate, unlock, reset password); roles with a per-module permission matrix |
| My workspace | `/admin/me` | For every employee with a login: check in / check out, today's hours, own attendance calendar, correction requests, leave balance and applications, PDF payslips; shows approvals waiting |
| Employee management | `/admin/employees`, `/admin/employees/{id}` | Employee profiles with auto IDs (EMP-0001), departments, designations, reporting manager, joining/exit dates, linked login (role-based access), bank/PAN/UAN (payroll roles only), salary structures with effective dates |
| Attendance management | `/admin/attendance` | Who's in today, monthly register (employees × days), full log with manual entries, late arrivals, working hours, correction requests (approve/reject), holidays |
| Leave management | `/admin/leave` | Applications, approval workflow (HR or the reporting manager), cancellations, balances per employee; approved leave is written into attendance |
| Payroll & salary | `/admin/payroll`, `/admin/payroll/{id}` | Monthly run: draft → approved → paid; attendance-based pay, allowances, deductions, one-time adjustments, hold/release, payments (posted to Accounts), payslip ZIP |
| Payslips & reports | `/admin/payslips` | All payslips with PDF download; monthly payroll report, attendance summary and employee salary history (CSV/Excel) |
| Notifications | `/admin/notifications` + header bell | Assignments, overdue tasks, overdue payments, new bookings; read/unread, delete |
| Audit logs | `/admin/audit-logs` | Every sign-in, create, update, delete, assign and export, with field-level changes |
| Settings | `/admin/settings` | Company details for quotations, numbering prefixes, default tax and validity, pipeline stages, lead sources |

Every module has create / edit / delete (with confirmation), search, filters and permission checks on the server.
Deletes are soft (records disappear from lists and reports but relationships stay intact); deletes that would break
data are refused with a message (e.g. a unit with an active booking, a customer with bookings).

## Business rules
- New leads start in the first open stage; moving to a *lost* stage needs a reason; a booking moves its lead to *won*.
- **Availability** changes only through one path (`src/server/services/availability.ts`), which writes the unit's status
  history and the audit log: booking → *booked*, registration → *sold*, cancellation or deletion → *available*,
  reservation → *reserved* (for a lead and/or customer, until a date; released automatically when it ends),
  manager actions → *on hold* (with a reason) or *available*.
- A unit can be booked only when it is *available*, or *reserved for the same customer/lead* (the reservation converts).
  Reserved-for-someone-else, on-hold, booked and sold units are refused until a manager with `availability.manage`
  changes them; a database unique index also prevents two live bookings on one unit. The inventory form can't change
  status. Screens poll a version stamp every 10 seconds and refresh when anything changed.
- Marking an instalment paid creates its income entry in Accounts (and updates/removes it if the payment changes).
- Quotation totals are always computed on the server: subtotal − discount + tax.
- Booking and quotation numbers: `BK-2026-0001`, `QT-2026-0001` (prefixes in Settings).
- Sales roles without the *view all* permission see only records assigned to or created by them.

### Employee & payroll rules
- **Attendance:** check-in after *work start + grace* is late. Worked hours ≥ full day (8 h) = present, ≥ half day (4 h) =
  half day, less = absent. A day with a check-in but no check-out stays "missing check-out" (counted as loss of pay) until
  a correction is approved. Working days with no record are absent; weekly offs (Sunday by default) and holidays are paid.
- **Leave:** 12 paid leaves a year, **credited 1 per month** for each month of employment. A month's credit can be used only
  for leave in that month; unused credit **lapses at month end (no carry-forward)**. Requests beyond the balance are
  refused with a message to use unpaid leave. Pending requests count against the balance. Weekly offs and holidays inside
  a range aren't counted; half days are 0.5. Approval (by `leave.approve` or the reporting manager, never one's own) writes
  the days into attendance; cancelling removes them. Leave types and credits are configurable (Settings › HR & payroll).
- **Payroll:** LOP days = absent + unpaid leave + missing check-outs + ½ day for every N late arrivals (N = 3, configurable).
  Paid days = days employed in the month − LOP. Each component = monthly amount × paid days ÷ calendar days. PF = 12 % of
  earned basic up to the ₹15,000 wage ceiling (when the structure has PF); professional tax, TDS and fixed deductions
  from the structure; one-time bonus / incentive / arrears / advance / other per payslip. Net pay never goes below zero.
- **Workflow:** prepare (draft, recalculate any time) → approve (`payroll.approve`; payslips become visible to employees,
  attendance and leave for that month are **locked**) → record payments (`payroll.manage`; each paid payslip posts a
  "Salaries" expense to Accounts, read-only there) → paid. Reopening is possible only before any payment.
- **Payslip PDFs** are generated by the app itself (`src/server/services/pdf.ts`, no extra packages): company details,
  employee and bank (masked), attendance, earnings, deductions, net pay in figures and words.

## Lead integrations
Every enquiry from outside the CRM goes through one path (`src/server/services/leadIntake.ts`): normalise the phone
(+91 when 10 digits) → look for the same person → create or update → log it in the Lead Inbox → notify.

| Channel | How leads arrive | What you configure (Lead Integrations) |
|---|---|---|
| Meta app (shared) | — | App ID, App Secret (verifies every webhook's `X-Hub-Signature-256`), Graph API version. The CRM generates the webhook **Verify Token**; paste it and the callback URL `https://<site>/api/hooks/meta` into Meta › Webhooks |
| Facebook Lead Ads | Page `leadgen` webhook → the CRM fetches the answers from the Graph API; plus a pull of the Page's lead forms every 15 minutes (and "Sync Now" / "Fetch Last 30 Days") so nothing is missed | Page ID + Page access token (a System User token doesn't expire); **Subscribe Page** calls `POST /{page}/subscribed_apps?subscribed_fields=leadgen` |
| Instagram Lead Ads | Delivered by Meta through the Facebook Page linked to the Instagram professional account (`platform = ig`) | Switch it on; **Check Connection** shows the linked Instagram account |
| WhatsApp Business | `messages` webhook of the WhatsApp Cloud API: a new number becomes a lead; later messages go on that lead's timeline (one enquiry per day) | Phone Number ID, WhatsApp Business Account ID, access token; **Subscribe Account** |
| Google Ads lead forms | Google posts each submission (Search, YouTube, Demand Gen lead form assets) to `https://<site>/api/hooks/google-ads/<secret>` with the form's **key**; a wrong key is rejected. Campaign id → name, `gclid`, form and ad group are kept on the lead | Switch on, copy the webhook URL and key into the lead form's Webhook integration in Google Ads, click **Send test data** (marks it Connected; never creates a lead). Optionally name campaign ids so leads and reports show readable names |
| LinkedIn Lead Gen Forms | Pulled every 15 minutes (and **Sync Now** / **Fetch Last 30 Days**) from the Lead Sync API (`/rest/leadFormResponses`, owner = your sponsored ad account); form questions and campaign names are read from LinkedIn | Ad Account ID, an access token with `r_marketing_leadgen_automation` (a LinkedIn app with the Lead Sync API product), optionally the refresh token + client ID + client secret so it renews itself; the LinkedIn-Version header (YYYYMM) |
| OPV Website (`openplotsandvillas.com`), OPV AI Realty Tech (`opvairealtytech.com`), Aarna Infra Website (`aarnainfradevelopers.in`) | Each website has its **own separate** channel. Its **server** posts each enquiry form (JSON or form data, with `utm_*` and `gclid`) to `https://<site>/api/hooks/web/<channel>/<secret>`. Browsers on other sites are refused, so the address stays private. Optional **listings feed** `https://<site>/api/feeds/<channel>/<secret>/listings`: JSON of active/upcoming projects and their available units (prices only if allowed) | Switch on each website's card in **Lead Integrations**, save its Push URL in that website's server env var (`AARNA_CRM_PUSH_URL`), and POST server-side (test first with `?dry_run=1`); tick **Publish Available Units** (and **Include Prices**) for the feed |
| 99acres, MagicBricks, Housing.com, NoBroker, Square Yards, Justdial | The portal or directory pushes each enquiry (JSON, form data or query string) to a private URL `https://<site>/api/hooks/portals/<portal>/<secret>`; or download leads and use **Import Leads** (CSV) | Switch on, copy the push URL to the portal/directory account manager (Justdial also supports GET query-string pushes). Common field names including Justdial's `brancharea`/`category`/`leadid` are recognised; check with **Test Mapping** (nothing is saved) |

**Genuine status only.** "Connected" appears only after the provider's own API accepted the saved credentials
(Graph API page / phone-number lookup, LinkedIn ad account lookup) or the provider called the CRM itself (Meta's webhook
verification, Google's "Send test data"); portals and the website show "Receiving Leads" only after
a real enquiry was processed, and "Waiting For First Lead" before that. Any rejected call (bad signature, expired token,
unreadable enquiry) turns the card to "Needs Attention" with the reason and notifies integration managers (at most every
6 hours). There is no test data and no simulated connection.

**Duplicate detection.** (1) The provider's lead ID is remembered, so a re-delivered webhook, a scheduled pull or a
re-imported file never creates the lead twice. (2) The same 10-digit mobile (any formatting) or the same e-mail adds the
enquiry to the existing lead — timeline entry, enquiry count +1, the owner is notified (a lost lead "enquired again" is
flagged). (3) A known customer gets a new lead linked to the customer record. (4) **Duplicates** lists leads sharing a
number, e-mail, or name + city (e.g. typed in twice) to merge — timeline, tasks, visits, quotations, bookings and
reservations move to the kept lead — or to mark as different people.

**Campaign attribution.** Leads carry `utm_source`, `utm_medium`, `utm_campaign` and the click id (gclid / fbclid /
li_fat_id) — from website UTM tags, Google Ads and LinkedIn campaigns, or typed on the lead. The first campaign is
kept when the same person enquires again. Reports › **Leads By Campaign** shows leads, bookings, conversion and booking
value per campaign.

**Assignment.** Per channel: nobody (managers assign; they're notified), one person, or round robin across active
users who can edit leads (optionally one team). An optional default project applies when the enquiry names none of
your projects.

Permissions: `integrations.manage` (set up channels, import, retry) and `leads.merge` (duplicates). The Lead Inbox needs
`leads.view_all`. Secrets are write-only (never sent to the browser); set `INTEGRATIONS_KEY` to also encrypt them in the
database.

## Campaigns & automations
- **Providers:** e-mail uses the SMTP settings in the server environment (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
  `SMTP_PASSWORD`, `MAIL_FROM`); WhatsApp uses the Lead Integrations › WhatsApp connection; SMS uses MSG91 and AI calls use
  Bland AI, whose keys are saved under Templates & Audiences › Setup (write-only, sealed like integration secrets). A
  channel that isn't set up says so; campaigns can be prepared but not sent. Nothing is ever shown as sent or delivered
  unless the provider accepted or reported it.
- **Sending:** starting a campaign fixes its recipients from the audience at that moment (people without the needed
  address and opted-out contacts are skipped and listed). A background job sends at the campaign's speed (default 60 a
  minute, 5 calls a minute) and starts scheduled campaigns at their time (India time). A provider-wide error (bad key,
  no balance) pauses the campaign with the reason instead of failing everyone. Run `npm run cron` as well if the app
  can sleep; `CAMPAIGN_WORKER=off` turns the in-app job off.
- **Tracking:** opens, clicks and unsubscribes use signed links (`/api/t/...`); WhatsApp receipts come through the Meta
  webhook; MSG91 and Bland call private webhook addresses with a secret token. Every message is also logged as an
  activity on the lead.
- **Compliance:** every e-mail carries an unsubscribe link; WhatsApp "STOP" replies opt out; SMS must use DLT-registered
  templates and headers; check TRAI / DND rules before calling. The opt-out list applies to campaigns and workflows.
- **Access:** `campaigns.view` (see campaigns and analytics), `campaigns.manage` (templates, audiences, drafts, setup),
  `campaigns.send` (send, schedule, pause, cancel), `automations.manage` (workflows). Starting roles: Marketing
  Executive, Sales Manager, Admin and Super Admin have all four; Management can view.

## Site visit images
- **Access:** `visit_photos.upload` lets a user upload and see, edit or delete only their own uploads. `visit_photos.view_all`
  lets a user see everyone's. `visit_photos.manage` lets a user edit and delete anyone's. Starting roles:
  - **Marketing Executive** (new) and Sales Executive: upload.
  - **Management** (new): view all, plus dashboard and reports.
  - Sales Manager, Admin and Super Admin: everything.
- **Compression:** the browser resizes each photo to at most 2048 px on the longest side, re-encodes it as WebP (or JPEG
  where the browser can't write WebP) and makes a 480 px thumbnail. Re-encoding also removes EXIF data such as the GPS
  position. A typical 4–8 MB phone photo uploads as about 250–600 KB. If the optional `sharp` package is installed on the
  server (it's in optionalDependencies), the server re-encodes again, so even uploads that skip the browser step are
  resized and stripped of metadata.
- **Storage:** images are never put in `public/`. They are stored privately under `<STORAGE_DIR>/site-visit-photos/`
  (default), or in the database with `PHOTO_STORAGE=database`. They are served only through
  `/api/admin/visit-photos/{id}/{thumb|full}`, after the same permission check as the upload. The server identifies the
  file type from its bytes, not its name: only JPEG, PNG and WebP are accepted.
- **Limits:** 8 MB per image after compression, 30 photos per upload, 400 photos per user per hour.

## Screen sizes and loading

- **Phones (< 768px):** top bar, bottom bar with the four most-used modules and a "More" menu.
- **Tablets (768–1023px):** a slim icon rail on the left with every module (hover or long-press shows its name), the full labelled menu behind the ☰ button, and no bottom bar covering content. Filters line up in an even grid and dashboard cards pair up without empty half-rows.
- **Laptops and desktops (≥ 1024px):** the full labelled sidebar, grouped into Sales CRM, Projects & Sales, Channel Partners, Finance, Marketing, Campaigns & Automations, Workforce and Insights & Admin. Groups fold away (remembered per browser); the group of the open screen is always expanded.
- **Loading:** a branded splash while the session is checked, a thin maroon-to-gold progress bar at the top on every screen change, and a branded spinner while a module loads.

## Roles (starting set — edit freely in Roles & permissions)
| Role | Access |
|---|---|
| Super Admin | Everything, always (cannot be edited) |
| Admin | Everything except editing Super Admins (includes updating availability) |
| Sales Manager | All leads, pipeline, visits, tasks, customers, quotations, bookings, reports, teams; updates availability; campaigns and workflows |
| Sales Executive | Own leads, visits and tasks; customers; quotations; view bookings and inventory |
| Accountant | Bookings and payments, accounts, reports; employee directory, payroll preparation and payments (not approval) |
| HR Manager | Employees, attendance, leave approvals, salary structures and payroll preparation, HR settings (not approval) |
| Marketing Executive | Lead integrations and inbox, site visit photos, campaigns (create, send, schedule), templates, audiences and workflows |
| Management | View-only: dashboard, reports, site visit photos and campaign analytics |
| Every employee with a login | My workspace: own attendance, leave and payslips (no permission needed) |

## Database
One file creates the whole database: run `database/aarna_crm.sql` once on a **new, empty** database (Supabase › SQL
Editor, `npm run db:setup`, or the `/setup` page). There are no migrations and no demo data.

| File | What it holds |
|---|---|
| `database/aarna_crm.sql` | **The complete database** (schema version `crm-10`), in one transaction. Part 1 is the structure: 54 tables, indexes, constraints, the IST time functions, `updated_at` triggers and Row Level Security on every table. Part 2 is the starting configuration: 78 permissions, 8 roles (Super Admin, Admin, Sales Manager, Sales Executive, Accountant, HR Manager, Marketing Executive, Management) and what each may do, 21 lead sources (including Justdial, OPV Website, OPV AI Realty Tech, Aarna Infra Website), 8 pipeline stages, default settings, leave types and the 17 integration channels (switched off). No users and no business records |
| `database/upgrade_crm-9_to_crm-10.sql` | **Only for a database already running `crm-9` with live data.** Adds separate **OPV AI Realty Tech** (`opvairealtytech`), **Aarna Infra Website** (`aarnainfra`), and **Justdial** (`justdial`) integration channels and lead sources while keeping `opv` (`openplotsandvillas.com`) and every existing record intact |
| `database/upgrade_crm-8_to_crm-9.sql` | **Only for a database already running v58 with live data.** Adds Campaigns & Automations (7 tables, 4 permissions, MSG91 and Bland AI provider rows), keeping every record |
| `database/upgrade_crm-7_to_crm-8.sql` | **Only for a database already running v57 with live data** (then run the crm-8 → crm-9 file). Adds the Google Ads, LinkedIn, OPV website and Square Yards channels and campaign attribution on leads, keeping every record |
| `database/upgrade_crm-6_to_crm-7.sql` | **Only for a database already running v55/v56 with live data** (run it first, then the crm-7 → crm-8 and crm-8 → crm-9 files). Adds Channel Partners & Commissions (3 tables, 4 columns, 9 permissions, 5 settings) in one transaction and keeps every existing record. Run it once; a new database never needs it |
| `database/drop_all.sql` | Removes **everything** (all 54 tables and their data, plus the 3 helper functions) so you can start again. Permanent: back up first. Refuses to run on a database that isn't an Aarna CRM; drops nothing if one of your own objects depends on a CRM table. Photo files on the server disk are not touched |

At start-up the app checks that the database was made from this version of `aarna_crm.sql` (`crm-10`). A database
created by an older version is not changed: the runtime log and `/api/health` say so. A `crm-9` database is upgraded in place with `upgrade_crm-9_to_crm-10.sql`; a `crm-8` database (v58) runs `upgrade_crm-8_to_crm-9.sql` first; a `crm-7` one (v57) runs `upgrade_crm-7_to_crm-8.sql` first; a `crm-6` one (v55/v56) starts with `upgrade_crm-6_to_crm-7.sql`; anything older needs `drop_all.sql`, then `aarna_crm.sql`.

Main relationships:
`projects 1─n properties`, `leads n─1 pipeline_stages / lead_sources / projects / users`, `lead_activities n─1 leads`,
`customers 1─n bookings n─1 properties`, `channel_partners 1─n channel_partners` (hierarchy), `leads / bookings n─1 channel_partners`,
`partner_commissions n─1 bookings / channel_partners / partner_payouts`, `campaigns n─1 campaign_templates / campaign_audiences`, `campaign_recipients n─1 campaigns / automation_runs / leads / customers`, `automation_runs n─1 automations / leads`, `partner_payouts 1─1 ledger_entries`, `bookings 1─n payments 1─1 ledger_entries`, `quotations 1─n quotation_items`,
`site_visits` and `tasks` link to leads, customers, projects/units and bookings; `users n─1 roles / teams`;
`role_permissions` joins roles and permissions; `notifications` and `audit_logs` record activity.

## Repository layout
```
src/app/                Next.js routes: / (home), /admin/login, /admin/* (modules), /api/* (API), /setup
src/admin/              CRM screens: pages/, crm/ (generic list + form engine), ui/ (layout, kit, charts)
src/server/             API: routes.ts, crud/ (resource definitions + CRUD engine), controllers/, core/, services/, bin/
database/               aarna_crm.sql (the complete database), drop_all.sql
test/integration.test.mjs   end-to-end API tests against a real PostgreSQL database
```

## Run
```bash
npm install                 # installs and builds
npm run db:setup            # empty database only
npm run create-admin
npm start                   # or: npm run dev
npm run cron                # optional, every 1–15 min: reminders, clean-up, scheduled campaigns + workflow steps
TEST_DATABASE_URL=postgresql://…/empty_test_db npm test
```

### Local Development (HTTP + PostgreSQL)
1. Copy `.env.example` to `.env` and configure local HTTP settings (never commit `.env`):
   ```env
   NODE_ENV=development
   SITE_URL=http://localhost:3003
   EXTRA_ORIGINS=http://localhost:3003,http://127.0.0.1:3003
   DATABASE_URL=postgresql://<user>:<password>@127.0.0.1:5435/aarna_crm
   DATABASE_SSL=disable
   TRUST_PROXY=false
   SESSION_COOKIE_SECURE=false
   ```
2. Start a PostgreSQL 15+ database, install packages (`npm install`), load the schema (`npm run db:setup` or `database/aarna_crm.sql`), and create your first admin (`npm run create-admin` or `ADMIN_EMAIL` / `ADMIN_PASSWORD`).
3. Start the dev server: `npx next dev -p 3003 -H 127.0.0.1` and open `http://localhost:3003/admin/login`.

### Connecting Websites & Justdial
1. Deploy this CRM on a public **HTTPS** domain and set `SITE_URL` to that URL.
2. Open **Lead Integrations** (`/admin/integrations`). Each source has its own separate card, Push URL, and lead source:
   - **OPV Website** (`openplotsandvillas.com`): `/api/hooks/web/opv/<secret>`
   - **OPV AI Realty Tech** (`opvairealtytech.com`): `/api/hooks/web/opvairealtytech/<secret>`
   - **Aarna Infra Website** (`aarnainfradevelopers.in`): `/api/hooks/web/aarnainfra/<secret>`
   - **Justdial**: `/api/hooks/portals/justdial/<secret>` (supports GET query string, POST form data, and JSON)
3. For each website, store its Push URL **only on that website's backend** as `AARNA_CRM_PUSH_URL` (never in client-side JS or Git), and `POST` enquiries server-to-server as JSON or form data (fields: `name`, `phone`, `email`, `city`, `project`, `property_type`, `budget`, `message`, `external_id`, `utm_source`, `utm_medium`, `utm_campaign`, `gclid`).
4. Test with `?dry_run=1` first to verify payload mapping without saving a test lead. Repeat enquiries with the same phone/email automatically deduplicate onto the existing lead's timeline.
5. *(Optional)* Enable **Publish Available Units** on any website card to generate its private **Listings Feed URL** (`/api/feeds/<channel>/<feed_token>/listings`).

> Note: When running `npm test` with the optional `sharp` package installed, real image buffers are required for the site visit image upload test because `sharp` validates and re-encodes uploads to WebP.

## Admin accounts
Create the first administrator in any one of these ways (no default password exists anywhere):
1. **`/setup`** on a fresh install (one-time code from the runtime log), or
2. **`npm run create-admin`**, or
3. **`ADMIN_EMAIL` / `ADMIN_PASSWORD`** in the hosting panel (optional `ADMIN_NAME`, `ADMIN_ROLE`). The password needs
   at least 12 characters, both letters and numbers, and must not contain the part of the email before `@`
   (`Admin@123` is too short). The account is created at start-up, or at the first sign-in attempt if the tables were
   loaded after the app started (for example `aarna_crm.sql` run later in the Supabase SQL Editor). Sign in with that
   email and password; if it wasn't created, the sign-in page says why. Remove `ADMIN_PASSWORD` afterwards.

If you load `database/aarna_crm.sql` yourself in the Supabase SQL Editor, check that it finishes with **Success**: it
runs as one transaction, so any error means nothing was created. If the database already has CRM tables it stops at
once with *"This database already contains Aarna CRM tables"*: back up what you need, run `drop_all.sql`, then run
`aarna_crm.sql` again. With no administrator yet, the sign-in page explains how to create one.

More staff are added in **Users**. `/setup` closes permanently once an administrator exists.

## Sign-in and sessions
`/admin/login` (alias `/login`) → `/admin/dashboard`. `src/middleware.ts` sends any `/admin/…` request without a session
cookie to sign-in; every API call verifies the session and the route's permission. HttpOnly `__Host-` cookie, idle and
absolute timeouts, CSRF token on every write, lockout after 5 failed sign-ins. See **SECURITY.md** and **DEPLOYMENT.md**.
