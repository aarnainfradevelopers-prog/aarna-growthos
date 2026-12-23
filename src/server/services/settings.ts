import { all } from '../core/db.js';

/** CRM settings (company details, numbering, tax defaults). Cached briefly — read on most writes. */
const TTL_MS = 10_000;
type Cache = { at: number; values: Record<string, string> };
const shared = ((globalThis as { __aarnaSettings?: { cache: Cache | null } }).__aarnaSettings ??= { cache: null });

export function invalidate(): void {
  shared.cache = null;
}

export async function allSettings(): Promise<Record<string, string>> {
  if (shared.cache && Date.now() - shared.cache.at < TTL_MS) return shared.cache.values;
  const values: Record<string, string> = {};
  for (const r of await all('SELECT setting_key, value FROM crm_settings')) values[r.setting_key] = r.value ?? '';
  shared.cache = { at: Date.now(), values };
  return values;
}

export const setting = async (key: string, fallback = '') => (await allSettings())[key] || fallback;
