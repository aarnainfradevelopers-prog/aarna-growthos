-- =====================================================================================================================
-- Aarna CRM — UPGRADE an existing database from schema crm-9 to crm-10 (v60: separate OPV Website, OPV AI Realty Tech,
-- Aarna Infra Website, and Justdial lead integrations).
--
-- Only for a database that already holds live data. A NEW database never needs this file: aarna_crm.sql has it all.
-- Coming from crm-6 / crm-7 / crm-8? Run the earlier upgrade scripts in order first, then this file.
--
-- Supabase › SQL Editor › paste this file › Run      or      psql "$DATABASE_URL" -f database/upgrade_crm-9_to_crm-10.sql
-- One transaction: it either all succeeds or nothing changes. Existing records are not modified. Take a backup first.
-- =====================================================================================================================
BEGIN;

DO $$
DECLARE
  v text;
BEGIN
  IF to_regclass('public.crm_meta') IS NULL THEN
    RAISE EXCEPTION 'No Aarna CRM tables found. For a new database run database/aarna_crm.sql instead.';
  END IF;
  SELECT value INTO v FROM crm_meta WHERE meta_key = 'schema_version';
  IF v = 'crm-10' THEN
    RAISE EXCEPTION 'This database is already schema crm-10. Nothing was changed.';
  END IF;
  IF v <> 'crm-9' THEN
    RAISE EXCEPTION 'This upgrade needs schema crm-9; the database is %. Run earlier upgrade scripts first. Nothing was changed.', COALESCE(v, 'unknown');
  END IF;
END $$;

ALTER TABLE integrations DROP CONSTRAINT integrations_channel_check;
ALTER TABLE integrations ADD CONSTRAINT integrations_channel_check CHECK (channel IN (
  'meta','facebook','instagram','whatsapp',
  '99acres','magicbricks','housing','nobroker','squareyards','justdial',
  'opv','opvairealtytech','aarnainfra',
  'google_ads','linkedin','msg91','bland'
));

INSERT INTO integrations (channel)
  VALUES ('justdial'), ('opvairealtytech'), ('aarnainfra')
  ON CONFLICT (channel) DO NOTHING;

INSERT INTO lead_sources (name, sort_order, is_active)
  SELECT v.name, v.sort_order, 1
  FROM (VALUES ('Justdial', 18), ('OPV AI Realty Tech', 19), ('Aarna Infra Website', 20)) AS v(name, sort_order)
  WHERE NOT EXISTS (SELECT 1 FROM lead_sources s WHERE lower(s.name) = lower(v.name));

UPDATE crm_meta SET value = 'crm-10' WHERE meta_key = 'schema_version';

COMMIT;
