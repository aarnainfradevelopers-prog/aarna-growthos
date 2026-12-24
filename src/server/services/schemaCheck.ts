import { getPool } from '../core/db.js';

/**
 * The whole database comes from one file, database/aarna_crm.sql (no migrations). This only confirms at start-up
 * and after setup that the connected database was made from that file's version, and says plainly what to do if
 * it was not. It never changes the database.
 */
export const SCHEMA_VERSION = 'crm-10';

/** Earlier versions that can be upgraded in place, keeping all data: the files to run, in order. */
export const UPGRADES: Record<string, string[]> = {
  'crm-6': ['database/upgrade_crm-6_to_crm-7.sql', 'database/upgrade_crm-7_to_crm-8.sql', 'database/upgrade_crm-8_to_crm-9.sql', 'database/upgrade_crm-9_to_crm-10.sql'],
  'crm-7': ['database/upgrade_crm-7_to_crm-8.sql', 'database/upgrade_crm-8_to_crm-9.sql', 'database/upgrade_crm-9_to_crm-10.sql'],
  'crm-8': ['database/upgrade_crm-8_to_crm-9.sql', 'database/upgrade_crm-9_to_crm-10.sql'],
  'crm-9': ['database/upgrade_crm-9_to_crm-10.sql'],
};

/** What to do about a database made by another version. */
export function upgradeHint(found: string | null | undefined): string {
  const files = found ? UPGRADES[found] : undefined;
  if (files)
    return `Run ${files.join(', then ')} once (Supabase › SQL Editor, or psql). It keeps all existing data.`;
  return 'Back up anything you need, then run database/drop_all.sql and database/aarna_crm.sql (Supabase › SQL Editor), or point DATABASE_URL at a new empty database and open /setup.';
}

const shared = ((globalThis as { __aarnaSchema?: { done: Promise<void> | null } }).__aarnaSchema ??= { done: null });

async function check(): Promise<void> {
  const marker = await getPool().query("SELECT to_regclass('public.crm_meta') IS NOT NULL AS present");
  if (!marker.rows[0]?.present) return; // empty database: /setup or npm run db:setup loads database/aarna_crm.sql
  const v = (await getPool().query("SELECT value FROM crm_meta WHERE meta_key = 'schema_version'")).rows[0]?.value;
  if (v !== SCHEMA_VERSION) {
    throw new Error(
      `the database is schema version ${v ?? 'unknown'}, but this version of the CRM needs ${SCHEMA_VERSION}. ${upgradeHint(v)}`,
    );
  }
}

/** Checks once per process; start-up and setup share the result. */
export function checkSchema(): Promise<void> {
  shared.done ??= check().catch((e) => {
    shared.done = null;
    throw e;
  });
  return shared.done;
}
