import * as Audit from '../core/audit.js';
import { currentUser } from '../core/context.js';
import { all, run } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import * as Settings from '../services/settings.js';

/** CRM settings: company details printed on quotations, document numbering and defaults. */
const RULES: Record<string, (v: string) => string | null> = {
  company_name: (v) => (!v ? 'Enter The Company Name.' : v.length > 120 ? 'Too Long.' : null),
  company_phone: (v) => (v.length > 40 ? 'Too Long.' : null),
  company_email: (v) => (v && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? 'Enter A Valid Email Address.' : null),
  company_address: (v) => (v.length > 300 ? 'Too Long.' : null),
  company_gstin: (v) => (v && !/^[0-9A-Z]{15}$/.test(v) ? 'A GSTIN Has 15 Letters And Digits.' : null),
  currency: (v) => (v !== 'INR' ? 'Only INR Is Supported.' : null),
  quote_prefix: (v) => (!/^[A-Za-z0-9/-]{1,10}$/.test(v) ? 'Use Up To 10 Letters, Digits, / Or -.' : null),
  booking_prefix: (v) => (!/^[A-Za-z0-9/-]{1,10}$/.test(v) ? 'Use Up To 10 Letters, Digits, / Or -.' : null),
  default_tax_rate: (v) => (!/^\d{1,2}(\.\d{1,2})?$/.test(v) ? 'Enter A Percentage, Like 5 Or 18.' : null),
  quote_validity_days: (v) => (!/^\d{1,3}$/.test(v) || Number(v) < 1 ? 'Enter A Number Of Days.' : null),
  reservation_days: (v) => (!/^\d{1,2}$/.test(v) || Number(v) < 1 || Number(v) > 90 ? 'Enter 1 To 90 Days.' : null),
  quote_terms: (v) => (v.length > 1000 ? 'Keep The Terms Under 1000 Characters.' : null),
  partner_prefix: (v) => (!/^[A-Za-z0-9/-]{1,10}$/.test(v) ? 'Use Up To 10 Letters, Digits, / Or -.' : null),
  payout_prefix: (v) => (!/^[A-Za-z0-9/-]{1,10}$/.test(v) ? 'Use Up To 10 Letters, Digits, / Or -.' : null),
  partner_referral_days: (v) => (!/^\d{1,3}$/.test(v) || Number(v) < 1 || Number(v) > 365 ? 'Enter 1 To 365 Days.' : null),
  tds_rate_commission: (v) => (!/^\d{1,2}(\.\d{1,2})?$/.test(v) || Number(v) > 30 ? 'Enter A Percentage From 0 To 30.' : null),
  commission_eligibility: (v) => (!['booked', 'agreement_signed', 'registered'].includes(v) ? 'Choose A Booking Stage.' : null),
};

export async function show() {
  return { settings: await Settings.allSettings() };
}

const hm = (v: string) => (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? 'Use HH:MM, Like 09:30.' : null);
const int = (lo: number, hi: number, msg: string) => (v: string) => (!/^\d+(\.\d+)?$/.test(v) || Number(v) < lo || Number(v) > hi ? msg : null);
/** Office hours, attendance rules and payroll defaults (hr.settings). */
export const HR_RULES: Record<string, (v: string) => string | null> = {
  employee_prefix: (v) => (!/^[A-Za-z0-9/-]{1,10}$/.test(v) ? 'Use Up To 10 Letters, Digits, / Or -.' : null),
  hr_work_start: hm, hr_work_end: hm,
  hr_grace_minutes: int(0, 180, 'Enter 0 to 180 minutes.'),
  hr_full_day_hours: int(1, 16, 'Enter 1 to 16 hours.'),
  hr_half_day_hours: int(0.5, 12, 'Enter 0.5 to 12 hours.'),
  hr_weekly_off: (v) => (!/^([0-6](,[0-6])*)?$/.test(v) ? 'Choose The Weekly Off Days.' : null),
  hr_lates_per_half_day: int(0, 31, 'Enter 0 (no penalty) to 31.'),
  hr_pf_rate: int(0, 20, 'Enter 0 to 20 %.'),
  hr_pf_wage_cap: int(0, 1000000, 'Enter a monthly amount.'),
};

async function saveKeys(input: unknown, rules: Record<string, (v: string) => string | null>) {
  if (!input || typeof input !== 'object') throw HttpError.validation({ settings: 'Send Settings As An Object.' });
  const errors: Record<string, string> = {};
  const changes: Record<string, string> = {};
  for (const [k, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!rules[k]) continue;
    const v = String(raw ?? '').replace(/<[^>]*>/g, '').trim();
    const err = rules[k](v);
    if (err) errors[k] = err;
    else changes[k] = v;
  }
  if (Object.keys(errors).length) throw HttpError.validation(errors);
  const before = Object.fromEntries((await all('SELECT setting_key, value FROM crm_settings')).map((r) => [r.setting_key, r.value]));
  for (const [k, v] of Object.entries(changes)) {
    await run(`INSERT INTO crm_settings (setting_key, value, updated_by) VALUES (:k, :v, :u)
               ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, { k, v, u: currentUser()!.id });
  }
  Settings.invalidate();
  return Audit.diff(before, changes);
}

export async function hrShow() {
  const all_ = await Settings.allSettings();
  return { settings: Object.fromEntries(Object.keys(HR_RULES).map((k) => [k, all_[k] ?? ''])) };
}

export async function hrSave(req: Req) {
  const input = await req.input<Record<string, unknown>>('settings');
  const merged = { ...(await Settings.allSettings()), ...(input && typeof input === 'object' ? input : {}) } as Record<string, unknown>;
  if (Number(merged.hr_half_day_hours) >= Number(merged.hr_full_day_hours)) throw HttpError.validation({ hr_half_day_hours: 'A Half Day Must Be Shorter Than A Full Day.' });
  const changes = await saveKeys(input, HR_RULES);
  await Audit.log('updated', 'settings', null, 'Changed HR Settings', changes);
  return hrShow();
}

export async function save(req: Req) {
  const input = await req.input<unknown>('settings');
  if (!input || typeof input !== 'object') throw HttpError.validation({ settings: 'Send Settings As An Object.' });
  const errors: Record<string, string> = {};
  const changes: Record<string, string> = {};
  for (const [k, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!RULES[k]) continue;
    const v = String(raw ?? '').replace(/<[^>]*>/g, '').trim();
    const err = RULES[k](k === 'company_gstin' ? v.toUpperCase() : v);
    if (err) errors[k] = err;
    else changes[k] = k === 'company_gstin' ? v.toUpperCase() : v;
  }
  if (Object.keys(errors).length) throw HttpError.validation(errors);
  const before = Object.fromEntries((await all('SELECT setting_key, value FROM crm_settings')).map((r) => [r.setting_key, r.value]));
  for (const [k, v] of Object.entries(changes)) {
    await run(`INSERT INTO crm_settings (setting_key, value, updated_by) VALUES (:k, :v, :u)
               ON CONFLICT (setting_key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, { k, v, u: currentUser()!.id });
  }
  Settings.invalidate();
  await Audit.log('updated', 'settings', null, 'Changed CRM Settings', Audit.diff(before, changes));
  return show();
}
