-- =====================================================================================================================
-- Aarna CRM — UPGRADE an existing database from schema crm-7 to crm-8 (v58: OPV website, Square Yards, Google Ads and
-- LinkedIn lead integrations, and campaign attribution on leads).
--
-- Only for a database that already holds live data. A NEW database never needs this file: aarna_crm.sql has it all.
-- Coming from v55/v56 (crm-6)? Run upgrade_crm-6_to_crm-7.sql first, then this file.
--
-- Supabase › SQL Editor › paste this file › Run      or      psql "$DATABASE_URL" -f database/upgrade_crm-7_to_crm-8.sql
-- One transaction: it either all succeeds or nothing changes. Existing records are not modified. Take a backup first.
-- =====================================================================================================================
BEGIN;

DO $$
BEGIN
  IF to_regclass('public.crm_meta') IS NULL THEN
    RAISE EXCEPTION 'No Aarna CRM tables found. For a new database run database/aarna_crm.sql instead.';
  END IF;
  IF (SELECT value FROM crm_meta WHERE meta_key = 'schema_version') = 'crm-6' THEN
    RAISE EXCEPTION 'This database is crm-6. Run database/upgrade_crm-6_to_crm-7.sql first, then this file. Nothing was changed.';
  END IF;
  IF (SELECT value FROM crm_meta WHERE meta_key = 'schema_version') <> 'crm-7' THEN
    RAISE EXCEPTION 'This upgrade needs schema crm-7; the database is %. Nothing was changed.', (SELECT value FROM crm_meta WHERE meta_key = 'schema_version');
  END IF;
END $$;

ALTER TABLE integrations DROP CONSTRAINT integrations_channel_check;
ALTER TABLE integrations ADD CONSTRAINT integrations_channel_check CHECK (channel IN ('meta','facebook','instagram','whatsapp','99acres','magicbricks','housing','nobroker','squareyards','opv','google_ads','linkedin'));
INSERT INTO integrations (channel) VALUES ('squareyards'), ('opv'), ('google_ads'), ('linkedin') ON CONFLICT (channel) DO NOTHING;

ALTER TABLE leads
  ADD COLUMN utm_source   varchar(120),
  ADD COLUMN utm_medium   varchar(120),
  ADD COLUMN utm_campaign varchar(160),
  ADD COLUMN click_id     varchar(255);
CREATE INDEX idx_leads_campaign ON leads (utm_campaign) WHERE utm_campaign IS NOT NULL AND deleted_at IS NULL;

INSERT INTO lead_sources (name, sort_order, is_active)
  SELECT v.name, v.sort_order, 1 FROM (VALUES ('Square Yards', 15), ('LinkedIn', 16), ('OPV Website', 17)) AS v(name, sort_order)
  WHERE NOT EXISTS (SELECT 1 FROM lead_sources s WHERE lower(s.name) = lower(v.name));

-- Channel partner commission may now be up to 40% of the agreement value (was 20%).
ALTER TABLE channel_partners DROP CONSTRAINT IF EXISTS channel_partners_commission_rate_check;
ALTER TABLE channel_partners ADD CONSTRAINT channel_partners_commission_rate_check CHECK (commission_rate >= 0 AND commission_rate <= 40);

UPDATE permissions SET label = 'Manage Lead Integrations (Social, Google Ads, LinkedIn, Portals, Website)' WHERE slug = 'integrations.manage';

UPDATE crm_meta SET value = 'crm-8' WHERE meta_key = 'schema_version';

COMMIT;
