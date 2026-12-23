import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser } from '../core/context.js';
import { all, insert, one, run, transaction, update, value, type Params } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import { notify } from '../core/notifier.js';
import * as V from '../core/validator.js';
import { leadActivity } from '../crud/resources.js';
import * as ListQuery from '../services/listQuery.js';

/** Lead pipeline (kanban), stage moves, activity log, bulk assignment and lead → customer conversion. */

const me = () => currentUser()!;

/** Leads the current user may touch (own leads only, unless leads.view_all). */
async function findLead(id: number) {
  const u = me();
  const scope = can(u, 'leads.view_all') ? '' : ' AND (l.assigned_to = :me OR l.created_by = :me)';
  const lead = await one(`SELECT l.*, st.name AS stage_name FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id WHERE l.id = :id AND l.deleted_at IS NULL${scope}`, { id, me: u.id });
  if (!lead) throw HttpError.notFound('Lead');
  return lead;
}

/** GET /admin/pipeline — stages with their leads (open stages + won/lost), filtered like the Leads list. */
export async function board(req: Req) {
  const u = me();
  const where = ['l.deleted_at IS NULL'];
  const params: Params = {};
  if (!can(u, 'leads.view_all')) {
    where.push('(l.assigned_to = :me OR l.created_by = :me)');
    params.me = u.id;
  }
  ListQuery.search(req, ['l.name', 'l.phone', 'l.email'], where, params);
  ListQuery.intFilter(req, 'project', 'l.project_id', where, params);
  ListQuery.intFilter(req, 'source', 'l.source_id', where, params);
  const assigned = req.query('assigned');
  if (assigned === 'me') {
    where.push('l.assigned_to = :am');
    params.am = u.id;
  } else if (/^\d+$/.test(assigned)) {
    where.push('l.assigned_to = :am');
    params.am = Number(assigned);
  }
  // Won and lost columns only show the last 90 days, so the board stays about the live pipeline.
  where.push(`(st.kind = 'open' OR l.updated_at >= NOW() - INTERVAL '90 days')`);
  const stages = await all('SELECT id, name, kind, probability, color, sort_order FROM pipeline_stages WHERE is_active = 1 ORDER BY sort_order, id');
  const leads = await all(
    `SELECT l.id, l.name, l.phone, l.priority, l.budget_min, l.budget_max, l.stage_id, l.expected_close_date, l.last_activity_at, l.created_at,
        u.name AS assigned_name, p.name AS project_name,
        (SELECT MIN(k.due_at) FROM tasks k WHERE k.lead_id = l.id AND k.deleted_at IS NULL AND k.status IN ('open','in_progress')) AS next_task_at
     FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id LEFT JOIN users u ON u.id = l.assigned_to LEFT JOIN projects p ON p.id = l.project_id
     WHERE ${where.join(' AND ')} ORDER BY l.last_activity_at DESC NULLS LAST, l.id DESC LIMIT 600`,
    params,
  );
  return {
    stages: stages.map((s) => {
      const items = leads.filter((l) => Number(l.stage_id) === Number(s.id)).map((l) => ({
        ...l, id: Number(l.id), stage_id: Number(l.stage_id), budget_min: l.budget_min === null ? null : Number(l.budget_min), budget_max: l.budget_max === null ? null : Number(l.budget_max),
      }));
      const value = items.reduce((a, l) => a + (l.budget_max ?? l.budget_min ?? 0), 0);
      return { id: Number(s.id), name: s.name, kind: s.kind, probability: Number(s.probability), color: s.color, count: items.length, value, weighted: Math.round((value * Number(s.probability)) / 100), leads: items };
    }),
  };
}

/** POST /admin/leads/{id}/stage — {stage_id, lost_reason?} (drag and drop on the board). */
export async function moveStage(req: Req) {
  const id = Number(req.params.id);
  const lead = await findLead(id);
  const data = V.check(await req.json(), { stage_id: 'required|int', lost_reason: 'string:255' });
  const stage = await one('SELECT id, name, kind FROM pipeline_stages WHERE id = :id AND is_active = 1', { id: data.stage_id });
  if (!stage) throw HttpError.validation({ stage_id: 'Choose An Active Stage.' });
  if (Number(lead.stage_id) === Number(stage.id)) return { ok: true };
  if (stage.kind === 'lost' && !data.lost_reason && !lead.lost_reason) throw HttpError.validation({ lost_reason: 'Say Why The Lead Was Lost.' });
  await update('leads', id, { stage_id: stage.id, ...(data.lost_reason ? { lost_reason: data.lost_reason } : {}) });
  await leadActivity(id, 'stage_change', `Moved From ${lead.stage_name} To ${stage.name}.${data.lost_reason ? ` Reason: ${data.lost_reason}` : ''}`, me().id);
  await (await import('../services/automations.js')).fire('stage_changed', id, `stage:${stage.id}`, { stage_id: Number(stage.id) });
  await Audit.log('updated', 'leads', String(id), `Moved Lead ${lead.name} To ${stage.name}`, { stage: [lead.stage_name, stage.name] });
  return { ok: true };
}

/** POST /admin/leads/{id}/activities — log a call, note, meeting, e-mail or WhatsApp. */
export async function addActivity(req: Req) {
  const id = Number(req.params.id);
  await findLead(id);
  const data = V.check(await req.json(), { type: 'required|in:note,call,email,meeting,whatsapp', body: 'required|text:5000' });
  await leadActivity(id, data.type, data.body, me().id);
  return { ok: true };
}

/** POST /admin/leads/assign — {ids: number[], assigned_to} (needs leads.assign). */
export async function bulkAssign(req: Req) {
  const body = await req.json();
  const data = V.check(body, { assigned_to: 'required|int' });
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))].slice(0, 500) as number[] : [];
  if (!ids.length) throw HttpError.validation({ ids: 'Select At Least One Lead.' });
  const user = await one('SELECT id, name FROM users WHERE id = :id AND is_active = 1 AND deleted_at IS NULL', { id: data.assigned_to });
  if (!user) throw HttpError.validation({ assigned_to: 'Choose An Active User.' });
  let n = 0;
  for (const id of ids) {
    const r = await run('UPDATE leads SET assigned_to = :u WHERE id = :id AND deleted_at IS NULL AND assigned_to IS DISTINCT FROM :u', { u: user.id, id });
    if (r.affectedRows) {
      n++;
      await leadActivity(id, 'assignment', `Assigned To ${user.name}.`, me().id);
    }
  }
  if (n) await notify(Number(user.id), 'lead_assigned', `${n} Lead${n === 1 ? '' : 's'} Assigned to You`, `Assigned By ${me().name}`, '/admin/leads?assigned=me', { exclude: me().id });
  await Audit.log('assigned', 'leads', null, `Assigned ${n} Lead(s) To ${user.name}`);
  return { ok: true, assigned: n };
}

/** POST /admin/leads/{id}/convert — creates (or links) the customer record for this lead. */
export async function convert(req: Req) {
  const id = Number(req.params.id);
  const lead = await findLead(id);
  if (lead.customer_id) return { customer_id: Number(lead.customer_id), existing: true };
  return transaction(async () => {
    let customerId = Number(await value('SELECT id FROM customers WHERE phone = :p AND deleted_at IS NULL', { p: lead.phone })) || 0;
    const existing = !!customerId;
    if (!customerId) {
      customerId = await insert('customers', {
        name: lead.name, phone: lead.phone, email: lead.email, city: lead.city, source_id: lead.source_id, owner_id: lead.assigned_to ?? me().id,
        notes: lead.notes, created_by: me().id,
      });
      await Audit.log('created', 'customers', String(customerId), `Created Customer ${lead.name} From Lead`);
    }
    await run('UPDATE leads SET customer_id = :c WHERE id = :id', { c: customerId, id });
    await leadActivity(id, 'system', existing ? 'Linked To The Existing Customer With The Same Phone Number.' : 'Converted To A Customer.', me().id);
    return { customer_id: customerId, existing };
  });
}
