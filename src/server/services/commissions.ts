import { all, insert, one, run, value } from '../core/db.js';
import * as Settings from './settings.js';

/**
 * Channel partner commissions, kept in step with bookings.
 *
 *   level 0  the referring partner: agreement value × the partner's commission rate
 *   level 1–3  each partner above them in the hierarchy: agreement value × that partner's override rate (when > 0)
 *
 * Rows are only (re)calculated while they are still "pending". Once approved or paid they are frozen, so a later change
 * to a rate or a booking never rewrites money that Accounts has already signed off. A cancelled booking cancels its
 * pending and approved commissions; a commission that was already paid stays paid and is flagged for recovery.
 */

export const BOOKING_STAGES = ['booked', 'agreement_signed', 'registered'] as const;
export const MAX_OVERRIDE_LEVELS = 3;

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Reasons this module writes itself; a commission cancelled by a person (any other note) is never revived. */
const AUTO_NOTES = ['Booking Cancelled.', 'Booking Deleted.', 'Partner Removed From Booking.', 'Partner Changed On Booking.'];

/** The booking status from which a commission may be approved (Settings › commission_eligibility). */
export async function eligibleFrom(): Promise<(typeof BOOKING_STAGES)[number]> {
  const v = await Settings.setting('commission_eligibility', 'agreement_signed');
  return (BOOKING_STAGES as readonly string[]).includes(v) ? (v as (typeof BOOKING_STAGES)[number]) : 'agreement_signed';
}

/** True when a booking in `status` has reached the stage at which commissions can be approved. */
export async function isEligible(status: string): Promise<boolean> {
  const need = BOOKING_STAGES.indexOf(await eligibleFrom());
  const at = BOOKING_STAGES.indexOf(status as (typeof BOOKING_STAGES)[number]);
  return at >= 0 && at >= need;
}

/** The partner and the approved partners above them, nearest first (stops at a loop or after MAX_OVERRIDE_LEVELS). */
export async function upline(partnerId: number): Promise<{ id: number; level: number; rate: number }[]> {
  const out: { id: number; level: number; rate: number }[] = [];
  const seen = new Set<number>([partnerId]);
  let cur = await one('SELECT parent_id FROM channel_partners WHERE id = :id', { id: partnerId });
  let level = 1;
  while (cur?.parent_id && level <= MAX_OVERRIDE_LEVELS) {
    const pid = Number(cur.parent_id);
    if (seen.has(pid)) break;
    seen.add(pid);
    const p = await one('SELECT id, parent_id, status, override_rate, deleted_at FROM channel_partners WHERE id = :id', { id: pid });
    if (!p) break;
    if (p.status === 'approved' && !p.deleted_at && Number(p.override_rate) > 0) out.push({ id: pid, level, rate: Number(p.override_rate) });
    cur = p;
    level += 1;
  }
  return out;
}

/** Re-derives a booking's commissions. Call after any change to the booking (or after deleting it). */
export async function syncBooking(bookingId: number): Promise<void> {
  const b = await one('SELECT id, partner_id, agreement_value, status, deleted_at FROM bookings WHERE id = :id', { id: bookingId });
  const live = b && !b.deleted_at && b.status !== 'cancelled';

  if (!live || !b.partner_id) {
    // No booking, cancelled, or the partner was removed from it.
    const why = !b || b.deleted_at ? 'Booking Deleted.' : b.status === 'cancelled' ? 'Booking Cancelled.' : 'Partner Removed From Booking.';
    await run(`UPDATE partner_commissions SET status = 'cancelled', notes = :why WHERE booking_id = :b AND status IN ('pending','approved')`, { b: bookingId, why });
    await run(`UPDATE partner_commissions SET notes = :why WHERE booking_id = :b AND status = 'paid'`, { b: bookingId, why: `${why} Already Paid — Recover Or Adjust.` });
    return;
  }

  const partner = await one('SELECT id, status, commission_rate FROM channel_partners WHERE id = :id AND deleted_at IS NULL', { id: b.partner_id });
  // A suspended (or rejected) partner keeps what was already calculated but earns nothing new until re-approved.
  if (partner && partner.status !== 'approved') return;
  const base = Number(b.agreement_value);
  const wanted: { partner_id: number; level: number; rate: number; source: number | null }[] = [];
  if (partner) {
    wanted.push({ partner_id: Number(partner.id), level: 0, rate: Number(partner.commission_rate), source: null });
    for (const u of await upline(Number(partner.id))) wanted.push({ partner_id: u.id, level: u.level, rate: u.rate, source: Number(partner.id) });
  }

  const existing = await all('SELECT id, partner_id, level, status, notes FROM partner_commissions WHERE booking_id = :b', { b: bookingId });
  const key = (p: number, l: number) => `${p}:${l}`;
  const wantedKeys = new Set(wanted.map((w) => key(w.partner_id, w.level)));

  for (const w of wanted) {
    const amount = round2((base * w.rate) / 100);
    const row = existing.find((e) => Number(e.partner_id) === w.partner_id && Number(e.level) === w.level);
    if (!row) {
      await insert('partner_commissions', { partner_id: w.partner_id, booking_id: bookingId, level: w.level, source_partner_id: w.source, base_amount: base, rate: w.rate, amount });
    } else if (row.status === 'pending' || (row.status === 'cancelled' && AUTO_NOTES.includes(String(row.notes ?? '')))) {
      // A cancelled row comes back to life if the booking is live again with the same partner.
      await run(`UPDATE partner_commissions SET base_amount = :base, rate = :rate, amount = :amount, source_partner_id = :src, status = 'pending', notes = NULL,
          approved_by = NULL, approved_at = NULL WHERE id = :id`, { id: row.id, base, rate: w.rate, amount, src: w.source });
    }
  }
  for (const e of existing) {
    if (wantedKeys.has(key(Number(e.partner_id), Number(e.level)))) continue;
    if (e.status === 'pending' || e.status === 'approved') await run(`UPDATE partner_commissions SET status = 'cancelled', notes = 'Partner Changed On Booking.' WHERE id = :id`, { id: e.id });
  }
}

/** Re-derives every live booking referred by a partner (or by anyone below them) — after a rate or tree change. */
export async function syncPartner(partnerId: number): Promise<void> {
  const ids = new Set<number>([partnerId]);
  // Partners below this one (their overrides depend on this partner's rate and place in the tree).
  let frontier = [partnerId];
  for (let depth = 0; depth < MAX_OVERRIDE_LEVELS && frontier.length; depth++) {
    const kids = await all('SELECT id FROM channel_partners WHERE parent_id = ANY(:ids::int[]) AND deleted_at IS NULL', { ids: `{${frontier.join(',')}}` });
    frontier = kids.map((k) => Number(k.id)).filter((k) => !ids.has(k));
    frontier.forEach((k) => ids.add(k));
  }
  const bookings = await all(`SELECT id FROM bookings WHERE partner_id = ANY(:ids::int[]) AND deleted_at IS NULL`, { ids: `{${[...ids].join(',')}}` });
  for (const b of bookings) await syncBooking(Number(b.id));
}

/** Partner totals: earned (not cancelled), approved and unpaid, paid, pending. */
export async function totals(partnerId: number) {
  const r = await one(`SELECT
      COALESCE(SUM(amount) FILTER (WHERE status <> 'cancelled'), 0) AS earned,
      COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0) AS pending,
      COALESCE(SUM(amount) FILTER (WHERE status = 'approved'), 0) AS approved,
      COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) AS paid
    FROM partner_commissions WHERE partner_id = :id`, { id: partnerId });
  return { earned: Number(r?.earned ?? 0), pending: Number(r?.pending ?? 0), approved: Number(r?.approved ?? 0), paid: Number(r?.paid ?? 0) };
}

/** Would making `parentId` the parent of `partnerId` create a loop? */
export async function wouldLoop(partnerId: number, parentId: number): Promise<boolean> {
  if (partnerId === parentId) return true;
  let cur: number | null = parentId;
  const seen = new Set<number>();
  while (cur) {
    if (cur === partnerId) return true;
    if (seen.has(cur)) return true;
    seen.add(cur);
    cur = Number((await value('SELECT parent_id FROM channel_partners WHERE id = :id', { id: cur })) ?? 0) || null;
  }
  return false;
}
