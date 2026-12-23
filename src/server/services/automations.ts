import { all, insert, one, run, value, type Row } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import { notify, usersWith } from '../core/notifier.js';

/**
 * Automation workflows: when something happens to a lead (created, moved to a stage, site visit booked or done,
 * booking made, or no activity for N days), run a list of steps — wait, send a template, create a follow-up task,
 * notify people, move the stage or assign an owner. Each event runs a workflow once per lead. Runs stop by themselves
 * when the lead is won or lost (unless the workflow is about that), so nobody gets a nurture message after buying.
 */

export const TRIGGERS = ['lead_created', 'stage_changed', 'visit_scheduled', 'visit_completed', 'booking_created', 'lead_inactive'] as const;
export type Trigger = (typeof TRIGGERS)[number];
export const STEP_TYPES = ['wait', 'send', 'task', 'notify', 'stage', 'assign'] as const;
const TASK_TYPES = ['call', 'meeting', 'follow_up', 'email', 'whatsapp', 'site_visit', 'document', 'other'];

export interface Step { type: (typeof STEP_TYPES)[number]; minutes?: number; template_id?: number; title?: string; task_type?: string; due_hours?: number; to?: 'owner' | 'managers'; message?: string; stage_id?: number; user_id?: number }
export interface TriggerConfig { source_ids?: number[]; channels?: string[]; project_ids?: number[]; stage_id?: number; days?: number; continue_when_closed?: boolean }

const asArr = (v: unknown): any[] => (Array.isArray(v) ? v : typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return []; } })() : []);
const asObj = (v: unknown): Record<string, any> => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return {}; } })() : (v as Record<string, any>) ?? {});
const ints = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 100) : []);

/** Validates and cleans a workflow definition (throws a 422 with field messages). */
export async function cleanDefinition(trigger: string, cfgIn: unknown, stepsIn: unknown): Promise<{ trigger_config: TriggerConfig; steps: Step[] }> {
  if (!(TRIGGERS as readonly string[]).includes(trigger)) throw HttpError.validation({ trigger_type: 'Choose What Starts The Workflow.' });
  const c = asObj(cfgIn);
  const cfg: TriggerConfig = {};
  if (ints(c.source_ids).length) cfg.source_ids = ints(c.source_ids);
  if (Array.isArray(c.channels) && c.channels.length) cfg.channels = c.channels.map(String).slice(0, 20);
  if (ints(c.project_ids).length) cfg.project_ids = ints(c.project_ids);
  if (trigger === 'stage_changed') {
    if (!Number(c.stage_id) || !(await value('SELECT 1 FROM pipeline_stages WHERE id = :id', { id: Number(c.stage_id) }))) throw HttpError.validation({ trigger_config: 'Choose The Stage That Starts It.' });
    cfg.stage_id = Number(c.stage_id);
  }
  if (trigger === 'lead_inactive') {
    const d = Number(c.days);
    if (!Number.isInteger(d) || d < 1 || d > 180) throw HttpError.validation({ trigger_config: 'Enter 1 To 180 Days Without Activity.' });
    cfg.days = d;
  }
  if (c.continue_when_closed) cfg.continue_when_closed = true;
  const raw = asArr(stepsIn);
  if (!raw.length) throw HttpError.validation({ steps: 'Add At Least One Step.' });
  if (raw.length > 20) throw HttpError.validation({ steps: 'Use At Most 20 Steps.' });
  const steps: Step[] = [];
  for (const [i, s] of raw.entries()) {
    const at = `Step ${i + 1}: `;
    const t = String(s?.type ?? '');
    if (t === 'wait') {
      const m = Number(s.minutes);
      if (!Number.isInteger(m) || m < 1 || m > 60 * 24 * 90) throw HttpError.validation({ steps: `${at}Wait Between 1 Minute And 90 Days.` });
      steps.push({ type: 'wait', minutes: m });
    } else if (t === 'send') {
      const tp = await one('SELECT id, is_active FROM campaign_templates WHERE id = :id AND deleted_at IS NULL', { id: Number(s.template_id) || 0 });
      if (!tp || !Number(tp.is_active)) throw HttpError.validation({ steps: `${at}Choose An Active Template.` });
      steps.push({ type: 'send', template_id: Number(tp.id) });
    } else if (t === 'task') {
      const title = String(s.title ?? '').trim().slice(0, 160);
      if (!title) throw HttpError.validation({ steps: `${at}Give The Task A Title.` });
      const due = Number(s.due_hours ?? 24);
      steps.push({ type: 'task', title, task_type: TASK_TYPES.includes(String(s.task_type)) ? String(s.task_type) : 'follow_up', due_hours: Number.isFinite(due) && due >= 0 && due <= 24 * 60 ? due : 24 });
    } else if (t === 'notify') {
      const message = String(s.message ?? '').trim().slice(0, 200);
      if (!message) throw HttpError.validation({ steps: `${at}Write The Notification.` });
      steps.push({ type: 'notify', to: s.to === 'managers' ? 'managers' : 'owner', message });
    } else if (t === 'stage') {
      if (!(await value('SELECT 1 FROM pipeline_stages WHERE id = :id AND is_active = 1', { id: Number(s.stage_id) || 0 }))) throw HttpError.validation({ steps: `${at}Choose An Active Stage.` });
      steps.push({ type: 'stage', stage_id: Number(s.stage_id) });
    } else if (t === 'assign') {
      if (!(await value('SELECT 1 FROM users WHERE id = :id AND is_active = 1 AND deleted_at IS NULL', { id: Number(s.user_id) || 0 }))) throw HttpError.validation({ steps: `${at}Choose An Active User.` });
      steps.push({ type: 'assign', user_id: Number(s.user_id) });
    } else throw HttpError.validation({ steps: `${at}Unknown Step.` });
  }
  if (steps.every((s) => s.type === 'wait')) throw HttpError.validation({ steps: 'Add A Step That Does Something, Not Only Waits.' });
  return { trigger_config: cfg, steps };
}

function matches(cfg: TriggerConfig, lead: Row, extra: { stage_id?: number }): boolean {
  if (cfg.source_ids?.length && !cfg.source_ids.includes(Number(lead.source_id))) return false;
  if (cfg.channels?.length && !cfg.channels.includes(String(lead.origin_channel ?? 'manual'))) return false;
  if (cfg.project_ids?.length && !cfg.project_ids.includes(Number(lead.project_id))) return false;
  if (cfg.stage_id && Number(extra.stage_id ?? lead.stage_id) !== cfg.stage_id) return false;
  return true;
}

/**
 * Called when something happens to a lead. Never throws: an automation problem must not break saving a lead.
 * `key` makes the event unique (e.g. the stage id), so a workflow runs once per lead per event.
 */
export async function fire(trigger: Trigger, leadId: number | null | undefined, key: string, extra: { stage_id?: number } = {}): Promise<void> {
  if (!leadId) return;
  try {
    const autos = await all(`SELECT id, trigger_config FROM automations WHERE enabled = 1 AND deleted_at IS NULL AND trigger_type = :t`, { t: trigger });
    if (!autos.length) return;
    const lead = await one('SELECT id, source_id, origin_channel, project_id, stage_id FROM leads WHERE id = :id AND deleted_at IS NULL', { id: leadId });
    if (!lead) return;
    const started: number[] = [];
    for (const a of autos) {
      if (!matches(asObj(a.trigger_config), lead, extra)) continue;
      const r = await run(`INSERT INTO automation_runs (automation_id, lead_id, trigger_key, next_run_at) VALUES (:a, :l, :k, NOW()) ON CONFLICT DO NOTHING RETURNING id`, { a: a.id, l: leadId, k: `${trigger}:${key}`.slice(0, 120) });
      if (r.insertId) started.push(r.insertId);
    }
    // Steps up to the first wait run straight away, after the request that fired them has finished.
    for (const id of started) setImmediate(() => void processRun(id).catch(() => undefined));
  } catch (e) {
    console.error('[aarna] automation trigger failed:', (e as Error).message);
  }
}

const log = (entry: string) => JSON.stringify([{ at: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' '), entry: entry.slice(0, 300) }]);

/** Runs a workflow run from its current step until it has to wait, finishes or fails. */
export async function processRun(runId: number): Promise<void> {
  // Claim the run (another worker can't take it while we move it on).
  const claimed = await one(`UPDATE automation_runs SET next_run_at = NOW() + INTERVAL '10 minutes' WHERE id = :id AND status = 'waiting' AND next_run_at <= NOW() RETURNING *`, { id: runId });
  if (!claimed) return;
  const a = await one('SELECT * FROM automations WHERE id = :id', { id: claimed.automation_id });
  const steps = asArr(a?.steps) as Step[];
  const cfg = asObj(a?.trigger_config) as TriggerConfig;
  let i = Number(claimed.step_index);
  const finish = async (status: 'completed' | 'failed' | 'cancelled', why: string) => run(`UPDATE automation_runs SET status = :s, step_index = :i, log = log || CAST(:l AS jsonb) WHERE id = :id`, { id: runId, s: status, i, l: log(why) });
  if (!a || a.deleted_at || !Number(a.enabled)) return void (await finish('cancelled', 'Workflow Switched Off.'));
  try {
    for (; i < steps.length; i++) {
      const lead = await one(`SELECT l.*, st.kind AS stage_kind FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id WHERE l.id = :id AND l.deleted_at IS NULL`, { id: claimed.lead_id });
      if (!lead) return void (await finish('cancelled', 'Lead Deleted.'));
      const closed = lead.stage_kind === 'won' || lead.stage_kind === 'lost';
      if (closed && !cfg.continue_when_closed && !['booking_created'].includes(a.trigger_type) && !(a.trigger_type === 'stage_changed' && Number(cfg.stage_id) === Number(lead.stage_id)))
        return void (await finish('cancelled', `Stopped: Lead Is ${lead.stage_kind === 'won' ? 'Won' : 'Lost'}.`));
      const s = steps[i];
      let done = '';
      if (s.type === 'wait') {
        await run(`UPDATE automation_runs SET step_index = :i, next_run_at = NOW() + make_interval(mins => :m), log = log || CAST(:l AS jsonb) WHERE id = :id`, { id: runId, i: i + 1, m: s.minutes, l: log(`Waiting ${s.minutes} Minute(s).`) });
        return;
      } else if (s.type === 'send') {
        const { sendForAutomation } = await import('./campaigns.js');
        done = await sendForAutomation(runId, Number(s.template_id), Number(lead.id));
      } else if (s.type === 'task') {
        await insert('tasks', {
          title: s.title, task_type: s.task_type ?? 'follow_up', priority: 'medium', status: 'open', lead_id: lead.id, assigned_to: lead.assigned_to ?? null,
          due_at: new Date(Date.now() + 5.5 * 3600e3 + (s.due_hours ?? 24) * 3600e3).toISOString().slice(0, 19).replace('T', ' '), description: `Created By Workflow “${a.name}”.`, created_by: null,
        });
        if (lead.assigned_to) await notify(Number(lead.assigned_to), 'task_assigned', `Task: ${s.title}`, `${lead.name} · From Workflow “${a.name}”`, `/admin/leads/${lead.id}`);
        done = `Task Created: ${s.title}`;
      } else if (s.type === 'notify') {
        const to = s.to === 'managers' ? await usersWith('leads.view_all') : lead.assigned_to ? [Number(lead.assigned_to)] : await usersWith('leads.assign');
        await notify(to, 'automation', s.message!.replace(/\{\{\s*name\s*\}\}/gi, lead.name), `${lead.name} · Workflow “${a.name}”`, `/admin/leads/${lead.id}`);
        done = 'Notification Sent';
      } else if (s.type === 'stage') {
        if (Number(lead.stage_id) !== Number(s.stage_id)) {
          const st = await one('SELECT name FROM pipeline_stages WHERE id = :id', { id: s.stage_id });
          await run('UPDATE leads SET stage_id = :s, updated_at = NOW() WHERE id = :id', { id: lead.id, s: s.stage_id });
          await run(`INSERT INTO lead_activities (lead_id, type, body, user_id) VALUES (:l, 'stage_change', :b, NULL)`, { l: lead.id, b: `Moved To ${st?.name} By Workflow “${a.name}”.` });
        }
        done = 'Stage Changed';
      } else if (s.type === 'assign') {
        if (Number(lead.assigned_to ?? 0) !== Number(s.user_id)) {
          await run('UPDATE leads SET assigned_to = :u, updated_at = NOW() WHERE id = :id', { id: lead.id, u: s.user_id });
          await run(`INSERT INTO lead_activities (lead_id, type, body, user_id) VALUES (:l, 'assignment', :b, NULL)`, { l: lead.id, b: `Assigned By Workflow “${a.name}”.` });
          await notify(Number(s.user_id), 'lead_assigned', `Lead Assigned: ${lead.name}`, `By Workflow “${a.name}”`, `/admin/leads/${lead.id}`);
        }
        done = 'Owner Assigned';
      }
      await run(`UPDATE automation_runs SET step_index = :i, log = log || CAST(:l AS jsonb) WHERE id = :id`, { id: runId, i: i + 1, l: log(`Step ${i + 1}: ${done}`) });
    }
    await finish('completed', 'Finished.');
  } catch (e) {
    await finish('failed', `Step ${i + 1} Failed: ${(e as Error).message}`);
  }
}

/** Moves on every run whose wait is over. */
export async function processDue(limit = 100): Promise<number> {
  const due = await all(`SELECT id FROM automation_runs WHERE status = 'waiting' AND next_run_at <= NOW() ORDER BY next_run_at LIMIT :n`, { n: limit });
  for (const r of due) await processRun(Number(r.id));
  return due.length;
}

/** "No activity for N days" workflows: checked by the background job; at most once per lead per quiet spell. */
export async function scanInactive(): Promise<void> {
  const autos = await all(`SELECT id, trigger_config FROM automations WHERE enabled = 1 AND deleted_at IS NULL AND trigger_type = 'lead_inactive'`);
  for (const a of autos) {
    const days = Number(asObj(a.trigger_config).days) || 7;
    const leads = await all(`SELECT l.id, COALESCE(l.last_activity_at, l.created_at) AS since FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id
        WHERE l.deleted_at IS NULL AND st.kind = 'open' AND COALESCE(l.last_activity_at, l.created_at) < NOW() - make_interval(days => :d) LIMIT 500`, { d: days });
    for (const l of leads) await fire('lead_inactive', Number(l.id), `since:${String(l.since).slice(0, 10)}`);
  }
}
