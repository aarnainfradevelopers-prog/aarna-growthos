import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser, type AdminUser } from '../core/context.js';
import { all, one, value } from '../core/db.js';
import { todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import { HANDLED, type Req } from '../core/http.js';
import { displayPhone } from '../core/phone.js';
import * as Exporter from '../services/exporter.js';
import * as ListQuery from '../services/listQuery.js';

/** Dashboard, Reports & Analytics and Team performance — read-only, permission-aware summaries. */

const n = (v: unknown) => Number(v ?? 0);
const money = (v: unknown) => Math.round(n(v) * 100) / 100;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
const day = (s: string) => s.slice(0, 10);

function previous(r: ListQuery.Range) {
  const from = day(r.from);
  const prevTo = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const prevFrom = new Date(Date.parse(`${prevTo}T00:00:00Z`) - (r.days - 1) * 86_400_000).toISOString().slice(0, 10);
  return { pf: `${prevFrom} 00:00:00`, pt: `${prevTo} 23:59:59`, pfd: prevFrom, ptd: prevTo };
}

/** SQL fragment limiting leads (alias l) to the user's own unless they may see all. */
function leadScope(u: AdminUser, alias = 'l'): string {
  return can(u, 'leads.view_all') ? '' : ` AND (${alias}.assigned_to = ${u.id} OR ${alias}.created_by = ${u.id})`;
}

/** 12 calendar months ending this month, oldest first. */
const MONTHS = `WITH m AS (SELECT to_char(x, 'YYYY-MM') AS month FROM generate_series(date_trunc('month', CURDATE()::timestamp) - interval '11 months', date_trunc('month', CURDATE()::timestamp), interval '1 month') x)`;

// ------------------------------------------------------------------ dashboard
export async function dashboard(req: Req) {
  const u = currentUser()!;
  const r = ListQuery.range(req, '30d');
  const { pf, pt, pfd, ptd } = previous(r);
  const p = { f: r.from, t: r.to, pf, pt, fd: day(r.from), td: day(r.to), pfd, ptd };
  const out: Record<string, unknown> = { range: r };

  if (can(u, 'leads.view')) {
    const sc = leadScope(u);
    const k = await one(`SELECT
        (SELECT COUNT(*) FROM leads l WHERE l.deleted_at IS NULL AND l.created_at BETWEEN :f AND :t${sc}) AS leads,
        (SELECT COUNT(*) FROM leads l WHERE l.deleted_at IS NULL AND l.created_at BETWEEN :pf AND :pt${sc}) AS leads_prev,
        (SELECT COUNT(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.deleted_at IS NULL AND s.kind = 'won' AND l.created_at BETWEEN :f AND :t${sc}) AS won,
        (SELECT COUNT(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.deleted_at IS NULL AND s.kind = 'won' AND l.created_at BETWEEN :pf AND :pt${sc}) AS won_prev,
        (SELECT COUNT(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.deleted_at IS NULL AND s.kind = 'open'${sc}) AS open_leads,
        (SELECT COALESCE(SUM(COALESCE(l.budget_max, l.budget_min, 0) * s.probability / 100.0), 0) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.deleted_at IS NULL AND s.kind = 'open'${sc}) AS weighted`, p);
    const funnel = await all(`SELECT s.id, s.name, s.kind, s.color, s.probability, COUNT(l.id) AS leads, COALESCE(SUM(COALESCE(l.budget_max, l.budget_min, 0)), 0) AS value
        FROM pipeline_stages s LEFT JOIN leads l ON l.stage_id = s.id AND l.deleted_at IS NULL${sc}
        WHERE s.is_active = 1 AND s.kind <> 'lost' GROUP BY s.id ORDER BY s.sort_order, s.id`);
    const sources = await all(`SELECT COALESCE(s.name, 'Not set') AS label, COUNT(*) AS value FROM leads l LEFT JOIN lead_sources s ON s.id = l.source_id
        WHERE l.deleted_at IS NULL AND l.created_at BETWEEN :f AND :t${sc} GROUP BY 1 ORDER BY 2 DESC`, p);
    const rest = sources.slice(4).reduce((a, x) => a + n(x.value), 0);
    out.leads = {
      total: n(k?.leads), prev: n(k?.leads_prev), won: n(k?.won), wonPrev: n(k?.won_prev), open: n(k?.open_leads), weighted: money(k?.weighted),
      conversion: pct(n(k?.won), n(k?.leads)), conversionPrev: pct(n(k?.won_prev), n(k?.leads_prev)),
      funnel: funnel.map((s) => ({ id: n(s.id), name: s.name, kind: s.kind, color: s.color, leads: n(s.leads), value: money(s.value), probability: n(s.probability) })),
      sources: [...sources.slice(0, 4).map((x) => ({ label: String(x.label), value: n(x.value) })), ...(rest ? [{ label: 'Other', value: rest }] : [])],
      trend: (await all(`SELECT to_char(d, 'YYYY-MM-DD') AS k, (SELECT COUNT(*) FROM leads l WHERE l.deleted_at IS NULL AND DATE(l.created_at) = d::date${sc}) AS v
          FROM generate_series(:fd::date, :td::date, interval '1 day') d ORDER BY d`, p)).map((x) => n(x.v)),
    };
    out.recentLeads = (await all(`SELECT l.id, l.name, l.phone, l.created_at, st.name AS stage_name, st.color AS stage_color, src.name AS source_name, u.name AS assigned_name, pj.name AS project_name
        FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id LEFT JOIN lead_sources src ON src.id = l.source_id LEFT JOIN users u ON u.id = l.assigned_to
        LEFT JOIN projects pj ON pj.id = l.project_id WHERE l.deleted_at IS NULL${sc} ORDER BY l.created_at DESC LIMIT 6`))
      .map((x) => ({ ...x, id: n(x.id), phone: displayPhone(x.phone) }));
    out.activity = (await all(`SELECT a.id, a.type, a.body, a.created_at, l.id AS lead_id, l.name AS lead_name, u.name AS user_name
        FROM lead_activities a JOIN leads l ON l.id = a.lead_id AND l.deleted_at IS NULL LEFT JOIN users u ON u.id = a.user_id
        WHERE 1 = 1${sc} ORDER BY a.created_at DESC, a.id DESC LIMIT 8`)).map((x) => ({ ...x, id: n(x.id), lead_id: n(x.lead_id) }));
  }

  if (can(u, 'bookings.view')) {
    const LIVE = `b.deleted_at IS NULL AND b.status <> 'cancelled'`;
    const k = await one(`SELECT
        (SELECT COUNT(*) FROM bookings b WHERE ${LIVE} AND b.booking_date BETWEEN :fd AND :td) AS bookings,
        (SELECT COUNT(*) FROM bookings b WHERE ${LIVE} AND b.booking_date BETWEEN :pfd AND :ptd) AS bookings_prev,
        (SELECT COALESCE(SUM(b.agreement_value), 0) FROM bookings b WHERE ${LIVE} AND b.booking_date BETWEEN :fd AND :td) AS booked,
        (SELECT COALESCE(SUM(b.agreement_value), 0) FROM bookings b WHERE ${LIVE} AND b.booking_date BETWEEN :pfd AND :ptd) AS booked_prev,
        (SELECT COALESCE(SUM(p.amount), 0) FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.deleted_at IS NULL AND b.deleted_at IS NULL AND p.status = 'paid' AND p.paid_on BETWEEN :fd AND :td) AS collected,
        (SELECT COALESCE(SUM(p.amount), 0) FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.deleted_at IS NULL AND b.deleted_at IS NULL AND p.status = 'paid' AND p.paid_on BETWEEN :pfd AND :ptd) AS collected_prev,
        (SELECT COALESCE(SUM(p.amount), 0) FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.deleted_at IS NULL AND ${LIVE} AND p.status = 'pending') AS pending,
        (SELECT COALESCE(SUM(p.amount), 0) FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.deleted_at IS NULL AND ${LIVE} AND p.status = 'pending' AND p.due_date < CURDATE()) AS overdue,
        (SELECT COUNT(*) FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.deleted_at IS NULL AND ${LIVE} AND p.status = 'pending' AND p.due_date < CURDATE()) AS overdue_count`, p);
    const monthly = await all(`${MONTHS} SELECT m.month,
        (SELECT COALESCE(SUM(b.agreement_value), 0) FROM bookings b WHERE ${LIVE} AND to_char(b.booking_date, 'YYYY-MM') = m.month) AS booked,
        (SELECT COALESCE(SUM(p.amount), 0) FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.deleted_at IS NULL AND b.deleted_at IS NULL AND p.status = 'paid' AND to_char(p.paid_on, 'YYYY-MM') = m.month) AS collected
      FROM m ORDER BY m.month`);
    const dues = await all(`SELECT p.id, p.milestone, p.amount, p.due_date, b.id AS booking_id, b.booking_no, c.name AS customer_name, pr.unit_no, pj.name AS project_name,
        CASE WHEN p.due_date < CURDATE() THEN 1 ELSE 0 END AS is_overdue
      FROM payments p JOIN bookings b ON b.id = p.booking_id JOIN customers c ON c.id = b.customer_id JOIN properties pr ON pr.id = b.property_id JOIN projects pj ON pj.id = pr.project_id
      WHERE p.deleted_at IS NULL AND ${LIVE} AND p.status = 'pending' AND p.due_date <= CURDATE() + 30 ORDER BY p.due_date LIMIT 6`);
    out.sales = {
      bookings: n(k?.bookings), bookingsPrev: n(k?.bookings_prev), booked: money(k?.booked), bookedPrev: money(k?.booked_prev),
      collected: money(k?.collected), collectedPrev: money(k?.collected_prev), pending: money(k?.pending), overdue: money(k?.overdue), overdueCount: n(k?.overdue_count),
      monthly: monthly.map((x) => ({ month: String(x.month), booked: money(x.booked), collected: money(x.collected) })),
      dues: dues.map((x) => ({ ...x, id: n(x.id), booking_id: n(x.booking_id), amount: money(x.amount), is_overdue: n(x.is_overdue) })),
    };
  }

  if (can(u, 'properties.view')) {
    const rows = await all(`SELECT pr.status, COUNT(*) AS c, COALESCE(SUM(pr.base_price), 0) AS v FROM properties pr JOIN projects pj ON pj.id = pr.project_id
        WHERE pr.deleted_at IS NULL AND pj.deleted_at IS NULL GROUP BY pr.status`);
    const get = (s: string) => rows.find((x) => x.status === s);
    out.inventory = {
      projects: n(await value('SELECT COUNT(*) FROM projects WHERE deleted_at IS NULL')),
      units: rows.reduce((a, x) => a + n(x.c), 0),
      byStatus: ['available', 'reserved', 'booked', 'sold', 'on_hold'].map((s) => ({ label: s, value: n(get(s)?.c) })),
      availableValue: money(get('available')?.v),
    };
  }

  if (can(u, 'tasks.view')) {
    const c = await one(`SELECT COUNT(*) FILTER (WHERE DATE(due_at) = CURDATE()) AS today, COUNT(*) FILTER (WHERE due_at < NOW()) AS overdue, COUNT(*) FILTER (WHERE DATE(due_at) > CURDATE()) AS upcoming
        FROM tasks WHERE deleted_at IS NULL AND status IN ('open','in_progress') AND assigned_to = :me`, { me: u.id });
    const items = await all(`SELECT k.id, k.title, k.task_type, k.priority, k.due_at, l.id AS lead_id, l.name AS lead_name, c.name AS customer_name
        FROM tasks k LEFT JOIN leads l ON l.id = k.lead_id LEFT JOIN customers c ON c.id = k.customer_id
        WHERE k.deleted_at IS NULL AND k.status IN ('open','in_progress') AND k.assigned_to = :me AND DATE(k.due_at) <= CURDATE() ORDER BY k.due_at LIMIT 6`, { me: u.id });
    out.tasks = { today: n(c?.today), overdue: n(c?.overdue), upcoming: n(c?.upcoming), items: items.map((x) => ({ ...x, id: n(x.id), lead_id: x.lead_id === null ? null : n(x.lead_id) })) };
  }

  if (can(u, 'visits.view')) {
    const sc = can(u, 'visits.view_all') ? '' : ` AND (v.assigned_to = ${u.id} OR v.created_by = ${u.id})`;
    const items = await all(`SELECT v.id, v.scheduled_at, v.status, COALESCE(l.name, c.name) AS visitor, pj.name AS project_name, pr.unit_no, us.name AS assigned_name
        FROM site_visits v LEFT JOIN leads l ON l.id = v.lead_id LEFT JOIN customers c ON c.id = v.customer_id JOIN projects pj ON pj.id = v.project_id
        LEFT JOIN properties pr ON pr.id = v.property_id LEFT JOIN users us ON us.id = v.assigned_to
        WHERE v.deleted_at IS NULL AND v.status IN ('scheduled','rescheduled') AND v.scheduled_at >= CURDATE()${sc} ORDER BY v.scheduled_at LIMIT 5`);
    const week = await value(`SELECT COUNT(*) FROM site_visits v WHERE v.deleted_at IS NULL AND v.status IN ('scheduled','rescheduled') AND DATE(v.scheduled_at) BETWEEN CURDATE() AND CURDATE() + 6${sc}`);
    out.visits = { thisWeek: n(week), upcoming: items.map((x) => ({ ...x, id: n(x.id) })) };
  }

  if (can(u, 'teams.view')) out.team = (await performanceRows(r)).filter((m) => m.leads || m.bookings || m.visits).slice(0, 5);
  return out;
}

// ------------------------------------------------------------------ accounts summary
/** GET /admin/accounts/summary — income, expenses and receivables for the Accounts screen. */
export async function accountsSummary(req: Req) {
  const r = ListQuery.range(req, 'month');
  const p = { fd: day(r.from), td: day(r.to) };
  const k = await one(`SELECT
      COALESCE(SUM(e.amount) FILTER (WHERE e.entry_type = 'income'), 0) AS income,
      COALESCE(SUM(e.amount) FILTER (WHERE e.entry_type = 'expense'), 0) AS expense,
      COUNT(*) AS entries
    FROM ledger_entries e WHERE e.deleted_at IS NULL AND e.entry_date BETWEEN :fd AND :td`, p);
  const due = await one(`SELECT COALESCE(SUM(p.amount), 0) AS pending,
      COALESCE(SUM(p.amount) FILTER (WHERE p.due_date < CURDATE()), 0) AS overdue,
      COUNT(*) FILTER (WHERE p.due_date < CURDATE()) AS overdue_count
    FROM payments p JOIN bookings b ON b.id = p.booking_id
    WHERE p.deleted_at IS NULL AND b.deleted_at IS NULL AND b.status <> 'cancelled' AND p.status = 'pending'`);
  const cats = await all(`SELECT e.entry_type, e.category, COALESCE(SUM(e.amount), 0) AS total FROM ledger_entries e
    WHERE e.deleted_at IS NULL AND e.entry_date BETWEEN :fd AND :td GROUP BY 1, 2 ORDER BY 3 DESC`, p);
  return {
    range: r, income: money(k?.income), expense: money(k?.expense), net: money(n(k?.income) - n(k?.expense)), entries: n(k?.entries),
    pending: money(due?.pending), overdue: money(due?.overdue), overdueCount: n(due?.overdue_count),
    byCategory: cats.map((c) => ({ type: c.entry_type, category: c.category, total: money(c.total) })),
  };
}

// ------------------------------------------------------------------ team performance
async function performanceRows(r: ListQuery.Range) {
  const month = `${todayIst().slice(0, 7)}-01`;
  const rows = await all(`SELECT u.id, u.name, u.designation, ro.name AS role_name, tm.id AS team_id, tm.name AS team_name,
      (SELECT COUNT(*) FROM leads l WHERE l.assigned_to = u.id AND l.deleted_at IS NULL AND l.created_at BETWEEN :f AND :t) AS leads,
      (SELECT COUNT(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.assigned_to = u.id AND l.deleted_at IS NULL AND s.kind = 'open') AS open_leads,
      (SELECT COUNT(*) FROM site_visits v WHERE v.assigned_to = u.id AND v.deleted_at IS NULL AND v.status = 'completed' AND v.scheduled_at BETWEEN :f AND :t) AS visits,
      (SELECT COUNT(*) FROM bookings b WHERE b.sales_rep_id = u.id AND b.deleted_at IS NULL AND b.status <> 'cancelled' AND b.booking_date BETWEEN :fd AND :td) AS bookings,
      (SELECT COALESCE(SUM(b.agreement_value), 0) FROM bookings b WHERE b.sales_rep_id = u.id AND b.deleted_at IS NULL AND b.status <> 'cancelled' AND b.booking_date BETWEEN :fd AND :td) AS booked,
      (SELECT COUNT(*) FROM tasks k WHERE k.assigned_to = u.id AND k.deleted_at IS NULL AND k.status IN ('open','in_progress') AND k.due_at < NOW()) AS overdue_tasks,
      (SELECT COUNT(*) FROM tasks k WHERE k.assigned_to = u.id AND k.deleted_at IS NULL AND k.status = 'done' AND k.completed_at BETWEEN :f AND :t) AS done_tasks,
      (SELECT st.target_bookings FROM sales_targets st WHERE st.user_id = u.id AND st.period_month = :m) AS target_bookings,
      (SELECT st.target_value FROM sales_targets st WHERE st.user_id = u.id AND st.period_month = :m) AS target_value,
      (SELECT COALESCE(SUM(b.agreement_value), 0) FROM bookings b WHERE b.sales_rep_id = u.id AND b.deleted_at IS NULL AND b.status <> 'cancelled' AND to_char(b.booking_date, 'YYYY-MM') = :mm) AS month_value,
      (SELECT COUNT(*) FROM bookings b WHERE b.sales_rep_id = u.id AND b.deleted_at IS NULL AND b.status <> 'cancelled' AND to_char(b.booking_date, 'YYYY-MM') = :mm) AS month_bookings
    FROM users u JOIN roles ro ON ro.id = u.role_id LEFT JOIN teams tm ON tm.id = u.team_id
    WHERE u.deleted_at IS NULL AND u.is_active = 1
    ORDER BY booked DESC, bookings DESC, visits DESC, leads DESC, u.name`,
    { f: r.from, t: r.to, fd: day(r.from), td: day(r.to), m: month, mm: month.slice(0, 7) });
  return rows.map((x) => ({
    user_id: n(x.id), name: x.name, designation: x.designation, role_name: x.role_name, team_id: x.team_id === null ? null : n(x.team_id), team_name: x.team_name,
    leads: n(x.leads), open_leads: n(x.open_leads), visits: n(x.visits), bookings: n(x.bookings), booked: money(x.booked), conversion: pct(n(x.bookings), n(x.leads)),
    overdue_tasks: n(x.overdue_tasks), done_tasks: n(x.done_tasks),
    target_bookings: x.target_bookings === null ? null : n(x.target_bookings), target_value: x.target_value === null ? null : money(x.target_value),
    month_bookings: n(x.month_bookings), month_value: money(x.month_value),
    achievement: x.target_value && n(x.target_value) > 0 ? pct(n(x.month_value), n(x.target_value)) : null,
  }));
}

export async function teamPerformance(req: Req) {
  const r = ListQuery.range(req, '30d');
  let members = await performanceRows(r);
  const team = req.query('team');
  if (/^\d+$/.test(team)) members = members.filter((m) => m.team_id === Number(team));
  const teams = new Map<string, { team_id: number | null; name: string; members: number; leads: number; visits: number; bookings: number; booked: number }>();
  for (const m of members) {
    const key = String(m.team_id ?? 'none');
    const t = teams.get(key) ?? { team_id: m.team_id, name: m.team_name ?? 'No team', members: 0, leads: 0, visits: 0, bookings: 0, booked: 0 };
    t.members++;
    t.leads += m.leads;
    t.visits += m.visits;
    t.bookings += m.bookings;
    t.booked += m.booked;
    teams.set(key, t);
  }
  const sum = (k: 'leads' | 'visits' | 'bookings' | 'booked' | 'overdue_tasks') => members.reduce((a, m) => a + m[k], 0);
  return {
    range: r, members, teams: [...teams.values()].sort((a, b) => b.booked - a.booked),
    totals: { leads: sum('leads'), visits: sum('visits'), bookings: sum('bookings'), booked: money(sum('booked')), overdue_tasks: sum('overdue_tasks'), conversion: pct(sum('bookings'), sum('leads')) },
  };
}

// ------------------------------------------------------------------ reports
interface Col { key: string; label: string; kind?: 'number' | 'money' | 'percent' }
interface Report { title: string; columns: Col[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> }

const REPORTS: Record<string, (r: ListQuery.Range, u: AdminUser) => Promise<Report>> = {
  async 'lead-sources'(r, u) {
    const rows = await all(`SELECT COALESCE(s.name, 'Not set') AS source, COUNT(*) AS leads,
        COUNT(*) FILTER (WHERE st.kind = 'won') AS won, COUNT(*) FILTER (WHERE st.kind = 'lost') AS lost, COUNT(*) FILTER (WHERE st.kind = 'open') AS open
      FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id LEFT JOIN lead_sources s ON s.id = l.source_id
      WHERE l.deleted_at IS NULL AND l.created_at BETWEEN :f AND :t${leadScope(u)} GROUP BY 1 ORDER BY 2 DESC`, { f: r.from, t: r.to });
    const data = rows.map((x) => ({ source: x.source, leads: n(x.leads), open: n(x.open), won: n(x.won), lost: n(x.lost), conversion: pct(n(x.won), n(x.leads)) }));
    const tot = data.reduce((a, x) => ({ leads: a.leads + x.leads, open: a.open + x.open, won: a.won + x.won, lost: a.lost + x.lost }), { leads: 0, open: 0, won: 0, lost: 0 });
    return { title: 'Leads By Source', columns: [{ key: 'source', label: 'Source' }, { key: 'leads', label: 'Leads', kind: 'number' }, { key: 'open', label: 'Open', kind: 'number' }, { key: 'won', label: 'Booked', kind: 'number' }, { key: 'lost', label: 'Lost', kind: 'number' }, { key: 'conversion', label: 'Conversion', kind: 'percent' }],
      rows: data, totals: { source: 'Total', ...tot, conversion: pct(tot.won, tot.leads) } };
  },
  async 'lead-campaigns'(r, u) {
    const rows = await all(`SELECT COALESCE(NULLIF(l.utm_campaign, ''), '(No Campaign)') AS campaign,
        string_agg(DISTINCT COALESCE(NULLIF(concat_ws(' / ', NULLIF(l.utm_source, ''), NULLIF(l.utm_medium, '')), ''), COALESCE(s.name, '—')), ', ') AS channel,
        COUNT(*) AS leads, COUNT(*) FILTER (WHERE st.kind = 'open') AS open, COUNT(*) FILTER (WHERE st.kind = 'won') AS won, COUNT(*) FILTER (WHERE st.kind = 'lost') AS lost,
        COALESCE(SUM((SELECT COALESCE(SUM(b.agreement_value), 0) FROM bookings b WHERE b.lead_id = l.id AND b.deleted_at IS NULL AND b.status <> 'cancelled')), 0) AS booked
      FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id LEFT JOIN lead_sources s ON s.id = l.source_id
      WHERE l.deleted_at IS NULL AND l.created_at BETWEEN :f AND :t${leadScope(u)} GROUP BY 1 ORDER BY (COALESCE(NULLIF(l.utm_campaign, ''), '(No Campaign)') = '(No Campaign)'), 3 DESC`, { f: r.from, t: r.to });
    const data = rows.map((x) => ({ campaign: x.campaign, channel: x.channel, leads: n(x.leads), open: n(x.open), won: n(x.won), lost: n(x.lost), conversion: pct(n(x.won), n(x.leads)), booked: money(x.booked) }));
    const tot = data.reduce((a, x) => ({ leads: a.leads + x.leads, open: a.open + x.open, won: a.won + x.won, lost: a.lost + x.lost, booked: a.booked + x.booked }), { leads: 0, open: 0, won: 0, lost: 0, booked: 0 });
    return { title: 'Leads By Campaign', columns: [{ key: 'campaign', label: 'Campaign' }, { key: 'channel', label: 'Source / Medium' }, { key: 'leads', label: 'Leads', kind: 'number' }, { key: 'open', label: 'Open', kind: 'number' }, { key: 'won', label: 'Booked', kind: 'number' }, { key: 'lost', label: 'Lost', kind: 'number' }, { key: 'conversion', label: 'Conversion', kind: 'percent' }, { key: 'booked', label: 'Booking Value', kind: 'money' }],
      rows: data, totals: { campaign: 'Total', ...tot, booked: money(tot.booked), conversion: pct(tot.won, tot.leads) } };
  },
  async pipeline(_r, u) {
    const rows = await all(`SELECT st.name AS stage, st.kind, st.probability, COUNT(l.id) AS leads, COALESCE(SUM(COALESCE(l.budget_max, l.budget_min, 0)), 0) AS value
      FROM pipeline_stages st LEFT JOIN leads l ON l.stage_id = st.id AND l.deleted_at IS NULL${leadScope(u)}
      WHERE st.is_active = 1 GROUP BY st.id ORDER BY st.sort_order, st.id`);
    const data = rows.map((x) => ({ stage: x.stage, kind: x.kind, probability: n(x.probability), leads: n(x.leads), value: money(x.value), weighted: money((n(x.value) * n(x.probability)) / 100) }));
    return { title: 'Pipeline By Stage (Current)', columns: [{ key: 'stage', label: 'Stage' }, { key: 'leads', label: 'Leads', kind: 'number' }, { key: 'probability', label: 'Probability', kind: 'percent' }, { key: 'value', label: 'Budget Value', kind: 'money' }, { key: 'weighted', label: 'Weighted Value', kind: 'money' }],
      rows: data, totals: { stage: 'Total', leads: data.reduce((a, x) => a + x.leads, 0), value: money(data.reduce((a, x) => a + x.value, 0)), weighted: money(data.reduce((a, x) => a + x.weighted, 0)) } };
  },
  async 'sales-by-project'(r) {
    const rows = await all(`SELECT pj.name AS project, COUNT(b.id) AS bookings, COALESCE(SUM(b.agreement_value), 0) AS value,
        COALESCE(SUM((SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.booking_id = b.id AND p.deleted_at IS NULL AND p.status = 'paid')), 0) AS collected,
        COALESCE(SUM((SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.booking_id = b.id AND p.deleted_at IS NULL AND p.status = 'pending')), 0) AS pending
      FROM bookings b JOIN properties pr ON pr.id = b.property_id JOIN projects pj ON pj.id = pr.project_id
      WHERE b.deleted_at IS NULL AND b.status <> 'cancelled' AND b.booking_date BETWEEN :fd AND :td GROUP BY pj.name ORDER BY value DESC`, { fd: day(r.from), td: day(r.to) });
    const data = rows.map((x) => ({ project: x.project, bookings: n(x.bookings), value: money(x.value), collected: money(x.collected), pending: money(x.pending) }));
    const s = (k: 'bookings' | 'value' | 'collected' | 'pending') => data.reduce((a, x) => a + x[k], 0);
    return { title: 'Sales By Project', columns: [{ key: 'project', label: 'Project' }, { key: 'bookings', label: 'Bookings', kind: 'number' }, { key: 'value', label: 'Agreement Value', kind: 'money' }, { key: 'collected', label: 'Collected', kind: 'money' }, { key: 'pending', label: 'Pending', kind: 'money' }],
      rows: data, totals: { project: 'Total', bookings: s('bookings'), value: money(s('value')), collected: money(s('collected')), pending: money(s('pending')) } };
  },
  async 'sales-by-rep'(r) {
    const data = (await performanceRows(r)).map((m) => ({ name: m.name, team: m.team_name ?? '—', leads: m.leads, visits: m.visits, bookings: m.bookings, booked: m.booked, conversion: m.conversion }));
    return { title: 'Sales By Salesperson', columns: [{ key: 'name', label: 'Salesperson' }, { key: 'team', label: 'Team' }, { key: 'leads', label: 'Leads', kind: 'number' }, { key: 'visits', label: 'Visits Done', kind: 'number' }, { key: 'bookings', label: 'Bookings', kind: 'number' }, { key: 'booked', label: 'Booking Value', kind: 'money' }, { key: 'conversion', label: 'Conversion', kind: 'percent' }],
      rows: data, totals: { name: 'Total', leads: data.reduce((a, x) => a + x.leads, 0), visits: data.reduce((a, x) => a + x.visits, 0), bookings: data.reduce((a, x) => a + x.bookings, 0), booked: money(data.reduce((a, x) => a + x.booked, 0)) } };
  },
  async collections() {
    const rows = await all(`${MONTHS} SELECT m.month,
        (SELECT COALESCE(SUM(b.agreement_value), 0) FROM bookings b WHERE b.deleted_at IS NULL AND b.status <> 'cancelled' AND to_char(b.booking_date, 'YYYY-MM') = m.month) AS booked,
        (SELECT COALESCE(SUM(e.amount), 0) FROM ledger_entries e WHERE e.deleted_at IS NULL AND e.entry_type = 'income' AND to_char(e.entry_date, 'YYYY-MM') = m.month) AS income,
        (SELECT COALESCE(SUM(e.amount), 0) FROM ledger_entries e WHERE e.deleted_at IS NULL AND e.entry_type = 'expense' AND to_char(e.entry_date, 'YYYY-MM') = m.month) AS expense
      FROM m ORDER BY m.month`);
    const data = rows.map((x) => ({ month: x.month, booked: money(x.booked), income: money(x.income), expense: money(x.expense), net: money(n(x.income) - n(x.expense)) }));
    const s = (k: 'booked' | 'income' | 'expense' | 'net') => money(data.reduce((a, x) => a + x[k], 0));
    return { title: 'Bookings, Income And Expenses — Last 12 Months', columns: [{ key: 'month', label: 'Month' }, { key: 'booked', label: 'Booking Value', kind: 'money' }, { key: 'income', label: 'Income', kind: 'money' }, { key: 'expense', label: 'Expenses', kind: 'money' }, { key: 'net', label: 'Net', kind: 'money' }],
      rows: data, totals: { month: 'Total', booked: s('booked'), income: s('income'), expense: s('expense'), net: s('net') } };
  },
  async inventory() {
    const rows = await all(`SELECT pj.name AS project, COUNT(pr.id) AS units,
        COUNT(pr.id) FILTER (WHERE pr.status = 'available') AS available, COUNT(pr.id) FILTER (WHERE pr.status = 'reserved') AS reserved, COUNT(pr.id) FILTER (WHERE pr.status = 'on_hold') AS held,
        COUNT(pr.id) FILTER (WHERE pr.status = 'booked') AS booked, COUNT(pr.id) FILTER (WHERE pr.status = 'sold') AS sold,
        COALESCE(SUM(pr.base_price) FILTER (WHERE pr.status = 'available'), 0) AS available_value
      FROM projects pj LEFT JOIN properties pr ON pr.project_id = pj.id AND pr.deleted_at IS NULL WHERE pj.deleted_at IS NULL GROUP BY pj.name ORDER BY pj.name`);
    const data = rows.map((x) => ({ project: x.project, units: n(x.units), available: n(x.available), reserved: n(x.reserved), held: n(x.held), booked: n(x.booked), sold: n(x.sold), available_value: money(x.available_value), sold_pct: pct(n(x.booked) + n(x.sold), n(x.units)) }));
    const s = (k: 'units' | 'available' | 'reserved' | 'held' | 'booked' | 'sold' | 'available_value') => data.reduce((a, x) => a + x[k], 0);
    return { title: 'Inventory Status By Project', columns: [{ key: 'project', label: 'Project' }, { key: 'units', label: 'Units', kind: 'number' }, { key: 'available', label: 'Available', kind: 'number' }, { key: 'reserved', label: 'Reserved', kind: 'number' }, { key: 'held', label: 'On Hold', kind: 'number' }, { key: 'booked', label: 'Booked', kind: 'number' }, { key: 'sold', label: 'Sold', kind: 'number' }, { key: 'sold_pct', label: 'Sold %', kind: 'percent' }, { key: 'available_value', label: 'Available Value', kind: 'money' }],
      rows: data, totals: { project: 'Total', units: s('units'), available: s('available'), reserved: s('reserved'), held: s('held'), booked: s('booked'), sold: s('sold'), sold_pct: pct(s('booked') + s('sold'), s('units')), available_value: money(s('available_value')) } };
  },
  async visits(r) {
    const rows = await all(`SELECT pj.name AS project, COUNT(v.id) AS visits, COUNT(v.id) FILTER (WHERE v.status = 'completed') AS completed,
        COUNT(v.id) FILTER (WHERE v.status = 'no_show') AS no_show, COUNT(v.id) FILTER (WHERE v.status = 'cancelled') AS cancelled,
        COUNT(v.id) FILTER (WHERE v.outcome = 'booked') AS booked, COUNT(v.id) FILTER (WHERE v.outcome = 'interested') AS interested
      FROM site_visits v JOIN projects pj ON pj.id = v.project_id WHERE v.deleted_at IS NULL AND v.scheduled_at BETWEEN :f AND :t GROUP BY pj.name ORDER BY visits DESC`, { f: r.from, t: r.to });
    const data = rows.map((x) => ({ project: x.project, visits: n(x.visits), completed: n(x.completed), no_show: n(x.no_show), cancelled: n(x.cancelled), interested: n(x.interested), booked: n(x.booked), conversion: pct(n(x.booked), n(x.completed)) }));
    return { title: 'Site Visits By Project', columns: [{ key: 'project', label: 'Project' }, { key: 'visits', label: 'Visits', kind: 'number' }, { key: 'completed', label: 'Completed', kind: 'number' }, { key: 'no_show', label: 'No-Show', kind: 'number' }, { key: 'cancelled', label: 'Cancelled', kind: 'number' }, { key: 'interested', label: 'Interested', kind: 'number' }, { key: 'booked', label: 'Booked', kind: 'number' }, { key: 'conversion', label: 'Visit → Booking', kind: 'percent' }], rows: data };
  },
  async tasks(r) {
    const rows = await all(`SELECT u.name, COUNT(k.id) FILTER (WHERE k.status IN ('open','in_progress')) AS open,
        COUNT(k.id) FILTER (WHERE k.status IN ('open','in_progress') AND k.due_at < NOW()) AS overdue,
        COUNT(k.id) FILTER (WHERE k.status = 'done' AND k.completed_at BETWEEN :f AND :t) AS done,
        COUNT(k.id) FILTER (WHERE k.status = 'done' AND k.completed_at BETWEEN :f AND :t AND k.completed_at <= k.due_at) AS on_time
      FROM users u LEFT JOIN tasks k ON k.assigned_to = u.id AND k.deleted_at IS NULL WHERE u.deleted_at IS NULL AND u.is_active = 1 GROUP BY u.id, u.name ORDER BY overdue DESC, open DESC, u.name`, { f: r.from, t: r.to });
    const data = rows.map((x) => ({ name: x.name, open: n(x.open), overdue: n(x.overdue), done: n(x.done), on_time: pct(n(x.on_time), n(x.done)) }));
    return { title: 'Tasks & Follow-Ups By Person', columns: [{ key: 'name', label: 'Person' }, { key: 'open', label: 'Open', kind: 'number' }, { key: 'overdue', label: 'Overdue', kind: 'number' }, { key: 'done', label: 'Completed In Period', kind: 'number' }, { key: 'on_time', label: 'On Time', kind: 'percent' }], rows: data };
  },
};

export const REPORT_TYPES = Object.keys(REPORTS);

async function build(req: Req): Promise<Report> {
  const fn = REPORTS[req.params.type];
  if (!fn) throw HttpError.notFound('Report');
  return fn(ListQuery.range(req, '90d'), currentUser()!);
}

export async function report(req: Req) {
  return build(req);
}

export async function exportReport(req: Req) {
  const rep = await build(req);
  const rows = rep.rows.map((r) => rep.columns.map((c) => r[c.key] as unknown));
  if (rep.totals) rows.push(rep.columns.map((c) => (rep.totals![c.key] ?? '') as unknown));
  await Audit.log('exported', 'reports', req.params.type, `Exported Report: ${rep.title}`);
  Exporter.send(req.res, req.query('format', 'csv'), `report-${req.params.type}`, rep.columns.map((c) => c.label), rows);
  return HANDLED;
}
