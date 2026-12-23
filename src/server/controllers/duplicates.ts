import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser } from '../core/context.js';
import { all, insert, one, run, transaction, value } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import { displayPhone, normalizePhone } from '../core/phone.js';
import { findMatch } from '../services/leadIntake.js';

/**
 * Duplicate leads: the same person entered twice (same 10-digit number in another format, same e-mail, or the same
 * name and city). Repeat enquiries from integrations never create duplicates in the first place (see leadIntake);
 * this screen catches the rest and merges them.
 */
const LEAD_COLS = `l.id, l.name, l.phone, l.email, l.city, l.created_at, l.last_activity_at, l.enquiry_count, l.origin_channel, l.assigned_to, l.customer_id,
  st.name AS stage_name, st.kind AS stage_kind, st.color AS stage_color, s.name AS source_name, u.name AS assigned_name, p.name AS project_name,
  (SELECT COUNT(*) FROM lead_activities a WHERE a.lead_id = l.id) AS activities`;
const LEAD_JOINS = `JOIN pipeline_stages st ON st.id = l.stage_id LEFT JOIN lead_sources s ON s.id = l.source_id LEFT JOIN users u ON u.id = l.assigned_to LEFT JOIN projects p ON p.id = l.project_id`;

const presentLead = (r: Record<string, any>) => ({ ...r, id: Number(r.id), enquiry_count: Number(r.enquiry_count ?? 1), activities: Number(r.activities ?? 0), phone_display: displayPhone(r.phone) });

export async function index() {
  const pairs = await all(`
    WITH live AS (SELECT id, phone, lower(email) AS email, lower(regexp_replace(trim(name), '\\s+', ' ', 'g')) AS nm, lower(trim(city)) AS city FROM leads WHERE deleted_at IS NULL)
    SELECT a.id AS a, b.id AS b,
      CASE WHEN right(a.phone, 10) = right(b.phone, 10) THEN 'phone' WHEN a.email IS NOT NULL AND a.email = b.email THEN 'email' ELSE 'name' END AS reason
    FROM live a JOIN live b ON a.id < b.id AND (
      right(a.phone, 10) = right(b.phone, 10) OR (a.email IS NOT NULL AND a.email <> '' AND a.email = b.email)
      OR (length(a.nm) >= 5 AND a.nm = b.nm AND a.city IS NOT NULL AND a.city = b.city))
    WHERE NOT EXISTS (SELECT 1 FROM lead_duplicate_dismissals d WHERE d.lead_a = a.id AND d.lead_b = b.id)
    ORDER BY b.id DESC LIMIT 200`);
  if (!pairs.length) return { groups: [], total: 0 };
  const ids = [...new Set(pairs.flatMap((p) => [Number(p.a), Number(p.b)]))];
  const leads = new Map((await all(`SELECT ${LEAD_COLS} FROM leads l ${LEAD_JOINS} WHERE l.id IN (${ids.join(',')})`)).map((r) => [Number(r.id), presentLead(r)]));
  return {
    total: pairs.length,
    groups: pairs.map((p) => ({ reason: p.reason, leads: [leads.get(Number(p.a)), leads.get(Number(p.b))].filter(Boolean) })),
  };
}

/** Used by the lead form: who already has this phone or e-mail? */
export async function check(req: Req) {
  const phone = req.query('phone') ? normalizePhone(req.query('phone')) : null;
  const email = req.query('email').toLowerCase() || null;
  const exclude = Number(req.query('exclude') || 0);
  if (!phone && !email) return { match: null };
  const m = await findMatch(phone, email, exclude);
  if (!m) return { match: null };
  const visible = m.kind === 'customer' ? can(currentUser()!, 'customers.view') : can(currentUser()!, 'leads.view_all') || Number(m.row.assigned_to) === currentUser()!.id || Number(m.row.created_by) === currentUser()!.id;
  return { match: { kind: m.kind, by: m.by, id: visible ? m.id : null, name: visible ? m.row.name : null, assigned_to_me: Number(m.row.assigned_to) === currentUser()!.id } };
}

export async function dismiss(req: Req) {
  const b = await req.json();
  const [x, y] = [Number(b.a), Number(b.b)].sort((p, q) => p - q);
  if (!x || !y || x === y) throw HttpError.validation({ a: 'Choose Two Leads.' });
  await run('INSERT INTO lead_duplicate_dismissals (lead_a, lead_b, dismissed_by) VALUES (:a, :b, :u) ON CONFLICT DO NOTHING', { a: x, b: y, u: currentUser()!.id });
  await Audit.log('updated', 'leads', `${x},${y}`, `Marked Leads #${x} And #${y} As Not Duplicates`);
  return { ok: true };
}

/**
 * Merges `merge_id` into `keep_id`: timeline, tasks, visits, quotations, bookings, reservations and received enquiries
 * move to the kept lead; its empty fields are filled from the other one; the other lead is deleted (soft).
 */
export async function merge(req: Req) {
  const b = await req.json();
  const keepId = Number(b.keep_id);
  const mergeId = Number(b.merge_id);
  if (!keepId || !mergeId || keepId === mergeId) throw HttpError.validation({ keep_id: 'Choose The Lead To Keep And The One To Merge Into It.' });
  const user = currentUser()!;
  const result = await transaction(async () => {
    const rows = await all(`SELECT l.*, st.kind AS stage_kind, st.sort_order AS stage_order FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id
        WHERE l.id IN (:a, :b) AND l.deleted_at IS NULL FOR UPDATE OF l`, { a: keepId, b: mergeId });
    const keep = rows.find((r) => Number(r.id) === keepId);
    const other = rows.find((r) => Number(r.id) === mergeId);
    if (!keep || !other) throw HttpError.notFound('Lead');
    for (const [t, col] of [['lead_activities', 'lead_id'], ['tasks', 'lead_id'], ['site_visits', 'lead_id'], ['quotations', 'lead_id'], ['bookings', 'lead_id'], ['lead_inbox', 'lead_id'], ['properties', 'reserved_lead_id']] as const) {
      await run(`UPDATE ${t} SET ${col} = :k WHERE ${col} = :m`, { k: keepId, m: mergeId });
    }
    await run('DELETE FROM lead_duplicate_dismissals WHERE lead_a = :m OR lead_b = :m', { m: mergeId });
    // The furthest-along stage wins: a booked lead stays booked; an open lead beats a lost one.
    const rank = (r: Record<string, any>) => (r.stage_kind === 'won' ? 1000 : r.stage_kind === 'open' ? Number(r.stage_order) : -1);
    const fill: Record<string, unknown> = {};
    for (const k of ['email', 'city', 'project_id', 'property_type', 'budget_min', 'budget_max', 'assigned_to', 'customer_id', 'expected_close_date', 'source_id', 'origin_channel', 'origin_ref', 'origin_detail']) {
      if ((keep[k] === null || keep[k] === '') && other[k] !== null && other[k] !== '') fill[k] = other[k];
    }
    if (fill.budget_min !== undefined || fill.budget_max !== undefined) {
      const mn = (fill.budget_min ?? keep.budget_min) as number | null;
      const mx = (fill.budget_max ?? keep.budget_max) as number | null;
      if (mn !== null && mx !== null && Number(mx) < Number(mn)) delete fill.budget_min, delete fill.budget_max;
    }
    if (rank(other) > rank(keep)) {
      fill.stage_id = other.stage_id;
      if (other.stage_kind !== 'lost') fill.lost_reason = null;
    }
    const notes = [keep.notes, other.notes && other.notes !== keep.notes ? `— From merged lead ${other.name} —\n${other.notes}` : null].filter(Boolean).join('\n\n');
    await run(`UPDATE leads SET ${Object.keys(fill).map((k) => `${k} = :f_${k}`).concat(['notes = :notes', 'enquiry_count = enquiry_count + :ec',
      'last_enquiry_at = GREATEST(last_enquiry_at, CAST(:le AS timestamp))', 'last_activity_at = NOW()', 'updated_at = NOW()']).join(', ')} WHERE id = :id`,
    { ...Object.fromEntries(Object.entries(fill).map(([k, v]) => [`f_${k}`, v])), notes: notes || null, ec: Number(other.enquiry_count ?? 1), le: other.last_enquiry_at, id: keepId });
    await run('UPDATE leads SET deleted_at = NOW(), updated_at = NOW() WHERE id = :id', { id: mergeId });
    await insert('lead_activities', {
      lead_id: keepId, user_id: user.id, type: 'system',
      body: `Merged Duplicate Lead “${other.name}” (${displayPhone(other.phone)}${other.email ? `, ${other.email}` : ''}) Into This Lead.${other.phone !== keep.phone ? ` Other Phone: ${displayPhone(other.phone)}.` : ''}`,
    });
    return { keep, other, fill };
  });
  await Audit.log('merged', 'leads', String(keepId), `Merged Lead #${mergeId} (${result.other.name}) Into #${keepId} (${result.keep.name})`, Object.fromEntries(Object.entries(result.fill).map(([k, v]) => [k, [null, v]])));
  return { ok: true, id: keepId, count: Number(await value('SELECT COUNT(*) FROM lead_activities WHERE lead_id = :id', { id: keepId })) };
}

export async function show(req: Req) {
  const r = await one(`SELECT ${LEAD_COLS} FROM leads l ${LEAD_JOINS} WHERE l.id = :id AND l.deleted_at IS NULL`, { id: Number(req.params.id) });
  if (!r) throw HttpError.notFound('Lead');
  return presentLead(r);
}
