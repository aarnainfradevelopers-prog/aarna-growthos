import * as Audit from '../core/audit.js';
import { currentUser } from '../core/context.js';
import { all, one, run, value, type Params } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import { notify } from '../core/notifier.js';
import * as V from '../core/validator.js';
import { present, query, requireRef } from '../crud/engine.js';
import { leadActivity, properties } from '../crud/resources.js';
import { expireReservations, isFuture, setStatus, statusLabel, unitTitle, version as availabilityVersion } from '../services/availability.js';
import * as Settings from '../services/settings.js';

/**
 * Availability (Inventory & Deals). Reads use the same filters as the units list; writes need availability.manage and
 * go through services/availability.ts, so every change is in the status history and the audit log.
 */
const MAX_ITEMS = 3000;
const STATUSES = ['available', 'reserved', 'booked', 'sold', 'on_hold'] as const;
const n = (v: unknown) => Number(v ?? 0);

/** The same request with one filter switched off (summary tiles count every status inside the other filters). */
function without(req: Req, key: string): Req {
  const r = Object.create(req) as Req;
  r.query = ((k: string, f?: string) => (k === key ? '' : req.query(k, f))) as Req['query'];
  return r;
}

const whereSql = (w: string[]) => (w.length ? ` WHERE ${w.join(' AND ')}` : '');

/** GET /admin/availability — summary, per-project counts and the filtered units (for the layout and the table). */
export async function index(req: Req) {
  await expireReservations();
  const all_ = query(req, properties);
  const rows = await all(`${properties.select}${whereSql(all_.where)} ORDER BY ${all_.order} LIMIT ${MAX_ITEMS + 1}`, all_.params);
  const s = query(without(req, 'status'), properties);
  const base = `SELECT t.id, t.status, t.base_price, t.project_id, p.name AS project_name, t.reserved_until FROM properties t JOIN projects p ON p.id = t.project_id${whereSql(s.where)}`;
  const counts = await all(`SELECT x.status, COUNT(*) AS c, COALESCE(SUM(x.base_price), 0) AS v FROM (${base}) x GROUP BY x.status`, s.params);
  const perProject = await all(`SELECT x.project_id, x.project_name, x.status, COUNT(*) AS c FROM (${base}) x GROUP BY 1, 2, 3 ORDER BY 2`, s.params);
  const expiring = await value(`SELECT COUNT(*) FROM (${base}) x WHERE x.status = 'reserved' AND x.reserved_until < NOW() + INTERVAL '48 hours'`, s.params);
  const summary: Record<string, number> = { total: 0, available_value: 0, expiring_soon: n(expiring) };
  for (const st of STATUSES) summary[st] = 0;
  for (const c of counts) {
    summary[c.status] = n(c.c);
    summary.total += n(c.c);
    if (c.status === 'available') summary.available_value = n(c.v);
  }
  const projects = new Map<number, Record<string, unknown>>();
  for (const r of perProject) {
    const id = n(r.project_id);
    const p: Record<string, unknown> = projects.get(id) ?? { id, name: r.project_name, total: 0, ...Object.fromEntries(STATUSES.map((x) => [x, 0])) };
    p[r.status] = n(r.c);
    p.total = n(p.total) + n(r.c);
    projects.set(id, p);
  }
  return {
    summary, projects: [...projects.values()],
    items: rows.slice(0, MAX_ITEMS).map((r) => present(properties, r)), truncated: rows.length > MAX_ITEMS,
    version: await availabilityVersion(),
  };
}

/** GET /admin/availability/version — cheap check the screens poll to stay live. */
export async function version() {
  await expireReservations();
  return { version: await availabilityVersion() };
}

async function findUnit(id: number) {
  const row = await one(`${properties.select} WHERE t.id = :__id AND t.deleted_at IS NULL AND p.deleted_at IS NULL`, { __id: id } as Params);
  if (!row) throw HttpError.notFound('Unit');
  return row;
}

/** GET /admin/availability/{id} — unit, reservation, booking and status history. */
export async function show(req: Req) {
  await expireReservations();
  const id = Number(req.params.id);
  const row = await findUnit(id);
  const history = await all(`SELECT h.id, h.from_status, h.to_status, h.source, h.note, h.created_at, h.booking_id, u.name AS user_name, b.booking_no
      FROM property_status_history h LEFT JOIN users u ON u.id = h.user_id LEFT JOIN bookings b ON b.id = h.booking_id
      WHERE h.property_id = :id ORDER BY h.created_at DESC, h.id DESC LIMIT 100`, { id });
  return { item: present(properties, row), history: history.map((h) => ({ ...h, id: n(h.id), booking_id: h.booking_id === null ? null : n(h.booking_id) })) };
}

/** POST /admin/availability/{id}/status — {status: available | on_hold, note}. Releases a reservation, or puts a unit on hold. */
export async function changeStatus(req: Req) {
  const id = Number(req.params.id);
  const d = V.check(await req.json(), { status: 'required|in:available,on_hold', note: 'string:255' });
  const u = await findUnit(id);
  if (u.booking_id) throw new HttpError(422, `This Unit Has Booking ${u.booking_no}. Cancel the booking in Sales & Bookings to release it.`, {}, 'booked');
  if (u.status === d.status) return { ok: true, item: present(properties, await findUnit(id)) };
  if (d.status === 'on_hold' && !d.note) throw HttpError.validation({ note: 'Say Why The Unit Is On Hold.' });
  const note = d.note ?? (u.status === 'reserved' ? 'Reservation Released' : null);
  await setStatus(id, d.status, { source: 'manual', note });
  if (u.status === 'reserved' && u.reserved_lead_id) await leadActivity(Number(u.reserved_lead_id), 'system', `Reservation Of ${await unitTitle(id)} Released${d.note ? `: ${d.note}` : ''}.`, currentUser()!.id);
  return { ok: true, item: present(properties, await findUnit(id)) };
}

/** POST /admin/availability/{id}/reserve — {lead_id?, customer_id?, reserved_until?, note?}. */
export async function reserve(req: Req) {
  const id = Number(req.params.id);
  const d = V.check(await req.json(), { lead_id: 'int', customer_id: 'int', reserved_until: 'datetime', note: 'string:255' });
  if (!d.lead_id && !d.customer_id) throw HttpError.validation({ lead_id: 'Choose The Lead Or Customer The Unit Is Reserved For.' });
  if (d.lead_id) await requireRef('lead_id', 'leads', d.lead_id, 'lead');
  if (d.customer_id) await requireRef('customer_id', 'customers', d.customer_id, 'customer');
  const u = await findUnit(id);
  if (u.booking_id) throw new HttpError(422, `This Unit Already Has Booking ${u.booking_no}.`, {}, 'booked');
  if (u.status === 'on_hold') throw HttpError.validation({ status: 'This unit is on hold. Make it available first, then reserve it.' });
  if (!['available', 'reserved'].includes(u.status)) throw HttpError.validation({ status: `A ${statusLabel(u.status).toLowerCase()} unit can't be reserved.` });
  let until = d.reserved_until as string | undefined;
  if (until) {
    if (!isFuture(until)) throw HttpError.validation({ reserved_until: 'Choose A Time In The Future.' });
  } else {
    const days = Math.min(90, Math.max(1, Number(await Settings.setting('reservation_days', '7')) || 7));
    until = String(await value(`SELECT to_char(NOW() + (:d || ' days')::interval, 'YYYY-MM-DD HH24:MI:SS')`, { d: days }));
  }
  if (Number(await value(`SELECT EXTRACT(EPOCH FROM (:u::timestamp - NOW())) / 86400`, { u: until })) > 180) throw HttpError.validation({ reserved_until: 'Reservations Can Last Up To 180 Days.' });
  await setStatus(id, 'reserved', { source: 'reservation', note: d.note ?? null, reservation: { lead_id: d.lead_id ?? null, customer_id: d.customer_id ?? null, until } });
  const title = await unitTitle(id);
  if (d.lead_id) await leadActivity(Number(d.lead_id), 'system', `${title} Reserved Until ${until.slice(0, 16)}.`, currentUser()!.id);
  if (u.assigned_to) await notify(Number(u.assigned_to), 'unit_reserved', `Unit Reserved: ${title}`, `Until ${until.slice(0, 16)} · By ${currentUser()!.name}`, `/admin/availability?unit=${id}`, { exclude: currentUser()!.id });
  return { ok: true, item: present(properties, await findUnit(id)) };
}

/** POST /admin/availability/{id}/assign — {assigned_to: user id | null}: the sales executive responsible for the unit. */
export async function assign(req: Req) {
  const id = Number(req.params.id);
  const d = V.check(await req.json(), { assigned_to: 'int' });
  const u = await findUnit(id);
  let name: string | null = null;
  if (d.assigned_to) {
    name = (await value<string>('SELECT name FROM users WHERE id = :id AND is_active = 1 AND deleted_at IS NULL', { id: d.assigned_to })) ?? null;
    if (!name) throw HttpError.validation({ assigned_to: 'Choose An Active User.' });
  }
  if (Number(u.assigned_to ?? 0) === Number(d.assigned_to ?? 0)) return { ok: true, item: present(properties, u) };
  await run('UPDATE properties SET assigned_to = :a WHERE id = :id', { a: d.assigned_to ?? null, id });
  const title = await unitTitle(id);
  await Audit.log('assigned', 'availability', String(id), `${title}: sales executive ${u.assigned_name ?? 'none'} → ${name ?? 'none'}`, { assigned_to: [u.assigned_name ?? null, name] });
  if (d.assigned_to) await notify(Number(d.assigned_to), 'unit_assigned', `Unit Assigned To You: ${title}`, `By ${currentUser()!.name}`, `/admin/availability?unit=${id}`, { exclude: currentUser()!.id });
  return { ok: true, item: present(properties, await findUnit(id)) };
}

/** POST /admin/availability/bulk — {ids: number[], status: available | on_hold, note}. Units with a booking are skipped. */
export async function bulk(req: Req) {
  const body = await req.json();
  const d = V.check(body, { status: 'required|in:available,on_hold', note: 'string:255' });
  if (d.status === 'on_hold' && !d.note) throw HttpError.validation({ note: 'Say Why The Units Are On Hold.' });
  const ids = Array.isArray(body.ids) ? [...new Set((body.ids as unknown[]).map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 500) : [];
  if (!ids.length) throw HttpError.validation({ ids: 'Select At Least One Unit.' });
  let changed = 0;
  const skipped: string[] = [];
  for (const id of ids) {
    const u = await one(`${properties.select} WHERE t.id = :__id AND t.deleted_at IS NULL`, { __id: id } as Params);
    if (!u) continue;
    if (u.booking_id || ['booked', 'sold'].includes(u.status)) {
      skipped.push(String(u.unit_no));
      continue;
    }
    if (await setStatus(id, d.status, { source: 'manual', note: d.note ?? (u.status === 'reserved' ? 'Reservation Released' : null) })) changed++;
  }
  return { ok: true, changed, skipped };
}
