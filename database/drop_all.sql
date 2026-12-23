-- =====================================================================================================================
-- Aarna CRM — DROP EVERYTHING (schema version crm-1 … crm-9).
--
-- ⚠  PERMANENT. Deletes every Aarna CRM table and all of its data — leads, customers, bookings, payments, accounts,
--    employees, attendance, payroll, users, settings, integrations, site visit image records — plus the CRM's three
--    helper functions. There is no undo. Take a backup first (Supabase › Database › Backups, or pg_dump).
--
-- What it removes:  the 54 CRM tables (with their indexes, constraints, triggers, identity sequences and RLS policies)
--                   and the functions ist_now(), ist_today(), set_updated_at(). Tables left by older versions are
--                   removed too. Nothing else in the database is touched.
-- Safety:           runs in one transaction; refuses to run unless this is an Aarna CRM database (crm_meta app =
--                   'aarna-crm'); uses no CASCADE, so if anything of yours depends on a CRM table, the whole script
--                   stops and nothing is dropped.
-- Not removed:      site visit photo FILES stored on the server disk (<STORAGE_DIR>/site-visit-photos) — delete that
--                   folder separately. Photos stored with PHOTO_STORAGE=database are removed with their table.
--
-- Afterwards, to start again: run database/aarna_crm.sql.
-- Supabase › SQL Editor › paste this file › Run      or      psql "$DATABASE_URL" -f database/drop_all.sql
-- =====================================================================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.crm_meta') IS NULL THEN
    RAISE EXCEPTION 'No Aarna CRM tables found in this database (crm_meta is missing) — nothing to drop. Check you are connected to the right database.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.crm_meta WHERE meta_key = 'app' AND value = 'aarna-crm') THEN
    RAISE EXCEPTION 'This does not look like an Aarna CRM database (crm_meta has no app = aarna-crm). Nothing was dropped.';
  END IF;
  RAISE NOTICE 'Dropping Aarna CRM (schema %) …', (SELECT value FROM public.crm_meta WHERE meta_key = 'schema_version');
END $$;

-- teams ↔ users reference each other: break that loop first.
ALTER TABLE IF EXISTS public.teams DROP CONSTRAINT IF EXISTS fk_teams_leader;

-- 1. Records that nothing else points to (logs, links, line items, history)
DROP TABLE IF EXISTS public.attendance;
DROP TABLE IF EXISTS public.attendance_corrections;
DROP TABLE IF EXISTS public.audit_logs;
DROP TABLE IF EXISTS public.crm_meta;
DROP TABLE IF EXISTS public.crm_settings;
DROP TABLE IF EXISTS public.holidays;
DROP TABLE IF EXISTS public.integrations;
DROP TABLE IF EXISTS public.lead_activities;
DROP TABLE IF EXISTS public.lead_duplicate_dismissals;
DROP TABLE IF EXISTS public.lead_inbox;
DROP TABLE IF EXISTS public.campaign_recipients;
DROP TABLE IF EXISTS public.automation_runs;
DROP TABLE IF EXISTS public.campaigns;
DROP TABLE IF EXISTS public.automations;
DROP TABLE IF EXISTS public.campaign_templates;
DROP TABLE IF EXISTS public.campaign_audiences;
DROP TABLE IF EXISTS public.contact_optouts;
DROP TABLE IF EXISTS public.ledger_entries;
DROP TABLE IF EXISTS public.partner_commissions;
DROP TABLE IF EXISTS public.notifications;
DROP TABLE IF EXISTS public.pricing_items;
DROP TABLE IF EXISTS public.property_status_history;
DROP TABLE IF EXISTS public.quotation_items;
DROP TABLE IF EXISTS public.rate_limits;
DROP TABLE IF EXISTS public.role_permissions;
DROP TABLE IF EXISTS public.sales_targets;
DROP TABLE IF EXISTS public.tasks;
DROP TABLE IF EXISTS public.user_sessions;
DROP TABLE IF EXISTS public.visit_photo_blobs;
DROP TABLE IF EXISTS public.visit_photos;

-- 2. Leave, payments, commission payouts, payslips, permissions, site visit uploads
DROP TABLE IF EXISTS public.partner_payouts;
DROP TABLE IF EXISTS public.leave_requests;
DROP TABLE IF EXISTS public.payments;
DROP TABLE IF EXISTS public.payroll_items;
DROP TABLE IF EXISTS public.permissions;
DROP TABLE IF EXISTS public.visit_albums;

-- 3. Bookings, leave types, payroll runs, salary structures, site visits
DROP TABLE IF EXISTS public.bookings;
DROP TABLE IF EXISTS public.leave_types;
DROP TABLE IF EXISTS public.payroll_runs;
DROP TABLE IF EXISTS public.salary_structures;
DROP TABLE IF EXISTS public.site_visits;

-- 4. Employees, quotations
DROP TABLE IF EXISTS public.employees;
DROP TABLE IF EXISTS public.quotations;

-- 5. Departments, units, leads
DROP TABLE IF EXISTS public.departments;
DROP TABLE IF EXISTS public.properties;
DROP TABLE IF EXISTS public.leads;

-- 6. Customers, pipeline stages, projects, lead sources
DROP TABLE IF EXISTS public.customers;
DROP TABLE IF EXISTS public.pipeline_stages;
DROP TABLE IF EXISTS public.projects;
DROP TABLE IF EXISTS public.lead_sources;
DROP TABLE IF EXISTS public.channel_partners;

-- 7. Users, roles, teams
DROP TABLE IF EXISTS public.users;
DROP TABLE IF EXISTS public.roles;
DROP TABLE IF EXISTS public.teams;

-- 8. Helper functions (used by column defaults and triggers of the tables above)
DROP FUNCTION IF EXISTS public.set_updated_at();
DROP FUNCTION IF EXISTS public.ist_today();
DROP FUNCTION IF EXISTS public.ist_now();

DO $$
DECLARE left_over text;
BEGIN
  SELECT string_agg(t, ', ') INTO left_over FROM unnest(ARRAY['crm_meta','users','roles','leads','customers','projects','properties','bookings','employees','payroll_runs','integrations','visit_albums','channel_partners']) AS t
   WHERE to_regclass('public.' || t) IS NOT NULL;
  IF left_over IS NOT NULL THEN
    RAISE EXCEPTION 'Some CRM tables are still present (%). Nothing was dropped.', left_over;
  END IF;
  RAISE NOTICE 'Aarna CRM removed. To start again run database/aarna_crm.sql.';
END $$;

COMMIT;
