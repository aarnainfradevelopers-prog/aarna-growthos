import * as Audit from '../core/audit.js';
import { currentUser } from '../core/context.js';
import { all, insert, one, run, sqlToMs } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import { notify } from '../core/notifier.js';

/**
 * Unit availability. Every status change — manual, reservation, booking, sale, cancellation or expiry — goes through
 * setStatus(), which updates the unit, appends to property_status_history and writes the audit log. Booking code asks
 * assertBookable() first, so reserved, on-hold, booked and sold units can't be booked without an authorised change.
 */
export const UNIT_STATUSES = ['available', 'reserved', 'booked', 'sold', 'on_hold'] as const;
export type UnitStatus = (typeof UNIT_STATUSES)[number];
export type Source = 'created' | 'manual' | 'reservation' | 'booking' | 'sale' | 'cancellation' | 'expiry';

const STATUS_LABEL: Record<string, string> = { available: 'Available', reserved: 'Reserved', booked: 'Booked', sold: 'Sold', on_hold: 'On Hold' };
const SOURCE_LABEL: Record<Source, string> = {
  created: 'Unit Added', manual: 'Manual Change', reservation: 'Reservation', booking: 'Booking', sale: 'Sale', cancellation: 'Booking Cancelled', expiry: 'Reservation Expired',
};
export const statusLabel = (s: string | null | undefined) => (s ? STATUS_LABEL[s] ?? s : '—');

export interface Reservation { lead_id: number | null; customer_id: number | null; until: string | null }
interface Change {
  source: Source;
  note?: string | null;
  bookingId?: number | null;
  reservation?: Reservation;
  /** Who made the change; defaults to the signed-in user, or "System" outside a request. */
  actor?: { id: number | null; name: string } | null;
}

/** Label used in messages: "Lotus Meadows · A-101". */
export async function unitTitle(id: number): Promise<string> {
  const u = await one('SELECT p.unit_no, pj.name AS project FROM properties p JOIN projects pj ON pj.id = p.project_id WHERE p.id = :id', { id });
  return u ? `${u.project} · ${u.unit_no}` : `unit #${id}`;
}

/** Applies a status change. Returns false when nothing changed. */
export async function setStatus(unitId: number, to: UnitStatus, c: Change): Promise<boolean> {
  const u = await one('SELECT id, status, reserved_lead_id, reserved_customer_id, reserved_until FROM properties WHERE id = :id', { id: unitId });
  if (!u) return false;
  const res = to === 'reserved' ? c.reservation ?? { lead_id: null, customer_id: null, until: null } : { lead_id: null, customer_id: null, until: null };
  const sameReservation = Number(u.reserved_lead_id ?? 0) === Number(res.lead_id ?? 0) && Number(u.reserved_customer_id ?? 0) === Number(res.customer_id ?? 0)
    && String(u.reserved_until ?? '').slice(0, 16) === String(res.until ?? '').replace('T', ' ').slice(0, 16);
  if (u.status === to && sameReservation && !c.note) return false;
  const me = currentUser();
  const actor = c.actor === undefined ? (me ? { id: me.id, name: me.name } : { id: null, name: 'System' }) : c.actor ?? { id: null, name: 'System' };
  const note = c.note ? String(c.note).slice(0, 255) : null;
  await run(
    `UPDATE properties SET status = :s, status_note = :n, status_changed_at = NOW(), status_changed_by = :u,
       reserved_lead_id = :rl, reserved_customer_id = :rc, reserved_until = :ru WHERE id = :id`,
    { s: to, n: note, u: actor.id, rl: res.lead_id, rc: res.customer_id, ru: res.until, id: unitId },
  );
  await insert('property_status_history', {
    property_id: unitId, from_status: u.status, to_status: to, source: c.source, booking_id: c.bookingId ?? null, note, user_id: actor.id,
  });
  const title = await unitTitle(unitId);
  const changes: Record<string, [unknown, unknown]> = { status: [statusLabel(u.status), statusLabel(to)] };
  if (to === 'reserved') changes.reserved_until = [u.reserved_until ?? null, res.until];
  await Audit.log(
    to === 'reserved' && u.status !== 'reserved' ? 'reserved' : u.status === to ? 'updated' : 'status_changed',
    'availability', String(unitId),
    `${title}: ${statusLabel(u.status)} → ${statusLabel(to)} (${SOURCE_LABEL[c.source]})${note ? ` — ${note}` : ''}`,
    changes, actor,
  );
  return true;
}

/** Throws a field error unless the unit can take a new booking for this buyer. */
export async function assertBookable(unitId: number, buyer: { customer_id?: number | null; lead_id?: number | null }): Promise<void> {
  const u = await one(
    `SELECT p.status, p.status_note, p.reserved_until, p.reserved_customer_id, p.reserved_lead_id, c.name AS rc_name, l.name AS rl_name,
        (SELECT b.booking_no FROM bookings b WHERE b.property_id = p.id AND b.deleted_at IS NULL AND b.status <> 'cancelled' LIMIT 1) AS live_booking
     FROM properties p LEFT JOIN customers c ON c.id = p.reserved_customer_id LEFT JOIN leads l ON l.id = p.reserved_lead_id
     WHERE p.id = :id AND p.deleted_at IS NULL`,
    { id: unitId },
  );
  const fail = (msg: string) => {
    throw HttpError.validation({ property_id: msg });
  };
  if (!u) return fail('Choose an existing unit.');
  if (u.live_booking) return fail(`This unit already has booking ${u.live_booking}.`);
  if (u.status === 'available') return;
  if (u.status === 'reserved') {
    const forBuyer = (buyer.customer_id && Number(u.reserved_customer_id) === Number(buyer.customer_id)) || (buyer.lead_id && Number(u.reserved_lead_id) === Number(buyer.lead_id));
    if (forBuyer) return;
    const who = u.rc_name ?? u.rl_name ?? 'Another Buyer';
    return fail(`This unit is reserved for ${who}${u.reserved_until ? ` until ${String(u.reserved_until).slice(0, 16)}` : ''}. A manager must release the reservation in Availability before it can be booked for someone else.`);
  }
  if (u.status === 'on_hold') return fail(`This unit is on hold${u.status_note ? ` (${u.status_note})` : ''}. A manager must make it available in Availability first.`);
  return fail(`This unit is ${statusLabel(u.status).toLowerCase()} and can't be booked again.`);
}

/** Releases reservations whose time has passed. Runs on every availability read and from the cron job. */
export async function expireReservations(): Promise<number> {
  const due = await all(`SELECT id, assigned_to, status_changed_by FROM properties WHERE status = 'reserved' AND deleted_at IS NULL AND reserved_until IS NOT NULL AND reserved_until < NOW()`);
  for (const u of due) {
    await setStatus(Number(u.id), 'available', { source: 'expiry', note: 'Reservation Expired', actor: null });
    const to = [u.assigned_to, u.status_changed_by].filter(Boolean).map(Number);
    if (to.length) await notify(to, 'reservation_expired', `Reservation Expired: ${await unitTitle(Number(u.id))}`, 'The Unit Is Available Again.', `/admin/availability?unit=${u.id}`);
  }
  return due.length;
}

/** Latest change time + unit count: lets screens poll cheaply and refresh only when something changed. */
export async function version(): Promise<string> {
  // Ids only ever increase, so any status change, edit or assignment (all audited) changes the stamp.
  const v = await one(`SELECT (SELECT MAX(id) FROM property_status_history) AS h,
      (SELECT MAX(id) FROM audit_logs WHERE module IN ('availability', 'properties', 'bookings')) AS a,
      (SELECT COUNT(*) FROM properties WHERE deleted_at IS NULL) AS n`);
  return `${v?.h ?? 0}.${v?.a ?? 0}.${v?.n ?? 0}`;
}

export const isFuture = (s: string) => sqlToMs(s.replace('T', ' ')) > Date.now();
