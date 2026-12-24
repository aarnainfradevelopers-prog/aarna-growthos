import { can } from '../core/auth.js';
import type { AdminUser } from '../core/context.js';
import { all, insert, nowSql, one, run, value, type Row } from '../core/db.js';
import { todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import { notify } from '../core/notifier.js';
import { displayPhone } from '../core/phone.js';
import * as Settings from '../services/settings.js';
import { assertBookable, setStatus } from '../services/availability.js';
import * as Commissions from '../services/commissions.js';
import * as Automations from '../services/automations.js';
import { present, requireRef, type Ctx, type Resource } from './engine.js';

// ------------------------------------------------------------------ shared vocabularies (mirror the CHECKs in database/aarna_crm.sql)
export const PROPERTY_TYPES = ['apartment', 'villa', 'plot', 'independent_house', 'commercial', 'farm_land'] as const;
export const PROJECT_TYPES = ['residential', 'plotted', 'villas', 'commercial', 'mixed', 'farm_land'] as const;
export const PROJECT_STATUS = ['upcoming', 'active', 'completed', 'on_hold'] as const;
export const UNIT_STATUS = ['available', 'reserved', 'booked', 'sold', 'on_hold'] as const;
export const FACING = ['north', 'south', 'east', 'west', 'north_east', 'north_west', 'south_east', 'south_west'] as const;
export const AREA_UNITS = ['sqft', 'sqyd', 'sqm', 'acre'] as const;
export const PRIORITY = ['low', 'medium', 'high'] as const;
export const VISIT_STATUS = ['scheduled', 'completed', 'cancelled', 'no_show', 'rescheduled'] as const;
export const VISIT_OUTCOME = ['interested', 'thinking', 'not_interested', 'booked'] as const;
export const TASK_TYPES = ['call', 'meeting', 'follow_up', 'email', 'whatsapp', 'site_visit', 'document', 'other'] as const;
export const TASK_STATUS = ['open', 'in_progress', 'done', 'cancelled'] as const;
export const QUOTE_STATUS = ['draft', 'sent', 'accepted', 'rejected', 'expired'] as const;
export const BOOKING_STATUS = ['booked', 'agreement_signed', 'registered', 'cancelled'] as const;
export const PAY_STATUS = ['pending', 'paid', 'cancelled'] as const;
export const METHODS = ['cash', 'upi', 'bank_transfer', 'cheque', 'card', 'home_loan', 'other'] as const;
export const INCOME_CATEGORIES = ['customer_payment', 'other_income'] as const;
export const EXPENSE_CATEGORIES = ['marketing', 'commission', 'salaries', 'office', 'construction', 'legal', 'taxes', 'travel', 'refund', 'other'] as const;
export const LEDGER_CATEGORIES = [...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES] as const;
const inList = (v: readonly string[]) => `in:${v.join(',')}`;
const crud = (m: string) => ({ view: `${m}.view`, create: `${m}.create`, edit: `${m}.edit`, delete: `${m}.delete` });
const label = (s: string | null | undefined) => (s ? s.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : '');

// ------------------------------------------------------------------ helpers
async function activity(leadId: number, type: string, body: string, userId: number | null) {
  await insert('lead_activities', { lead_id: leadId, type, body: body.slice(0, 5000), user_id: userId });
  await run('UPDATE leads SET last_activity_at = NOW() WHERE id = :id', { id: leadId });
}
export { activity as leadActivity };

async function userName(id: unknown): Promise<string> {
  if (!id) return 'nobody';
  return String((await value('SELECT name FROM users WHERE id = :id', { id })) ?? 'a user');
}

/** Assigning to someone else needs `perm`; without it the record is always the current user's. */
function assignRule(data: Record<string, any>, ctx: Ctx, field: string, perm: string) {
  if (!(field in data)) {
    if (!ctx.before) data[field] = ctx.user.id;
    return;
  }
  const target = data[field];
  const unchanged = ctx.before && Number(ctx.before[field] ?? 0) === Number(target ?? 0);
  if (unchanged || target === ctx.user.id || can(ctx.user, perm)) return;
  throw new HttpError(403, 'Your Role Can Only Assign Records To Yourself.', {}, 'forbidden');
}

async function activeUser(field: string, id: unknown) {
  if (id === null || id === undefined) return;
  if (!(await value('SELECT 1 FROM users WHERE id = :id AND is_active = 1 AND deleted_at IS NULL', { id }))) throw { __v: { [field]: 'Choose An Active User.' } };
}

async function refs(checks: [string, string, unknown, string, string?][]) {
  for (const [field, table, id, what, extra] of checks) if (id !== undefined && id !== null) await requireRef(field, table, id, what, extra);
}

/**
 * Tagging a channel partner on a lead (the referral). Only approved partners can be tagged. Once tagged, the referral is
 * protected for `partner_referral_days` (Settings): within that period only a user who can approve partners may move
 * or remove it, so a partner's claim on a buyer can't be overwritten by mistake.
 */
async function partnerTag(d: Record<string, any>, ctx: Ctx) {
  if (!('partner_id' in d)) return;
  const before = ctx.before?.partner_id ? Number(ctx.before.partner_id) : null;
  const next = d.partner_id ? Number(d.partner_id) : null;
  if (before === next) {
    delete d.partner_id;
    return;
  }
  if (next) {
    if (!can(ctx.user, 'partners.create') && !can(ctx.user, 'partners.edit')) throw new HttpError(403, 'Your Role Cannot Tag Channel Partners On Leads.', {}, 'forbidden');
    const p = await one('SELECT status FROM channel_partners WHERE id = :id AND deleted_at IS NULL', { id: next });
    if (!p) throw HttpError.validation({ partner_id: 'Choose A Registered Channel Partner.' });
    if (p.status !== 'approved') throw HttpError.validation({ partner_id: 'Only Approved Channel Partners Can Be Tagged On A Lead.' });
  }
  if (before && ctx.before?.partner_tagged_at) {
    const days = Number(await Settings.setting('partner_referral_days', '90')) || 90;
    const until = Date.parse(String(ctx.before.partner_tagged_at).replace(' ', 'T') + '+05:30') + days * 86_400_000;
    if (Date.now() < until && !can(ctx.user, 'partners.approve'))
      throw HttpError.validation({ partner_id: `This Referral Is Protected For ${days} Days From Tagging. Ask A Manager To Change It.` });
  }
  d.partner_tagged_at = next ? nowSql() : null;
}

/** BK-2026-0007 style numbers, unique per prefix and year. */
async function nextNumber(table: 'bookings' | 'quotations' | 'channel_partners' | 'partner_payouts', col: 'booking_no' | 'quote_no' | 'partner_code' | 'payout_no', prefixKey: string, fallback: string): Promise<string> {
  const prefix = `${(await Settings.setting(prefixKey, fallback)).trim() || fallback}${todayIst().slice(0, 4)}-`;
  const last = await value<string>(`SELECT ${col} FROM ${table} WHERE ${col} LIKE :p ORDER BY length(${col}) DESC, ${col} DESC LIMIT 1`, { p: `${prefix}%` });
  const n = last ? Number(String(last).slice(prefix.length)) || 0 : 0;
  return `${prefix}${String(n + 1).padStart(4, '0')}`;
}
export { nextNumber };

// ------------------------------------------------------------------ property inventory
export const projects: Resource = {
  name: 'projects', table: 'projects', label: 'Project', perms: crud('properties'),
  select: `SELECT t.*,
      (SELECT COUNT(*) FROM properties u WHERE u.project_id = t.id AND u.deleted_at IS NULL) AS units,
      (SELECT COUNT(*) FROM properties u WHERE u.project_id = t.id AND u.deleted_at IS NULL AND u.status = 'available') AS available_units,
      (SELECT COUNT(*) FROM properties u WHERE u.project_id = t.id AND u.deleted_at IS NULL AND u.status IN ('booked','sold')) AS sold_units
    FROM projects t`,
  fields: { name: 'string:120', code: 'string:20', project_type: inList(PROJECT_TYPES), status: inList(PROJECT_STATUS), location: 'string:255', city: 'string:80', rera_number: 'string:80', description: 'text:5000' },
  required: ['name', 'project_type'],
  search: ['t.name', 't.code', 't.city', 't.location'],
  filters: { status: { col: 't.status', kind: 'enum', values: PROJECT_STATUS }, type: { col: 't.project_type', kind: 'enum', values: PROJECT_TYPES } },
  sorts: { name: 't.name ASC', newest: 't.created_at DESC', city: 't.city ASC NULLS LAST, t.name' },
  defaultSort: 't.name ASC',
  numbers: ['units', 'available_units', 'sold_units'],
  title: (r) => String(r.name ?? `project #${r.id}`),
  lookup: { label: 't.name', sub: 't.city' },
  unique: { uq_projects_code: ['code', 'Another Project Already Uses This Code.'] },
  prepare: (d) => ({ ...d, ...(d.code ? { code: String(d.code).toUpperCase() } : {}) }),
  guardDelete: async (r) => (Number(r.units) > 0 ? 'This Project Still Has Units. Delete Or Move Its Units First.' : null),
  exportCols: [['Project', (r) => r.name], ['Code', (r) => r.code], ['Type', (r) => label(r.project_type)], ['Status', (r) => label(r.status)], ['City', (r) => r.city], ['Location', (r) => r.location], ['RERA', (r) => r.rera_number], ['Units', (r) => Number(r.units)], ['Available', (r) => Number(r.available_units)]],
};

/** Units with everything the inventory, availability and booking screens show. */
export const properties: Resource = {
  name: 'properties', table: 'properties', label: 'Unit', perms: crud('properties'),
  select: `SELECT t.*, p.name AS project_name, p.city AS project_city, COALESCE(t.location, p.location) AS display_location,
      u.name AS assigned_name, rc.name AS reserved_customer_name, rl.name AS reserved_lead_name, cb.name AS status_changed_by_name,
      lb.id AS booking_id, lb.booking_no, lb.customer_name AS booking_customer_name, lb.status AS booking_status
    FROM properties t JOIN projects p ON p.id = t.project_id
    LEFT JOIN users u ON u.id = t.assigned_to LEFT JOIN customers rc ON rc.id = t.reserved_customer_id LEFT JOIN leads rl ON rl.id = t.reserved_lead_id
    LEFT JOIN users cb ON cb.id = t.status_changed_by
    LEFT JOIN LATERAL (SELECT b.id, b.booking_no, b.status, c.name AS customer_name FROM bookings b JOIN customers c ON c.id = b.customer_id
      WHERE b.property_id = t.id AND b.deleted_at IS NULL AND b.status <> 'cancelled' ORDER BY b.id DESC LIMIT 1) lb ON true`,
  where: ['p.deleted_at IS NULL'],
  fields: {
    project_id: 'int', unit_no: 'string:40', name: 'string:120', property_type: inList(PROPERTY_TYPES), block: 'string:40', floor: 'string:20', facing: inList(FACING),
    bedrooms: 'int', area: 'money', area_unit: inList(AREA_UNITS), base_price: 'money', location: 'string:255', assigned_to: 'int', status: inList(UNIT_STATUS), notes: 'text:3000',
  },
  required: ['project_id', 'unit_no', 'property_type'],
  search: ['t.unit_no', 't.name', 'p.name', 't.block', 't.location'],
  filters: {
    project: { col: 't.project_id', kind: 'int' }, status: { col: 't.status', kind: 'enum', values: UNIT_STATUS },
    type: { col: 't.property_type', kind: 'enum', values: PROPERTY_TYPES }, bedrooms: { col: 't.bedrooms', kind: 'int' },
    assigned: { col: 't.assigned_to', kind: 'me' },
    min_price: { col: 't.base_price', kind: 'gte' }, max_price: { col: 't.base_price', kind: 'lte' },
    min_area: { col: 't.area', kind: 'gte' }, max_area: { col: 't.area', kind: 'lte' },
    // Units a booking can be made on (reserved ones only for the buyer they are reserved for — checked on save).
    availability: { col: 't.status', kind: 'sql', sql: (v) => (v === 'open' ? [`t.status IN ('available','reserved')`, {}] : null) },
  },
  sorts: { unit: 'p.name ASC, t.block ASC NULLS FIRST, t.unit_no ASC', price_asc: 't.base_price ASC NULLS LAST', price_desc: 't.base_price DESC NULLS LAST', area: 't.area DESC NULLS LAST', newest: 't.created_at DESC', changed: 't.status_changed_at DESC' },
  defaultSort: 'p.name ASC, t.block ASC NULLS FIRST, t.unit_no ASC',
  numbers: ['area', 'base_price', 'bedrooms'],
  title: (r) => `${r.project_name ? `${r.project_name} · ` : ''}${r.unit_no ?? `#${r.id}`}`,
  lookup: { label: `t.project_name || ' · ' || t.unit_no`, sub: 't.status' },
  unique: { uq_properties_unit: ['unit_no', 'This Project Already Has A Unit With This Number.'] },
  prepare: async (d, ctx) => {
    await refs([['project_id', 'projects', d.project_id, 'project']]);
    try {
      await activeUser('assigned_to', d.assigned_to);
    } catch (e) {
      throw HttpError.validation((e as { __v: Record<string, string> }).__v);
    }
    if ('status' in d) {
      if (ctx.before) {
        if (d.status !== ctx.before.status) throw HttpError.validation({ status: 'Change availability from the Availability screen, where every change is recorded.' });
        delete d.status;
      } else if (!['available', 'on_hold'].includes(d.status)) {
        throw HttpError.validation({ status: 'New units start as available or on hold. Reservations and bookings are made in Availability and Sales & Bookings.' });
      }
    }
    if (!ctx.before) d.status_changed_at = nowSql();
    return d;
  },
  afterWrite: async (id, d, ctx) => {
    if (!ctx.before) await insert('property_status_history', { property_id: id, from_status: null, to_status: d.status ?? 'available', source: 'created', note: 'Unit Added', user_id: ctx.user.id });
  },
  guardDelete: async (r) => (r.booking_id ? 'This Unit Has An Active Booking And Cannot Be Deleted.' : r.status === 'reserved' ? 'This Unit Is Reserved. Release The Reservation First.' : null),
  exportCols: [
    ['Project', (r) => r.project_name], ['Unit', (r) => r.unit_no], ['Name', (r) => r.name], ['Type', (r) => label(r.property_type)], ['Block', (r) => r.block], ['Floor', (r) => r.floor],
    ['Facing', (r) => label(r.facing)], ['Bedrooms', (r) => r.bedrooms], ['Area', (r) => (r.area === null ? '' : Number(r.area))], ['Unit Of Area', (r) => r.area_unit],
    ['Price', (r) => (r.base_price === null ? '' : Number(r.base_price))], ['Location', (r) => r.display_location], ['Status', (r) => label(r.status)],
    ['Reserved For', (r) => r.reserved_customer_name ?? r.reserved_lead_name], ['Reserved Until', (r) => r.reserved_until], ['Booking', (r) => r.booking_no],
    ['Sales Executive', (r) => r.assigned_name], ['Status Changed', (r) => r.status_changed_at],
  ],
};

// ------------------------------------------------------------------ customers
export const customers: Resource = {
  name: 'customers', table: 'customers', label: 'Customer', perms: crud('customers'),
  select: `SELECT t.*, s.name AS source_name, o.name AS owner_name,
      (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = t.id AND b.deleted_at IS NULL AND b.status <> 'cancelled') AS bookings
    FROM customers t LEFT JOIN lead_sources s ON s.id = t.source_id LEFT JOIN users o ON o.id = t.owner_id`,
  fields: { name: 'string:120', phone: 'phone', alt_phone: 'phone', email: 'email', address: 'string:255', city: 'string:80', pan_no: 'string:10', occupation: 'string:80', source_id: 'int', owner_id: 'int', notes: 'text:5000' },
  required: ['name', 'phone'],
  search: ['t.name', 't.phone', 't.email', 't.city'],
  filters: { source: { col: 't.source_id', kind: 'int' }, owner: { col: 't.owner_id', kind: 'me' }, created: { col: 't.created_at', kind: 'range' } },
  sorts: { name: 't.name ASC', newest: 't.created_at DESC' },
  defaultSort: 't.created_at DESC',
  numbers: ['bookings'],
  title: (r) => String(r.name ?? `customer #${r.id}`),
  lookup: { label: 't.name', sub: 't.phone' },
  unique: { uq_customers_phone: ['phone', 'A Customer With This Phone Number Already Exists.'] },
  prepare: async (d, ctx) => {
    if (d.pan_no) {
      d.pan_no = String(d.pan_no).toUpperCase();
      if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(d.pan_no)) throw HttpError.validation({ pan_no: 'Enter A Valid PAN, Like ABCDE1234F.' });
    }
    if (!ctx.before && !('owner_id' in d)) d.owner_id = ctx.user.id;
    await refs([['source_id', 'lead_sources', d.source_id, 'source', ''], ['owner_id', 'users', d.owner_id, 'user']]);
    return d;
  },
  guardDelete: async (r) => (Number(r.bookings) > 0 ? 'This Customer Has Bookings. Cancel Or Delete The Bookings First.' : null),
  detail: async (r) => ({
    bookings: (await all(`SELECT b.id, b.booking_no, b.booking_date, b.agreement_value, b.status, pr.unit_no, pj.name AS project_name FROM bookings b
        JOIN properties pr ON pr.id = b.property_id JOIN projects pj ON pj.id = pr.project_id WHERE b.customer_id = :id AND b.deleted_at IS NULL ORDER BY b.booking_date DESC`, { id: r.id }))
      .map((x) => ({ ...x, id: Number(x.id), agreement_value: Number(x.agreement_value) })),
    leads: (await all(`SELECT l.id, l.name, st.name AS stage_name, l.created_at FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id WHERE l.customer_id = :id AND l.deleted_at IS NULL`, { id: r.id })).map((x) => ({ ...x, id: Number(x.id) })),
    phone_display: displayPhone(r.phone),
  }),
  exportCols: [['Name', (r) => r.name], ['Phone', (r) => displayPhone(r.phone)], ['Email', (r) => r.email], ['City', (r) => r.city], ['PAN', (r) => r.pan_no], ['Source', (r) => r.source_name], ['Owner', (r) => r.owner_name], ['Bookings', (r) => Number(r.bookings)], ['Added', (r) => r.created_at]],
};

// ------------------------------------------------------------------ leads
async function firstStage(kind: 'open' | 'won' = 'open'): Promise<number> {
  const id = await value(`SELECT id FROM pipeline_stages WHERE kind = :k AND is_active = 1 ORDER BY sort_order, id LIMIT 1`, { k: kind });
  if (!id) throw new HttpError(422, `Add An Active "${kind}" Stage In Settings › Pipeline First.`);
  return Number(id);
}
export { firstStage };

export const leads: Resource = {
  name: 'leads', table: 'leads', label: 'Lead', perms: { ...crud('leads'), export: 'leads.export' },
  select: `SELECT t.*, st.name AS stage_name, st.kind AS stage_kind, st.color AS stage_color, st.probability, s.name AS source_name,
      u.name AS assigned_name, p.name AS project_name, cp.partner_code, COALESCE(NULLIF(cp.firm_name, ''), cp.name) AS partner_name,
      (SELECT MIN(k.due_at) FROM tasks k WHERE k.lead_id = t.id AND k.deleted_at IS NULL AND k.status IN ('open','in_progress')) AS next_task_at
    FROM leads t JOIN pipeline_stages st ON st.id = t.stage_id LEFT JOIN lead_sources s ON s.id = t.source_id
    LEFT JOIN users u ON u.id = t.assigned_to LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN channel_partners cp ON cp.id = t.partner_id`,
  fields: {
    name: 'string:120', phone: 'phone', email: 'email', city: 'string:80', source_id: 'int', stage_id: 'int', project_id: 'int',
    property_type: inList(PROPERTY_TYPES), budget_min: 'money', budget_max: 'money', priority: inList(PRIORITY), assigned_to: 'int',
    expected_close_date: 'date', lost_reason: 'string:255', notes: 'text:5000', partner_id: 'int',
    utm_source: 'string:120', utm_medium: 'string:120', utm_campaign: 'string:160',
  },
  required: ['name', 'phone'],
  search: ['t.name', 't.phone', 't.email', 't.city'],
  scope: { perm: 'leads.view_all', cols: ['t.assigned_to', 't.created_by'] },
  filters: {
    stage: { col: 't.stage_id', kind: 'int' }, source: { col: 't.source_id', kind: 'int' }, project: { col: 't.project_id', kind: 'int' },
    priority: { col: 't.priority', kind: 'enum', values: PRIORITY }, assigned: { col: 't.assigned_to', kind: 'me' },
    kind: { col: 'st.kind', kind: 'enum', values: ['open', 'won', 'lost'] }, created: { col: 't.created_at', kind: 'range' },
    type: { col: 't.property_type', kind: 'enum', values: PROPERTY_TYPES },
    channel: { col: 't.origin_channel', kind: 'enum', values: ['facebook', 'instagram', 'whatsapp', '99acres', 'magicbricks', 'housing', 'nobroker', 'squareyards', 'justdial', 'opv', 'opvairealtytech', 'aarnainfra', 'google_ads', 'linkedin'] },
    campaign: { col: 't.utm_campaign', kind: 'sql', sql: (v) => (v === 'any' ? ['t.utm_campaign IS NOT NULL', {}] : v === 'none' ? ['t.utm_campaign IS NULL', {}] : v.length <= 160 ? ['t.utm_campaign = :__x_campaign', { __x_campaign: v }] : null) },
    partner: { col: 't.partner_id', kind: 'sql', sql: (v) => (v === 'any' ? ['t.partner_id IS NOT NULL', {}] : /^\d+$/.test(v) ? ['t.partner_id = :__x_partner', { __x_partner: Number(v) }] : v === 'none' ? ['t.partner_id IS NULL', {}] : null) },
  },
  sorts: {
    newest: 't.created_at DESC', enquiries: 't.enquiry_count DESC, t.last_enquiry_at DESC NULLS LAST', oldest: 't.created_at ASC', name: 't.name ASC', activity: 't.last_activity_at DESC NULLS LAST',
    budget: 't.budget_max DESC NULLS LAST', closing: 't.expected_close_date ASC NULLS LAST',
  },
  defaultSort: 't.created_at DESC',
  numbers: ['budget_min', 'budget_max', 'probability', 'enquiry_count'],
  title: (r) => String(r.name ?? `lead #${r.id}`),
  lookup: { label: 't.name', sub: 't.phone' },
  unique: { uq_leads_phone: ['phone', 'A Lead With This Phone Number Already Exists. Search For It In Leads.'] },
  prepare: async (d, ctx) => {
    if (!ctx.before) {
      d.stage_id ??= await firstStage();
      d.last_activity_at = nowSql();
    }
    assignRule(d, ctx, 'assigned_to', 'leads.assign');
    try {
      await activeUser('assigned_to', d.assigned_to);
    } catch (e) {
      throw HttpError.validation((e as { __v: Record<string, string> }).__v);
    }
    await refs([['stage_id', 'pipeline_stages', d.stage_id, 'pipeline stage', 'is_active = 1'], ['source_id', 'lead_sources', d.source_id, 'source', ''], ['project_id', 'projects', d.project_id, 'project']]);
    await partnerTag(d, ctx);
    const min = d.budget_min ?? ctx.before?.budget_min;
    const max = d.budget_max ?? ctx.before?.budget_max;
    if (min !== null && min !== undefined && max !== null && max !== undefined && Number(max) < Number(min)) throw HttpError.validation({ budget_max: 'Maximum Budget Must Be At Least The Minimum.' });
    return d;
  },
  afterWrite: async (id, d, ctx) => {
    const lead = await one('SELECT l.name, st.name AS stage FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id WHERE l.id = :id', { id });
    if (!ctx.before) await activity(id, 'system', `Lead Created By ${ctx.user.name}.`, ctx.user.id);
    if (ctx.before && 'stage_id' in d && Number(d.stage_id) !== Number(ctx.before.stage_id)) await activity(id, 'stage_change', `Moved From ${ctx.before.stage_name} To ${lead?.stage}.`, ctx.user.id);
    if (!ctx.before) await Automations.fire('lead_created', id, 'new');
    else if ('stage_id' in d && Number(d.stage_id) !== Number(ctx.before.stage_id)) await Automations.fire('stage_changed', id, `stage:${d.stage_id}`, { stage_id: Number(d.stage_id) });
    if ('partner_id' in d) {
      const cp = d.partner_id ? await one("SELECT partner_code, COALESCE(NULLIF(firm_name, ''), name) AS name FROM channel_partners WHERE id = :id", { id: d.partner_id }) : null;
      await activity(id, 'system', cp ? `Referral Tagged To Channel Partner ${cp.name} (${cp.partner_code}) By ${ctx.user.name}.` : `Channel Partner Removed By ${ctx.user.name}.`, ctx.user.id);
    }
    const assignedChanged = 'assigned_to' in d && (!ctx.before || Number(d.assigned_to ?? 0) !== Number(ctx.before.assigned_to ?? 0));
    if (assignedChanged && d.assigned_to) {
      if (ctx.before) await activity(id, 'assignment', `Assigned To ${await userName(d.assigned_to)}.`, ctx.user.id);
      await notify(d.assigned_to, 'lead_assigned', `Lead Assigned To You: ${lead?.name}`, `Assigned By ${ctx.user.name}`, `/admin/leads/${id}`, { exclude: ctx.user.id });
    }
  },
  guardDelete: async (r) => ((await value(`SELECT 1 FROM bookings WHERE lead_id = :id AND deleted_at IS NULL AND status <> 'cancelled'`, { id: r.id })) ? 'This Lead Has An Active Booking. Cancel The Booking First.' : null),
  detail: async (r) => ({
    activities: (await all(`SELECT a.id, a.type, a.body, a.created_at, u.name AS user_name FROM lead_activities a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.lead_id = :id ORDER BY a.created_at DESC, a.id DESC LIMIT 200`, { id: r.id })).map((x) => ({ ...x, id: Number(x.id) })),
    tasks: (await all(`SELECT k.id, k.title, k.task_type, k.status, k.priority, k.due_at, u.name AS assigned_name FROM tasks k LEFT JOIN users u ON u.id = k.assigned_to
        WHERE k.lead_id = :id AND k.deleted_at IS NULL ORDER BY (k.status IN ('open','in_progress')) DESC, k.due_at`, { id: r.id })).map((x) => ({ ...x, id: Number(x.id) })),
    visits: (await all(`SELECT v.id, v.scheduled_at, v.status, v.outcome, p.name AS project_name, u.name AS assigned_name FROM site_visits v JOIN projects p ON p.id = v.project_id
        LEFT JOIN users u ON u.id = v.assigned_to WHERE v.lead_id = :id AND v.deleted_at IS NULL ORDER BY v.scheduled_at DESC`, { id: r.id })).map((x) => ({ ...x, id: Number(x.id) })),
    quotations: (await all(`SELECT q.id, q.quote_no, q.status, q.total, q.quote_date FROM quotations q WHERE q.lead_id = :id AND q.deleted_at IS NULL ORDER BY q.quote_date DESC`, { id: r.id }))
      .map((x) => ({ ...x, id: Number(x.id), total: Number(x.total) })),
    bookings: (await all(`SELECT b.id, b.booking_no, b.status, b.agreement_value FROM bookings b WHERE b.lead_id = :id AND b.deleted_at IS NULL`, { id: r.id }))
      .map((x) => ({ ...x, id: Number(x.id), agreement_value: Number(x.agreement_value) })),
    phone_display: displayPhone(r.phone),
  }),
  exportCols: [
    ['Name', (r) => r.name], ['Phone', (r) => displayPhone(r.phone)], ['Email', (r) => r.email], ['City', (r) => r.city], ['Stage', (r) => r.stage_name],
    ['Source', (r) => r.source_name], ['Project', (r) => r.project_name], ['Property Type', (r) => label(r.property_type)], ['Budget min', (r) => (r.budget_min === null ? '' : Number(r.budget_min))],
    ['Budget Max', (r) => (r.budget_max === null ? '' : Number(r.budget_max))], ['Priority', (r) => label(r.priority)], ['Assigned To', (r) => r.assigned_name], ['Expected Close', (r) => r.expected_close_date], ['Channel Partner', (r) => (r.partner_code ? `${r.partner_name} (${r.partner_code})` : '')],
    ['Campaign', (r) => r.utm_campaign], ['UTM Source', (r) => r.utm_source], ['UTM Medium', (r) => r.utm_medium], ['Created', (r) => r.created_at],
  ],
};

// ------------------------------------------------------------------ site visits
const fmtWhen = (s: string) => {
  const d = new Date(String(s).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? String(s) : d.toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};
export const visits: Resource = {
  name: 'visits', table: 'site_visits', label: 'Site Visit', perms: crud('visits'),
  select: `SELECT t.*, l.name AS lead_name, l.phone AS lead_phone, c.name AS customer_name, c.phone AS customer_phone, p.name AS project_name,
      pr.unit_no, u.name AS assigned_name
    FROM site_visits t LEFT JOIN leads l ON l.id = t.lead_id LEFT JOIN customers c ON c.id = t.customer_id JOIN projects p ON p.id = t.project_id
    LEFT JOIN properties pr ON pr.id = t.property_id LEFT JOIN users u ON u.id = t.assigned_to`,
  fields: { lead_id: 'int', customer_id: 'int', project_id: 'int', property_id: 'int', scheduled_at: 'datetime', status: inList(VISIT_STATUS), outcome: inList(VISIT_OUTCOME), assigned_to: 'int', feedback: 'text:3000' },
  required: ['project_id', 'scheduled_at'],
  search: ['l.name', 'l.phone', 'c.name', 'c.phone', 'p.name'],
  scope: { perm: 'visits.view_all', cols: ['t.assigned_to', 't.created_by'] },
  filters: {
    status: { col: 't.status', kind: 'enum', values: VISIT_STATUS }, project: { col: 't.project_id', kind: 'int' }, assigned: { col: 't.assigned_to', kind: 'me' },
    lead: { col: 't.lead_id', kind: 'int' }, customer: { col: 't.customer_id', kind: 'int' }, scheduled: { col: 't.scheduled_at', kind: 'range' },
    when: {
      col: 't.scheduled_at', kind: 'sql',
      sql: (v) => ({ upcoming: [`t.scheduled_at >= NOW() AND t.status IN ('scheduled','rescheduled')`, {}], today: [`DATE(t.scheduled_at) = CURDATE()`, {}], past: [`t.scheduled_at < NOW()`, {}] } as Record<string, [string, Record<string, unknown>]>)[v] ?? null,
    },
  },
  sorts: { soonest: 't.scheduled_at ASC', latest: 't.scheduled_at DESC' },
  defaultSort: 't.scheduled_at DESC',
  title: (r) => `${r.lead_name ?? r.customer_name ?? 'visit'} — ${r.project_name ?? ''}`.trim(),
  prepare: async (d, ctx) => {
    const lead = d.lead_id ?? ctx.before?.lead_id ?? null;
    const cust = d.customer_id ?? ctx.before?.customer_id ?? null;
    if (!lead && !cust) throw HttpError.validation({ lead_id: 'Choose The Lead Or Customer Who Is Visiting.' });
    assignRule(d, ctx, 'assigned_to', 'visits.view_all');
    await refs([['lead_id', 'leads', d.lead_id, 'lead'], ['customer_id', 'customers', d.customer_id, 'customer'], ['project_id', 'projects', d.project_id, 'project'], ['property_id', 'properties', d.property_id, 'unit']]);
    if (d.property_id) {
      const pid = d.project_id ?? ctx.before?.project_id;
      if (Number(await value('SELECT project_id FROM properties WHERE id = :id', { id: d.property_id })) !== Number(pid)) throw HttpError.validation({ property_id: 'This Unit Belongs To A Different Project.' });
    }
    return d;
  },
  afterWrite: async (id, d, ctx) => {
    const v = await one(`SELECT t.lead_id, t.scheduled_at, t.status, t.outcome, t.assigned_to, p.name AS project FROM site_visits t JOIN projects p ON p.id = t.project_id WHERE t.id = :id`, { id });
    if (!v) return;
    if (v.lead_id && !ctx.before) await Automations.fire('visit_scheduled', Number(v.lead_id), `visit:${id}`);
    if (v.lead_id && v.status === 'completed' && (!ctx.before || ctx.before.status !== 'completed')) await Automations.fire('visit_completed', Number(v.lead_id), `visit:${id}`);
    if (v.lead_id) {
      if (!ctx.before) await activity(Number(v.lead_id), 'system', `Site Visit Scheduled At ${v.project} For ${fmtWhen(v.scheduled_at)}.`, ctx.user.id);
      else if ('status' in d && d.status !== ctx.before.status) await activity(Number(v.lead_id), 'system', `Site Visit At ${v.project} Marked ${label(d.status)}${v.outcome ? ` — ${label(v.outcome)}` : ''}.`, ctx.user.id);
    }
    const assigned = 'assigned_to' in d && (!ctx.before || Number(d.assigned_to ?? 0) !== Number(ctx.before.assigned_to ?? 0));
    if (assigned) await notify(Number(v.assigned_to), 'visit_scheduled', `Site Visit: ${v.project}`, fmtWhen(v.scheduled_at), `/admin/visits?highlight=${id}`, { exclude: ctx.user.id });
  },
  exportCols: [['When', (r) => r.scheduled_at], ['Lead / Customer', (r) => r.lead_name ?? r.customer_name], ['Phone', (r) => displayPhone(r.lead_phone ?? r.customer_phone ?? '')], ['Project', (r) => r.project_name], ['Unit', (r) => r.unit_no], ['Status', (r) => label(r.status)], ['Outcome', (r) => label(r.outcome)], ['Assigned To', (r) => r.assigned_name], ['Feedback', (r) => r.feedback]],
};

// ------------------------------------------------------------------ tasks & follow-ups
export const tasks: Resource = {
  name: 'tasks', table: 'tasks', label: 'Task', perms: crud('tasks'),
  select: `SELECT t.*, u.name AS assigned_name, l.name AS lead_name, c.name AS customer_name, b.booking_no,
      CASE WHEN t.status IN ('open','in_progress') AND t.due_at < NOW() THEN 1 ELSE 0 END AS is_overdue
    FROM tasks t LEFT JOIN users u ON u.id = t.assigned_to LEFT JOIN leads l ON l.id = t.lead_id
    LEFT JOIN customers c ON c.id = t.customer_id LEFT JOIN bookings b ON b.id = t.booking_id`,
  fields: { title: 'string:160', description: 'text:3000', task_type: inList(TASK_TYPES), priority: inList(PRIORITY), status: inList(TASK_STATUS), due_at: 'datetime', assigned_to: 'int', lead_id: 'int', customer_id: 'int', booking_id: 'int' },
  required: ['title', 'due_at'],
  search: ['t.title', 'l.name', 'c.name', 'b.booking_no'],
  scope: { perm: 'tasks.view_all', cols: ['t.assigned_to', 't.created_by'] },
  filters: {
    status: { col: 't.status', kind: 'enum', values: TASK_STATUS }, type: { col: 't.task_type', kind: 'enum', values: TASK_TYPES },
    priority: { col: 't.priority', kind: 'enum', values: PRIORITY }, assigned: { col: 't.assigned_to', kind: 'me' },
    lead: { col: 't.lead_id', kind: 'int' }, customer: { col: 't.customer_id', kind: 'int' }, booking: { col: 't.booking_id', kind: 'int' },
    due: {
      col: 't.due_at', kind: 'sql',
      sql: (v) => ({
        overdue: [`t.status IN ('open','in_progress') AND t.due_at < NOW()`, {}], today: [`t.status IN ('open','in_progress') AND DATE(t.due_at) = CURDATE()`, {}],
        upcoming: [`t.status IN ('open','in_progress') AND DATE(t.due_at) > CURDATE()`, {}], open: [`t.status IN ('open','in_progress')`, {}], done: [`t.status IN ('done','cancelled')`, {}],
      } as Record<string, [string, Record<string, unknown>]>)[v] ?? null,
    },
  },
  sorts: { due: 't.due_at ASC', latest_due: 't.due_at DESC', newest: 't.created_at DESC', priority: `CASE t.priority WHEN 'High' THEN 0 WHEN 'Medium' THEN 1 ELSE 2 END, t.due_at` },
  defaultSort: 't.due_at ASC',
  numbers: ['is_overdue'],
  title: (r) => String(r.title ?? `task #${r.id}`),
  prepare: async (d, ctx) => {
    assignRule(d, ctx, 'assigned_to', 'tasks.view_all');
    try {
      await activeUser('assigned_to', d.assigned_to);
    } catch (e) {
      throw HttpError.validation((e as { __v: Record<string, string> }).__v);
    }
    await refs([['lead_id', 'leads', d.lead_id, 'lead'], ['customer_id', 'customers', d.customer_id, 'customer'], ['booking_id', 'bookings', d.booking_id, 'booking']]);
    if ('status' in d) {
      if (d.status === 'done' && ctx.before?.status !== 'done') d.completed_at = nowSql();
      if (d.status !== 'done') d.completed_at = null;
    }
    return d;
  },
  afterWrite: async (id, d, ctx) => {
    const t = await one('SELECT title, due_at, assigned_to, lead_id, status FROM tasks WHERE id = :id', { id });
    if (!t) return;
    const assigned = 'assigned_to' in d && (!ctx.before || Number(d.assigned_to ?? 0) !== Number(ctx.before.assigned_to ?? 0));
    if (assigned) await notify(Number(t.assigned_to), 'task_assigned', `Task: ${t.title}`, `Due ${fmtWhen(t.due_at)} · From ${ctx.user.name}`, `/admin/tasks?highlight=${id}`, { exclude: ctx.user.id });
    if (t.lead_id && (!ctx.before || ('status' in d && d.status !== ctx.before.status))) {
      await activity(Number(t.lead_id), 'system', ctx.before ? `Task "${t.title}" Marked ${label(t.status)}.` : `Task Added: ${t.title} (Due ${fmtWhen(t.due_at)}).`, ctx.user.id);
    }
  },
  exportCols: [['Task', (r) => r.title], ['Type', (r) => label(r.task_type)], ['Priority', (r) => label(r.priority)], ['Status', (r) => label(r.status)], ['Due', (r) => r.due_at], ['Assigned To', (r) => r.assigned_name], ['Lead', (r) => r.lead_name], ['Customer', (r) => r.customer_name], ['Booking', (r) => r.booking_no]],
};

// ------------------------------------------------------------------ pricing & quotations
export const pricingItems: Resource = {
  name: 'pricing-items', table: 'pricing_items', label: 'Price Component',
  perms: { view: 'quotations.view', create: 'quotations.edit', edit: 'quotations.edit', delete: 'quotations.edit' },
  select: `SELECT t.*, p.name AS project_name FROM pricing_items t LEFT JOIN projects p ON p.id = t.project_id`,
  fields: { name: 'string:120', project_id: 'int', charge_type: inList(['fixed', 'per_area', 'percent']), amount: 'money', description: 'string:255', is_active: 'bool', sort_order: 'int' },
  required: ['name', 'charge_type', 'amount'],
  search: ['t.name', 'p.name'],
  filters: { project: { col: 't.project_id', kind: 'int' }, type: { col: 't.charge_type', kind: 'enum', values: ['fixed', 'per_area', 'percent'] }, active: { col: 't.is_active', kind: 'bool' } },
  sorts: { order: 't.sort_order, t.name', name: 't.name ASC', amount: 't.amount DESC' },
  defaultSort: 't.sort_order, t.name',
  numbers: ['amount', 'sort_order'],
  title: (r) => String(r.name ?? `item #${r.id}`),
  createdBy: false,
  prepare: async (d) => {
    await refs([['project_id', 'projects', d.project_id, 'project']]);
    if (d.charge_type === 'percent' && d.amount !== undefined && Number(d.amount) > 100) throw HttpError.validation({ amount: 'A Percentage Cannot Exceed 100.' });
    return d;
  },
  exportCols: [['Component', (r) => r.name], ['Project', (r) => r.project_name ?? 'All Projects'], ['Charged As', (r) => label(r.charge_type)], ['Amount', (r) => Number(r.amount)], ['Active', (r) => (r.is_active ? 'Yes' : 'No')]],
};

export const quotations: Resource = {
  name: 'quotations', table: 'quotations', label: 'Quotation', perms: crud('quotations'),
  select: `SELECT t.*, l.name AS lead_name, l.phone AS lead_phone, c.name AS customer_name, c.phone AS customer_phone, pr.unit_no, pr.area, pr.area_unit,
      pj.name AS project_name, u.name AS created_by_name
    FROM quotations t LEFT JOIN leads l ON l.id = t.lead_id LEFT JOIN customers c ON c.id = t.customer_id
    LEFT JOIN properties pr ON pr.id = t.property_id LEFT JOIN projects pj ON pj.id = pr.project_id LEFT JOIN users u ON u.id = t.created_by`,
  fields: {},
  required: [],
  search: ['t.quote_no', 'l.name', 'c.name', 'pj.name'],
  filters: {
    status: { col: 't.status', kind: 'enum', values: QUOTE_STATUS }, lead: { col: 't.lead_id', kind: 'int' }, customer: { col: 't.customer_id', kind: 'int' },
    dated: { col: 't.quote_date', kind: 'range' },
  },
  sorts: { newest: 't.quote_date DESC, t.id DESC', total: 't.total DESC', number: 't.quote_no DESC' },
  defaultSort: 't.quote_date DESC, t.id DESC',
  numbers: ['subtotal', 'discount', 'tax_rate', 'tax_amount', 'total', 'area'],
  title: (r) => String(r.quote_no ?? `quotation #${r.id}`),
  lookup: { label: 't.quote_no', sub: 'COALESCE(t.customer_name, t.lead_name)' },
  guardDelete: async (r) => ((await value(`SELECT 1 FROM bookings WHERE quotation_id = :id AND deleted_at IS NULL`, { id: r.id })) ? 'A Booking Was Made From This Quotation; It Cannot Be Deleted.' : null),
  detail: async (r) => ({
    items: (await all('SELECT id, description, quantity, unit_price, amount, sort_order FROM quotation_items WHERE quotation_id = :id ORDER BY sort_order, id', { id: r.id }))
      .map((x) => ({ id: Number(x.id), description: x.description, quantity: Number(x.quantity), unit_price: Number(x.unit_price), amount: Number(x.amount) })),
    company: await Settings.allSettings(),
  }),
  exportCols: [['Quote No', (r) => r.quote_no], ['Date', (r) => r.quote_date], ['Valid Until', (r) => r.valid_until], ['For', (r) => r.customer_name ?? r.lead_name], ['Project', (r) => r.project_name], ['Unit', (r) => r.unit_no], ['Status', (r) => label(r.status)], ['Subtotal', (r) => Number(r.subtotal)], ['Discount', (r) => Number(r.discount)], ['Tax', (r) => Number(r.tax_amount)], ['Total', (r) => Number(r.total)]],
};

// ------------------------------------------------------------------ sales & bookings
async function syncBookingSideEffects(id: number, ctx: Ctx) {
  const b = await one('SELECT id, booking_no, property_id, lead_id, customer_id, status, sales_rep_id, deleted_at FROM bookings WHERE id = :id', { id });
  if (!b) return;
  const live = !b.deleted_at && b.status !== 'cancelled';
  const to = !live ? 'available' : b.status === 'registered' ? 'sold' : 'booked';
  const source = !live ? 'cancellation' : to === 'sold' ? 'sale' : 'booking';
  await setStatus(Number(b.property_id), to, { source, bookingId: id, note: `${b.booking_no}${!live && b.deleted_at ? ' deleted' : !live ? ' cancelled' : ''}` });
  if (ctx.before && Number(ctx.before.property_id) !== Number(b.property_id)) {
    await setStatus(Number(ctx.before.property_id), 'available', { source: 'cancellation', bookingId: id, note: `${b.booking_no} Moved to Another Unit` });
  }
  if (b.lead_id && live) {
    const won = await firstStage('won').catch(() => null);
    const lead = await one('SELECT stage_id, customer_id FROM leads WHERE id = :id', { id: b.lead_id });
    if (lead) {
      if (won && Number(lead.stage_id) !== won) {
        await run('UPDATE leads SET stage_id = :s, customer_id = COALESCE(customer_id, :c) WHERE id = :id', { s: won, c: b.customer_id, id: b.lead_id });
        await activity(Number(b.lead_id), 'stage_change', `Booked: ${b.booking_no}.`, ctx.user.id);
      } else if (!lead.customer_id) await run('UPDATE leads SET customer_id = :c WHERE id = :id', { c: b.customer_id, id: b.lead_id });
    }
  }
}

export const bookings: Resource = {
  name: 'bookings', table: 'bookings', label: 'Booking', perms: crud('bookings'),
  select: `SELECT t.*, c.name AS customer_name, c.phone AS customer_phone, pr.unit_no, pr.project_id, pj.name AS project_name, u.name AS sales_rep_name,
      cp.partner_code, COALESCE(NULLIF(cp.firm_name, ''), cp.name) AS partner_name,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.booking_id = t.id AND p.deleted_at IS NULL AND p.status = 'paid'), 0) AS paid_amount,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.booking_id = t.id AND p.deleted_at IS NULL AND p.status = 'pending'), 0) AS pending_amount,
      (SELECT COUNT(*) FROM payments p WHERE p.booking_id = t.id AND p.deleted_at IS NULL AND p.status = 'pending' AND p.due_date < CURDATE()) AS overdue_count
    FROM bookings t JOIN customers c ON c.id = t.customer_id JOIN properties pr ON pr.id = t.property_id JOIN projects pj ON pj.id = pr.project_id
    LEFT JOIN users u ON u.id = t.sales_rep_id LEFT JOIN channel_partners cp ON cp.id = t.partner_id`,
  fields: { customer_id: 'int', property_id: 'int', lead_id: 'int', quotation_id: 'int', booking_date: 'date', agreement_value: 'money', status: inList(BOOKING_STATUS), sales_rep_id: 'int', cancel_reason: 'string:255', notes: 'text:3000', partner_id: 'int' },
  required: ['customer_id', 'property_id', 'agreement_value'],
  search: ['t.booking_no', 'c.name', 'c.phone', 'pj.name', 'pr.unit_no'],
  filters: {
    status: { col: 't.status', kind: 'enum', values: BOOKING_STATUS }, project: { col: 'pr.project_id', kind: 'int' }, rep: { col: 't.sales_rep_id', kind: 'me' },
    customer: { col: 't.customer_id', kind: 'int' }, booked: { col: 't.booking_date', kind: 'range' }, partner: { col: 't.partner_id', kind: 'int' },
  },
  sorts: { newest: 't.booking_date DESC, t.id DESC', oldest: 't.booking_date ASC', value: 't.agreement_value DESC', number: 't.booking_no DESC' },
  defaultSort: 't.booking_date DESC, t.id DESC',
  numbers: ['agreement_value', 'paid_amount', 'pending_amount', 'overdue_count'],
  title: (r) => String(r.booking_no ?? `booking #${r.id}`),
  lookup: { label: 't.booking_no', sub: 't.customer_name' },
  unique: { uq_bookings_property: ['property_id', 'This Unit Already Has An Active Booking.'], bookings_booking_no_key: ['booking_no', 'This Booking Number Is Already Used.'] },
  prepare: async (d, ctx) => {
    await refs([['customer_id', 'customers', d.customer_id, 'customer'], ['property_id', 'properties', d.property_id, 'unit'], ['lead_id', 'leads', d.lead_id, 'lead'], ['quotation_id', 'quotations', d.quotation_id, 'quotation']]);
    const status = d.status ?? ctx.before?.status;
    if (status === 'cancelled' && !(d.cancel_reason ?? ctx.before?.cancel_reason)) throw HttpError.validation({ cancel_reason: 'Give A Reason For The Cancellation.' });
    if (ctx.before?.status === 'cancelled' && d.status && d.status !== 'cancelled') throw HttpError.validation({ status: 'A cancelled booking cannot be reopened. Create a new booking instead.' });
    const changingUnit = d.property_id && (!ctx.before || Number(d.property_id) !== Number(ctx.before.property_id));
    if (changingUnit) await assertBookable(Number(d.property_id), { customer_id: d.customer_id ?? ctx.before?.customer_id, lead_id: d.lead_id ?? ctx.before?.lead_id });
    if (!ctx.before) {
      d.booking_no = await nextNumber('bookings', 'booking_no', 'booking_prefix', 'BK-');
      d.sales_rep_id ??= ctx.user.id;
      // The referring partner carries over from the lead.
      if (!('partner_id' in d) && d.lead_id) d.partner_id = (await value('SELECT partner_id FROM leads WHERE id = :id', { id: d.lead_id })) ?? null;
    }
    if ('partner_id' in d && d.partner_id && Number(d.partner_id) !== Number(ctx.before?.partner_id ?? 0)) {
      const p = await one('SELECT status FROM channel_partners WHERE id = :id AND deleted_at IS NULL', { id: d.partner_id });
      if (!p) throw HttpError.validation({ partner_id: 'Choose A Registered Channel Partner.' });
      if (p.status !== 'approved') throw HttpError.validation({ partner_id: 'Only Approved Channel Partners Can Earn Commission On A Booking.' });
    }
    return d;
  },
  afterWrite: async (id, _d, ctx) => {
    await syncBookingSideEffects(id, ctx);
    await Commissions.syncBooking(id);
    const b = await one('SELECT booking_no, sales_rep_id FROM bookings WHERE id = :id', { id });
    if (!ctx.before && b) await notify(Number(b.sales_rep_id), 'booking_created', `New Booking ${b.booking_no}`, `Recorded By ${ctx.user.name}`, `/admin/bookings/${id}`, { exclude: ctx.user.id });
    if (!ctx.before) await Automations.fire('booking_created', Number(await value('SELECT lead_id FROM bookings WHERE id = :id', { id })) || null, `booking:${id}`);
  },
  guardDelete: async (r) => {
    if (Number(r.paid_amount) > 0) return 'Payments Have Been Received On This Booking. Cancel It Instead Of Deleting.';
    if (await value(`SELECT 1 FROM partner_commissions WHERE booking_id = :id AND status = 'paid' LIMIT 1`, { id: r.id })) return 'A Partner Commission On This Booking Was Already Paid. Cancel The Booking Instead Of Deleting.';
    return null;
  },
  afterDelete: async (r) => {
    if (r.status !== 'cancelled') await setStatus(Number(r.property_id), 'available', { source: 'cancellation', bookingId: Number(r.id), note: `${r.booking_no} deleted` });
    await run('UPDATE payments SET deleted_at = NOW() WHERE booking_id = :b AND deleted_at IS NULL', { b: r.id });
    await Commissions.syncBooking(Number(r.id));
  },
  detail: async (r) => ({
    payments: (await all(`SELECT p.*, CASE WHEN p.status = 'pending' AND p.due_date < CURDATE() THEN 1 ELSE 0 END AS is_overdue FROM payments p
        WHERE p.booking_id = :id AND p.deleted_at IS NULL ORDER BY p.due_date NULLS LAST, p.id`, { id: r.id })).map((x) => present(payments, x)),
    tasks: (await all(`SELECT k.id, k.title, k.status, k.due_at, u.name AS assigned_name FROM tasks k LEFT JOIN users u ON u.id = k.assigned_to WHERE k.booking_id = :id AND k.deleted_at IS NULL ORDER BY k.due_at`, { id: r.id }))
      .map((x) => ({ ...x, id: Number(x.id) })),
  }),
  exportCols: [['Booking No', (r) => r.booking_no], ['Date', (r) => r.booking_date], ['Customer', (r) => r.customer_name], ['Phone', (r) => displayPhone(r.customer_phone)], ['Project', (r) => r.project_name], ['Unit', (r) => r.unit_no], ['Agreement Value', (r) => Number(r.agreement_value)], ['Received', (r) => Number(r.paid_amount)], ['Pending', (r) => Number(r.pending_amount)], ['Status', (r) => label(r.status)], ['Sales Rep', (r) => r.sales_rep_name], ['Channel Partner', (r) => (r.partner_code ? `${r.partner_name} (${r.partner_code})` : '')]],
};

/** Keeps the Accounts ledger in step with received payments (one income entry per paid instalment). */
export async function syncLedgerForPayment(paymentId: number, userId: number | null) {
  const p = await one(`SELECT p.*, b.booking_no, b.id AS bid, c.name AS customer_name, pr.project_id FROM payments p JOIN bookings b ON b.id = p.booking_id
      JOIN customers c ON c.id = b.customer_id JOIN properties pr ON pr.id = b.property_id WHERE p.id = :id`, { id: paymentId });
  const entry = await one('SELECT id FROM ledger_entries WHERE payment_id = :id', { id: paymentId });
  const live = p && !p.deleted_at && p.status === 'paid';
  if (!live) {
    if (entry) await run('DELETE FROM ledger_entries WHERE id = :id', { id: entry.id });
    return;
  }
  const data = {
    entry_date: p.paid_on, entry_type: 'income', category: 'customer_payment', amount: p.amount, method: p.method, reference: p.reference,
    party: p.customer_name, project_id: p.project_id, booking_id: p.bid, notes: `${p.booking_no} · ${p.milestone}`.slice(0, 500),
  };
  if (entry) await run(`UPDATE ledger_entries SET ${Object.keys(data).map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`, { ...data, id: entry.id });
  else await insert('ledger_entries', { ...data, payment_id: paymentId, created_by: userId });
}

export const payments: Resource = {
  name: 'payments', table: 'payments', label: 'Payment', perms: { view: 'bookings.view', create: 'bookings.edit', edit: 'bookings.edit', delete: 'bookings.edit' },
  select: `SELECT t.*, b.booking_no, b.status AS booking_status, c.name AS customer_name, pj.name AS project_name, pr.unit_no, pr.project_id,
      CASE WHEN t.status = 'pending' AND t.due_date < CURDATE() THEN 1 ELSE 0 END AS is_overdue
    FROM payments t JOIN bookings b ON b.id = t.booking_id JOIN customers c ON c.id = b.customer_id
    JOIN properties pr ON pr.id = b.property_id JOIN projects pj ON pj.id = pr.project_id`,
  where: ['b.deleted_at IS NULL'],
  fields: { booking_id: 'int', milestone: 'string:120', due_date: 'date', amount: 'money:pos', status: inList(PAY_STATUS), paid_on: 'date', method: inList(METHODS), reference: 'string:120', notes: 'string:500' },
  required: ['booking_id', 'milestone', 'amount'],
  search: ['b.booking_no', 'c.name', 't.milestone', 't.reference'],
  filters: {
    status: { col: 't.status', kind: 'enum', values: PAY_STATUS }, booking: { col: 't.booking_id', kind: 'int' }, project: { col: 'pr.project_id', kind: 'int' },
    method: { col: 't.method', kind: 'enum', values: METHODS }, paid: { col: 't.paid_on', kind: 'range' },
    due: {
      col: 't.due_date', kind: 'sql',
      sql: (v) => ({ overdue: [`t.status = 'pending' AND t.due_date < CURDATE()`, {}], next30: [`t.status = 'pending' AND t.due_date BETWEEN CURDATE() AND CURDATE() + 30`, {}], pending: [`t.status = 'pending'`, {}] } as Record<string, [string, Record<string, unknown>]>)[v] ?? null,
    },
  },
  sorts: { due: 't.due_date ASC NULLS LAST', paid: 't.paid_on DESC NULLS LAST', amount: 't.amount DESC', newest: 't.created_at DESC' },
  defaultSort: 't.due_date ASC NULLS LAST, t.id',
  numbers: ['amount', 'is_overdue'],
  title: (r) => `${r.booking_no ?? 'booking'} · ${r.milestone ?? ''}`,
  prepare: async (d, ctx) => {
    if (d.booking_id) {
      const b = await one('SELECT status FROM bookings WHERE id = :id AND deleted_at IS NULL', { id: d.booking_id });
      if (!b) throw HttpError.validation({ booking_id: 'Choose An Existing Booking.' });
      if (b.status === 'cancelled' && !ctx.before) throw HttpError.validation({ booking_id: 'This Booking Is Cancelled.' });
    }
    const status = d.status ?? ctx.before?.status ?? 'pending';
    if (status === 'paid') {
      d.paid_on ??= ctx.before?.paid_on ?? todayIst();
    } else if ('status' in d) d.paid_on = null;
    if (status === 'pending' && !(d.due_date ?? ctx.before?.due_date)) throw HttpError.validation({ due_date: 'Set The Due Date For A Pending Instalment.' });
    return d;
  },
  afterWrite: async (id, _d, ctx) => syncLedgerForPayment(id, ctx.user.id),
  afterDelete: async (r) => syncLedgerForPayment(Number(r.id), null),
  exportCols: [['Booking', (r) => r.booking_no], ['Customer', (r) => r.customer_name], ['Project', (r) => r.project_name], ['Unit', (r) => r.unit_no], ['Milestone', (r) => r.milestone], ['Due', (r) => r.due_date], ['Amount', (r) => Number(r.amount)], ['Status', (r) => (Number(r.is_overdue) ? 'Overdue' : label(r.status))], ['Paid On', (r) => r.paid_on], ['Method', (r) => label(r.method)], ['Reference', (r) => r.reference]],
};

// ------------------------------------------------------------------ accounts
export const ledger: Resource = {
  name: 'ledger', table: 'ledger_entries', label: 'Ledger Entry', perms: crud('accounts'),
  select: `SELECT t.*, p.name AS project_name, b.booking_no FROM ledger_entries t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN bookings b ON b.id = t.booking_id`,
  fields: { entry_date: 'date', entry_type: inList(['income', 'expense']), category: inList(LEDGER_CATEGORIES), amount: 'money:pos', method: inList(METHODS), reference: 'string:120', party: 'string:120', project_id: 'int', booking_id: 'int', notes: 'string:500' },
  required: ['entry_date', 'entry_type', 'category', 'amount'],
  search: ['t.party', 't.reference', 't.notes', 'b.booking_no'],
  filters: {
    type: { col: 't.entry_type', kind: 'enum', values: ['income', 'expense'] }, category: { col: 't.category', kind: 'enum', values: LEDGER_CATEGORIES },
    project: { col: 't.project_id', kind: 'int' }, method: { col: 't.method', kind: 'enum', values: METHODS }, dated: { col: 't.entry_date', kind: 'range' },
  },
  sorts: { newest: 't.entry_date DESC, t.id DESC', oldest: 't.entry_date ASC, t.id', amount: 't.amount DESC' },
  defaultSort: 't.entry_date DESC, t.id DESC',
  numbers: ['amount'],
  title: (r) => `${label(r.entry_type)} ${r.category ? `· ${label(r.category)}` : ''} ${r.amount ?? ''}`.trim(),
  prepare: async (d, ctx) => {
    if (ctx.before?.payment_id) throw new HttpError(422, 'This Receipt Was Posted From A Booking Payment. Change The Payment In Sales & Bookings Instead.');
    if (ctx.before?.payroll_item_id) throw new HttpError(422, 'This Expense Was Posted From A Salary Payment. Change It In Payroll Instead.');
    const type = d.entry_type ?? ctx.before?.entry_type;
    const cat = d.category ?? ctx.before?.category;
    if (type === 'income' && !(INCOME_CATEGORIES as readonly string[]).includes(cat)) throw HttpError.validation({ category: 'Choose An Income Category.' });
    if (type === 'expense' && (INCOME_CATEGORIES as readonly string[]).includes(cat)) throw HttpError.validation({ category: 'Choose An Expense Category.' });
    await refs([['project_id', 'projects', d.project_id, 'project'], ['booking_id', 'bookings', d.booking_id, 'booking']]);
    return d;
  },
  guardDelete: async (r) => (r.payment_id ? 'This Receipt Was Posted From A Booking Payment. Change Or Delete The Payment In Sales & Bookings.' : r.payroll_item_id ? 'This Expense Was Posted From A Salary Payment. Undo The Payment In Payroll.' : null),
  exportCols: [['Date', (r) => r.entry_date], ['Type', (r) => label(r.entry_type)], ['Category', (r) => label(r.category)], ['Amount', (r) => Number(r.amount)], ['Method', (r) => label(r.method)], ['Party', (r) => r.party], ['Reference', (r) => r.reference], ['Project', (r) => r.project_name], ['Booking', (r) => r.booking_no], ['Notes', (r) => r.notes]],
};

// ------------------------------------------------------------------ teams & targets
export const teams: Resource = {
  name: 'teams', table: 'teams', label: 'Team', perms: { view: 'teams.view', create: 'teams.manage', edit: 'teams.manage', delete: 'teams.manage' },
  select: `SELECT t.*, l.name AS leader_name, (SELECT COUNT(*) FROM users u WHERE u.team_id = t.id AND u.deleted_at IS NULL) AS members FROM teams t LEFT JOIN users l ON l.id = t.leader_id`,
  fields: { name: 'string:80', description: 'string:255', leader_id: 'int' },
  required: ['name'],
  search: ['t.name', 'l.name'],
  sorts: { name: 't.name ASC', size: 'members DESC' },
  defaultSort: 't.name ASC',
  numbers: ['members'],
  title: (r) => String(r.name ?? `team #${r.id}`),
  createdBy: false,
  unique: { uq_teams_name: ['name', 'A Team With This Name Already Exists.'] },
  prepare: async (d) => {
    await refs([['leader_id', 'users', d.leader_id, 'user']]);
    return d;
  },
  afterWrite: async (id, d) => {
    if (d.leader_id) await run('UPDATE users SET team_id = :t WHERE id = :u', { t: id, u: d.leader_id });
  },
  afterDelete: async (r) => {
    await run('UPDATE users SET team_id = NULL WHERE team_id = :t', { t: r.id });
  },
  detail: async (r) => ({
    members: (await all(`SELECT u.id, u.name, u.email, u.designation, ro.name AS role_name, u.is_active FROM users u JOIN roles ro ON ro.id = u.role_id
        WHERE u.team_id = :id AND u.deleted_at IS NULL ORDER BY u.name`, { id: r.id })).map((x) => ({ ...x, id: Number(x.id), is_active: !!x.is_active })),
  }),
  exportCols: [['Team', (r) => r.name], ['Leader', (r) => r.leader_name], ['Members', (r) => Number(r.members)], ['Description', (r) => r.description]],
};

export const targets: Resource = {
  name: 'targets', table: 'sales_targets', label: 'Sales Target', perms: { view: 'teams.view', create: 'teams.manage', edit: 'teams.manage', delete: 'teams.manage' },
  select: `SELECT t.*, u.name AS user_name, tm.name AS team_name FROM sales_targets t LEFT JOIN users u ON u.id = t.user_id LEFT JOIN teams tm ON tm.id = t.team_id`,
  softDelete: false,
  createdBy: false,
  fields: { user_id: 'int', team_id: 'int', period_month: 'string:10', target_bookings: 'int', target_value: 'money' },
  required: ['period_month'],
  search: ['u.name', 'tm.name'],
  filters: { user: { col: 't.user_id', kind: 'int' }, team: { col: 't.team_id', kind: 'int' }, month: { col: 't.period_month', kind: 'sql', sql: (v) => (/^\d{4}-\d{2}$/.test(v) ? [`t.period_month = :__x_m`, { __x_m: `${v}-01` }] : null) } },
  sorts: { month: 't.period_month DESC', value: 't.target_value DESC' },
  defaultSort: 't.period_month DESC, t.id',
  numbers: ['target_bookings', 'target_value'],
  title: (r) => `${r.user_name ?? r.team_name ?? 'target'} · ${String(r.period_month ?? '').slice(0, 7)}`,
  unique: { uq_targets_user: ['user_id', 'This Person Already Has A Target For That Month.'], uq_targets_team: ['team_id', 'This Team Already Has A Target For That Month.'] },
  prepare: async (d, ctx) => {
    if (d.period_month !== undefined) {
      if (!/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(String(d.period_month))) throw HttpError.validation({ period_month: 'Choose A Month.' });
      d.period_month = `${String(d.period_month).slice(0, 7)}-01`;
    }
    const userId = 'user_id' in d ? d.user_id : ctx.before?.user_id;
    const teamId = 'team_id' in d ? d.team_id : ctx.before?.team_id;
    if (!userId === !teamId) throw HttpError.validation({ user_id: 'Set The Target For One Person Or One Team.' });
    await refs([['user_id', 'users', d.user_id, 'user'], ['team_id', 'teams', d.team_id, 'team']]);
    if (d.target_bookings !== undefined && d.target_bookings !== null && d.target_bookings < 0) throw HttpError.validation({ target_bookings: 'Enter Zero Or More.' });
    return d;
  },
  exportCols: [['Month', (r) => String(r.period_month).slice(0, 7)], ['Person', (r) => r.user_name], ['Team', (r) => r.team_name], ['Target Bookings', (r) => Number(r.target_bookings)], ['Target Value', (r) => Number(r.target_value)]],
};

// ------------------------------------------------------------------ pipeline configuration
export const leadSources: Resource = {
  name: 'lead-sources', table: 'lead_sources', label: 'Lead Source', perms: { view: null, create: 'pipeline.manage', edit: 'pipeline.manage', delete: 'pipeline.manage' },
  select: `SELECT t.*, (SELECT COUNT(*) FROM leads l WHERE l.source_id = t.id AND l.deleted_at IS NULL) AS leads FROM lead_sources t`,
  softDelete: false, createdBy: false,
  fields: { name: 'string:60', is_active: 'bool', sort_order: 'int' },
  required: ['name'],
  search: ['t.name'],
  sorts: { order: 't.sort_order, t.name' }, defaultSort: 't.sort_order, t.name',
  numbers: ['leads', 'sort_order'],
  title: (r) => String(r.name ?? ''),
  unique: { uq_lead_sources_name: ['name', 'This Source Already Exists.'] },
  exportCols: [['Source', (r) => r.name], ['Active', (r) => (r.is_active ? 'Yes' : 'No')], ['Leads', (r) => Number(r.leads)]],
};

export const stages: Resource = {
  name: 'stages', table: 'pipeline_stages', label: 'Pipeline Stage', perms: { view: null, create: 'pipeline.manage', edit: 'pipeline.manage', delete: 'pipeline.manage' },
  select: `SELECT t.*, (SELECT COUNT(*) FROM leads l WHERE l.stage_id = t.id AND l.deleted_at IS NULL) AS leads FROM pipeline_stages t`,
  softDelete: false, createdBy: false,
  fields: { name: 'string:60', kind: inList(['open', 'won', 'lost']), probability: 'int', color: 'string:7', sort_order: 'int', is_active: 'bool' },
  required: ['name', 'kind'],
  search: ['t.name'],
  sorts: { order: 't.sort_order, t.id' }, defaultSort: 't.sort_order, t.id',
  numbers: ['leads', 'probability', 'sort_order'],
  title: (r) => String(r.name ?? ''),
  unique: { uq_pipeline_stages_name: ['name', 'A Stage With This Name Already Exists.'] },
  prepare: (d) => {
    if (d.color && !/^#[0-9A-Fa-f]{6}$/.test(d.color)) throw HttpError.validation({ color: 'Use a colour like #962626.' });
    if (d.probability !== undefined && d.probability !== null && (d.probability < 0 || d.probability > 100)) throw HttpError.validation({ probability: 'Enter 0 To 100.' });
    return d;
  },
  guardDelete: async (r) => {
    if (Number(r.leads) > 0) return 'Leads Are In This Stage. Move Them To Another Stage First.';
    if (r.kind === 'open' && Number(await value(`SELECT COUNT(*) FROM pipeline_stages WHERE kind = 'open' AND id <> :id`, { id: r.id })) === 0) return 'Keep At Least One Open Stage.';
    return null;
  },
  exportCols: [['Stage', (r) => r.name], ['Kind', (r) => label(r.kind)], ['Probability %', (r) => Number(r.probability)], ['Leads', (r) => Number(r.leads)]],
};

export const RESOURCES: Resource[] = [projects, properties, customers, leads, visits, tasks, pricingItems, quotations, bookings, payments, ledger, teams, targets, leadSources, stages];
export type { AdminUser, Row };
