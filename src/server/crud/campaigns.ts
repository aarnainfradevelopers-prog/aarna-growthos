import { all, one, value } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import * as Automations from '../services/automations.js';
import * as C from '../services/campaigns.js';
import type { Resource } from './engine.js';

/** Campaigns & Automations records, served by the generic CRUD engine (list, search, filters, export, delete). */

const inList = (v: readonly string[]) => `in:${v.join(',')}`;
const label = (s: string | null | undefined) => (s ? s.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : '');
const perms = { view: 'campaigns.view', create: 'campaigns.manage', edit: 'campaigns.manage', delete: 'campaigns.manage', export: 'campaigns.view' };
const jsonText = (v: unknown, fallback: unknown) => JSON.stringify(v ?? fallback);
const FIELD_KEYS = C.FIELDS as readonly string[];

export const templates: Resource = {
  name: 'campaign-templates', table: 'campaign_templates', label: 'Template', perms,
  select: `SELECT t.*, u.name AS created_by_name,
      (SELECT COUNT(*) FROM campaigns c WHERE c.template_id = t.id AND c.deleted_at IS NULL) AS campaigns
    FROM campaign_templates t LEFT JOIN users u ON u.id = t.created_by`,
  fields: {
    channel: inList(C.CHANNELS), name: 'string:120', subject: 'string:200', body: 'text:20000', provider_ref: 'string:120', language: 'string:10',
    variables: 'json', dlt_template_id: 'string:40', voice_settings: 'json', is_active: 'bool',
  },
  required: ['channel', 'name'],
  search: ['t.name', 't.subject', 't.provider_ref'],
  filters: { channel: { col: 't.channel', kind: 'enum', values: C.CHANNELS }, active: { col: 't.is_active', kind: 'bool' } },
  sorts: { newest: 't.created_at DESC', name: 't.name ASC' },
  defaultSort: 't.created_at DESC',
  numbers: ['campaigns', 'is_active'],
  title: (r) => String(r.name ?? 'Template'),
  lookup: { label: "t.name || ' · ' || upper(t.channel)", sub: 't.provider_ref', where: 't.is_active = 1' },
  prepare: async (d, ctx) => {
    const channel = (d.channel ?? ctx.before?.channel) as C.Channel;
    if (ctx.before && d.channel && d.channel !== ctx.before.channel && Number(ctx.before.campaigns) > 0) throw HttpError.validation({ channel: 'This Template Is Used By Campaigns; Its Channel Cannot Change.' });
    if (d.variables !== undefined) {
      const vars = Array.isArray(d.variables) ? d.variables : [];
      if (channel === 'sms') {
        for (const m of vars) if (!m || !/^[A-Za-z0-9_]{1,30}$/.test(String(m.var ?? '')) || !FIELD_KEYS.includes(String(m.field))) throw HttpError.validation({ variables: 'Each SMS Variable Needs A Name (As In MSG91, Like var1) And A CRM Field.' });
      } else if (vars.some((k: unknown) => !FIELD_KEYS.includes(String(k)))) throw HttpError.validation({ variables: 'Choose A CRM Field For Each Variable.' });
      if (vars.length > 10) throw HttpError.validation({ variables: 'Use At Most 10 Variables.' });
      d.variables = jsonText(vars, []);
    } else if (!ctx.before) d.variables = '[]';
    if (d.voice_settings !== undefined) {
      const v = d.voice_settings ?? {};
      const out: Record<string, unknown> = {};
      if (v.first_sentence) out.first_sentence = String(v.first_sentence).slice(0, 300);
      if (v.voice) out.voice = String(v.voice).slice(0, 60);
      if (v.language) out.language = String(v.language).slice(0, 10);
      if (v.max_minutes) out.max_minutes = Math.min(30, Math.max(1, Number(v.max_minutes) || 5));
      d.voice_settings = jsonText(out, {});
    } else if (!ctx.before) d.voice_settings = '{}';
    if (d.provider_ref && channel === 'whatsapp' && !/^[a-z0-9_]{1,512}$/.test(String(d.provider_ref))) throw HttpError.validation({ provider_ref: 'WhatsApp Template Names Use Lower-Case Letters, Digits And _.' });
    if (d.dlt_template_id && !/^\d{10,25}$/.test(String(d.dlt_template_id))) throw HttpError.validation({ dlt_template_id: 'The DLT Template ID Is A 19-Digit Number.' });
    const merged = { ...(ctx.before ?? {}), ...d, channel };
    const problem = C.templateProblem(merged as never);
    if (problem) throw HttpError.validation({ [channel === 'email' ? 'body' : channel === 'voice' ? 'body' : 'provider_ref']: problem });
    if (!ctx.before) d.is_active ??= 1;
    return d;
  },
  guardDelete: async (r) => (await value(`SELECT 1 FROM campaigns WHERE template_id = :id AND deleted_at IS NULL AND status IN ('scheduled','sending','paused') LIMIT 1`, { id: r.id })
    ? 'A Scheduled Or Running Campaign Uses This Template. Cancel It First, Or Archive The Template.' : null),
  exportCols: [['Name', (r) => r.name], ['Channel', (r) => C.CHANNEL_LABEL[r.channel as C.Channel]], ['Subject', (r) => r.subject], ['Provider Template', (r) => r.provider_ref], ['Active', (r) => (Number(r.is_active) ? 'Yes' : 'No')], ['Campaigns', (r) => Number(r.campaigns)]],
};

export const audiences: Resource = {
  name: 'campaign-audiences', table: 'campaign_audiences', label: 'Audience', perms,
  select: `SELECT t.*, u.name AS created_by_name, (SELECT COUNT(*) FROM campaigns c WHERE c.audience_id = t.id AND c.deleted_at IS NULL) AS campaigns
    FROM campaign_audiences t LEFT JOIN users u ON u.id = t.created_by`,
  fields: { name: 'string:120', description: 'string:255', base: 'in:leads,customers', filters: 'json' },
  required: ['name'],
  search: ['t.name', 't.description'],
  filters: { base: { col: 't.base', kind: 'enum', values: ['leads', 'customers'] } },
  sorts: { newest: 't.created_at DESC', name: 't.name ASC' },
  defaultSort: 't.created_at DESC',
  numbers: ['campaigns'],
  title: (r) => String(r.name ?? 'Audience'),
  lookup: { label: 't.name', sub: 't.base' },
  prepare: async (d, ctx) => {
    if (d.filters !== undefined || !ctx.before) d.filters = JSON.stringify(C.cleanFilters(d.filters ?? {}));
    if (!ctx.before) d.base ??= 'leads';
    return d;
  },
  detail: async (r) => ({ reach: await C.audienceCount(r.base, C.cleanFilters(r.filters)) }),
  guardDelete: async (r) => (await value(`SELECT 1 FROM campaigns WHERE audience_id = :id AND deleted_at IS NULL AND status IN ('scheduled','sending','paused') LIMIT 1`, { id: r.id })
    ? 'A Scheduled Or Running Campaign Uses This Audience. Cancel It First.' : null),
  exportCols: [['Name', (r) => r.name], ['Based On', (r) => label(r.base)], ['Description', (r) => r.description], ['Campaigns', (r) => Number(r.campaigns)]],
};

export const campaigns: Resource = {
  name: 'campaigns', table: 'campaigns', label: 'Campaign',
  perms: { ...perms },
  select: `SELECT t.*, tp.name AS template_name, au.name AS audience_name, au.base AS audience_base, u.name AS created_by_name, sb.name AS started_by_name,
      (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = t.id AND r.status <> 'skipped') AS recipients,
      (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = t.id AND r.status IN ('sent','delivered','read','clicked','replied')) AS sent,
      (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = t.id AND r.delivered_at IS NOT NULL) AS delivered,
      (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = t.id AND r.read_at IS NOT NULL) AS read,
      (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = t.id AND r.replied_at IS NOT NULL) AS replied,
      (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = t.id AND r.status = 'failed') AS failed
    FROM campaigns t JOIN campaign_templates tp ON tp.id = t.template_id JOIN campaign_audiences au ON au.id = t.audience_id
    LEFT JOIN users u ON u.id = t.created_by LEFT JOIN users sb ON sb.id = t.started_by`,
  fields: { name: 'string:160', channel: inList(C.CHANNELS), template_id: 'int', audience_id: 'int', per_minute: 'int', notes: 'string:500' },
  required: ['name', 'channel', 'template_id', 'audience_id'],
  search: ['t.name', 'tp.name', 'au.name'],
  filters: {
    channel: { col: 't.channel', kind: 'enum', values: C.CHANNELS }, status: { col: 't.status', kind: 'enum', values: ['draft', 'scheduled', 'sending', 'paused', 'completed', 'cancelled'] },
    when: { col: 't.status', kind: 'sql', sql: (v) => (v === 'upcoming' ? ["t.status = 'scheduled'", {}] : v === 'active' ? ["t.status IN ('sending','paused')", {}] : v === 'repeating' ? ["t.status = 'scheduled' AND t.repeat_every <> 'none'", {}] : null) },
    created: { col: 't.created_at', kind: 'range' },
  },
  sorts: { newest: 't.created_at DESC', scheduled: 't.scheduled_at ASC NULLS LAST', name: 't.name ASC' },
  defaultSort: 't.created_at DESC',
  numbers: ['recipients', 'sent', 'delivered', 'read', 'replied', 'failed', 'per_minute'],
  title: (r) => String(r.name ?? 'Campaign'),
  prepare: async (d, ctx) => {
    if (ctx.before && !['draft', 'scheduled'].includes(ctx.before.status)) {
      const allowed = ['name', 'notes', 'per_minute'];
      if (Object.keys(d).some((k) => !allowed.includes(k))) throw HttpError.validation({ status: 'A Campaign That Has Started Can Only Be Renamed Or Have Its Speed Changed.' });
    }
    const channel = d.channel ?? ctx.before?.channel;
    if (d.template_id) {
      const t = await one('SELECT channel, is_active FROM campaign_templates WHERE id = :id AND deleted_at IS NULL', { id: d.template_id });
      if (!t || !Number(t.is_active)) throw HttpError.validation({ template_id: 'Choose An Active Template.' });
      if (t.channel !== channel) throw HttpError.validation({ template_id: `Choose A ${C.CHANNEL_LABEL[channel as C.Channel]} Template.` });
    }
    if (d.audience_id && !(await value('SELECT 1 FROM campaign_audiences WHERE id = :id AND deleted_at IS NULL', { id: d.audience_id }))) throw HttpError.validation({ audience_id: 'Choose An Audience.' });
    if (d.per_minute !== undefined && d.per_minute !== null && (d.per_minute < 1 || d.per_minute > (channel === 'voice' ? 30 : 600))) throw HttpError.validation({ per_minute: channel === 'voice' ? 'Place 1 To 30 Calls A Minute.' : 'Send 1 To 600 A Minute.' });
    if (!ctx.before) d.per_minute ??= channel === 'voice' ? 5 : 60;
    return d;
  },
  guardDelete: async (r) => (['sending'].includes(r.status) ? 'Pause Or Cancel The Campaign Before Deleting It.' : null),
  detail: async (r) => ({ stats: await C.campaignStats(Number(r.id)) }),
  exportCols: [
    ['Name', (r) => r.name], ['Channel', (r) => C.CHANNEL_LABEL[r.channel as C.Channel]], ['Status', (r) => label(r.status)], ['Template', (r) => r.template_name], ['Audience', (r) => r.audience_name],
    ['Scheduled', (r) => r.scheduled_at], ['Started', (r) => r.started_at], ['Recipients', (r) => Number(r.recipients)], ['Sent', (r) => Number(r.sent)], ['Delivered', (r) => Number(r.delivered)],
    ['Opened / Read', (r) => Number(r.read)], ['Replied / Answered', (r) => Number(r.replied)], ['Failed', (r) => Number(r.failed)],
  ],
};

export const recipients: Resource = {
  name: 'campaign-recipients', table: 'campaign_recipients', label: 'Recipient',
  perms: { view: 'campaigns.view', create: 'campaigns.manage', edit: 'campaigns.manage', delete: 'campaigns.manage', export: 'campaigns.view' },
  select: `SELECT t.*, c.name AS campaign_name, a.name AS automation_name FROM campaign_recipients t LEFT JOIN campaigns c ON c.id = t.campaign_id
    LEFT JOIN automation_runs ar ON ar.id = t.automation_run_id LEFT JOIN automations a ON a.id = ar.automation_id`,
  fields: {},
  required: [],
  softDelete: false,
  createdBy: false,
  search: ['t.name', 't.phone', 't.email'],
  filters: {
    campaign: { col: 't.campaign_id', kind: 'int' }, status: { col: 't.status', kind: 'enum', values: ['queued', 'sent', 'delivered', 'read', 'clicked', 'replied', 'failed', 'skipped'] },
    channel: { col: 't.channel', kind: 'enum', values: C.CHANNELS }, lead: { col: 't.lead_id', kind: 'int' },
    automation: { col: 'ar.automation_id', kind: 'int' },
  },
  sorts: { newest: 't.id DESC', name: 't.name ASC' },
  defaultSort: 't.id DESC',
  numbers: ['call_seconds'],
  title: (r) => String(r.name ?? 'Recipient'),
  exportCols: [
    ['Name', (r) => r.name], ['Phone', (r) => r.phone], ['E-Mail', (r) => r.email], ['Status', (r) => label(r.status)], ['Sent', (r) => r.sent_at], ['Delivered', (r) => r.delivered_at],
    ['Opened / Read', (r) => r.read_at], ['Clicked', (r) => r.clicked_at], ['Replied / Answered', (r) => r.replied_at], ['Call Result', (r) => label(r.call_status)], ['Call Seconds', (r) => r.call_seconds],
    ['Call Summary', (r) => r.call_summary], ['Error', (r) => r.error],
  ],
};

export const optouts: Resource = {
  name: 'contact-optouts', table: 'contact_optouts', label: 'Opt-Out', perms,
  select: `SELECT t.*, u.name AS created_by_name FROM contact_optouts t LEFT JOIN users u ON u.id = t.created_by`,
  fields: { channel: inList([...C.CHANNELS, 'all']), contact: 'string:190', reason: 'string:255' },
  required: ['channel', 'contact'],
  softDelete: false,
  search: ['t.contact', 't.reason'],
  filters: { channel: { col: 't.channel', kind: 'enum', values: [...C.CHANNELS, 'all'] }, source: { col: 't.source', kind: 'enum', values: ['staff', 'unsubscribe', 'reply', 'provider'] } },
  sorts: { newest: 't.created_at DESC' },
  defaultSort: 't.created_at DESC',
  numbers: [],
  title: (r) => String(r.contact ?? ''),
  unique: { contact_optouts_channel_contact_key: ['contact', 'This Contact Has Already Opted Out Of This Channel.'] },
  prepare: async (d) => {
    const key = C.contactKey(d.channel, String(d.contact ?? ''));
    if (!key) throw HttpError.validation({ contact: d.channel === 'email' ? 'Enter An E-Mail Address.' : 'Enter A Valid Mobile Number.' });
    d.contact = key;
    d.source = 'staff';
    return d;
  },
  afterWrite: async (_id, d) => {
    await C.optOut(d.channel, String(d.contact), 'staff', null); // also skips anything still queued
  },
  exportCols: [['Contact', (r) => r.contact], ['Channel', (r) => label(r.channel)], ['Source', (r) => label(r.source)], ['Reason', (r) => r.reason], ['Since', (r) => r.created_at]],
};

export const automations: Resource = {
  name: 'automations', table: 'automations', label: 'Workflow',
  perms: { view: 'campaigns.view', create: 'automations.manage', edit: 'automations.manage', delete: 'automations.manage', export: 'campaigns.view' },
  select: `SELECT t.*, u.name AS created_by_name,
      (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = t.id) AS runs,
      (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = t.id AND r.status = 'waiting') AS active_runs,
      (SELECT COUNT(*) FROM automation_runs r WHERE r.automation_id = t.id AND r.status = 'failed') AS failed_runs
    FROM automations t LEFT JOIN users u ON u.id = t.created_by`,
  fields: { name: 'string:120', description: 'string:255', trigger_type: inList(Automations.TRIGGERS), trigger_config: 'json', steps: 'json', enabled: 'bool' },
  required: ['name', 'trigger_type'],
  search: ['t.name', 't.description'],
  filters: { trigger: { col: 't.trigger_type', kind: 'enum', values: Automations.TRIGGERS }, enabled: { col: 't.enabled', kind: 'bool' } },
  sorts: { newest: 't.created_at DESC', name: 't.name ASC' },
  defaultSort: 't.created_at DESC',
  numbers: ['runs', 'active_runs', 'failed_runs', 'enabled'],
  title: (r) => String(r.name ?? 'Workflow'),
  prepare: async (d, ctx) => {
    const trigger = d.trigger_type ?? ctx.before?.trigger_type;
    if (!ctx.before || 'trigger_config' in d || 'steps' in d || 'trigger_type' in d) {
      const def = await Automations.cleanDefinition(trigger, d.trigger_config ?? ctx.before?.trigger_config, d.steps ?? ctx.before?.steps);
      d.trigger_config = JSON.stringify(def.trigger_config);
      d.steps = JSON.stringify(def.steps);
    }
    if (!ctx.before) d.enabled ??= 0;
    return d;
  },
  afterWrite: async (id, d, ctx) => {
    // Switching a workflow off stops its waiting runs.
    if (ctx.before && 'enabled' in d && !Number(d.enabled)) await all(`UPDATE automation_runs SET status = 'cancelled' WHERE automation_id = :id AND status = 'waiting' RETURNING id`, { id });
  },
  detail: async (r) => ({
    recent_runs: (await all(`SELECT r.id, r.lead_id, l.name AS lead_name, r.status, r.step_index, r.next_run_at, r.created_at, r.log FROM automation_runs r LEFT JOIN leads l ON l.id = r.lead_id
        WHERE r.automation_id = :id ORDER BY r.id DESC LIMIT 50`, { id: r.id })).map((x) => ({ ...x, id: Number(x.id), lead_id: x.lead_id ? Number(x.lead_id) : null, step_index: Number(x.step_index) })),
  }),
  exportCols: [['Name', (r) => r.name], ['Starts When', (r) => label(r.trigger_type)], ['On', (r) => (Number(r.enabled) ? 'Yes' : 'No')], ['Runs', (r) => Number(r.runs)], ['Waiting', (r) => Number(r.active_runs)], ['Failed', (r) => Number(r.failed_runs)]],
};
