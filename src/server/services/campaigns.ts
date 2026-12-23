import { createHmac, randomBytes } from 'node:crypto';
import { config } from '../core/config.js';
import { all, getPool, insert, one, run, value, type Params, type Row } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import { normalizePhone } from '../core/phone.js';
import { getIntegration } from './integrations.js';
import * as P from './campaignProviders.js';
import * as Settings from './settings.js';

/**
 * Campaigns: a template sent on one channel to a saved audience, now or on a schedule (optionally repeating).
 * Starting a campaign snapshots the audience into campaign_recipients (skipping people without a usable address and
 * anyone who opted out); a one-minute background job then sends at the campaign's rate and providers report
 * delivery, reads, clicks, replies and call results back by webhook.
 */

export const CHANNELS = ['email', 'whatsapp', 'sms', 'voice'] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABEL: Record<Channel, string> = { email: 'E-Mail', whatsapp: 'WhatsApp', sms: 'SMS', voice: 'AI Voice Call' };

const nowIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
const asObj = (v: unknown): Record<string, any> => (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return {}; } })() : (v as Record<string, any>) ?? {});
const asArr = (v: unknown): any[] => (Array.isArray(v) ? v : typeof v === 'string' ? (() => { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return []; } })() : []);

// ------------------------------------------------------------------ signed links (tracking, unsubscribe)
async function trackingKey(): Promise<string> {
  let k = await value<string>(`SELECT value FROM crm_meta WHERE meta_key = 'tracking_key'`);
  if (!k) {
    k = randomBytes(32).toString('hex');
    await run(`INSERT INTO crm_meta (meta_key, value) VALUES ('tracking_key', :k) ON CONFLICT (meta_key) DO NOTHING`, { k });
    k = (await value<string>(`SELECT value FROM crm_meta WHERE meta_key = 'tracking_key'`)) ?? k;
  }
  return k;
}
export async function sign(...parts: (string | number)[]): Promise<string> {
  return createHmac('sha256', await trackingKey()).update(parts.join('|')).digest('base64url').slice(0, 22);
}
export async function verifySigned(token: string, extra = ''): Promise<number | null> {
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{22})$/.exec(token);
  if (!m) return null;
  const want = await sign(m[1], extra);
  return want === m[2] ? Number(m[1]) : null;
}

// ------------------------------------------------------------------ audiences
export interface AudienceFilters {
  stage_ids?: number[]; outcome?: ('open' | 'won' | 'lost')[]; source_ids?: number[]; project_ids?: number[]; owner_ids?: number[];
  cities?: string[]; channels?: string[]; utm_campaigns?: string[]; created_from?: string; created_to?: string; has_email?: boolean; partner?: 'any' | 'none';
  not_contacted_days?: number; booking_status?: string[];
}

const ints = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200) : []);
const strs = (v: unknown, max = 80) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).map((x) => x.slice(0, max)).slice(0, 100) : []);
const pgArr = (a: (string | number)[]) => `{${a.map((x) => `"${String(x).replace(/["\\]/g, '')}"`).join(',')}}`;

/** Cleans filters from the browser into the stored shape. */
export function cleanFilters(f: unknown): AudienceFilters {
  const o = asObj(f);
  const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const out: AudienceFilters = {
    stage_ids: ints(o.stage_ids), outcome: strs(o.outcome).filter((x) => ['open', 'won', 'lost'].includes(x)) as AudienceFilters['outcome'],
    source_ids: ints(o.source_ids), project_ids: ints(o.project_ids), owner_ids: ints(o.owner_ids), cities: strs(o.cities), channels: strs(o.channels, 20),
    utm_campaigns: strs(o.utm_campaigns, 160), created_from: date(o.created_from), created_to: date(o.created_to), has_email: o.has_email === true ? true : undefined,
    partner: o.partner === 'any' || o.partner === 'none' ? o.partner : undefined,
    not_contacted_days: Number.isInteger(Number(o.not_contacted_days)) && Number(o.not_contacted_days) > 0 ? Math.min(365, Number(o.not_contacted_days)) : undefined,
    booking_status: strs(o.booking_status, 20).filter((x) => ['booked', 'agreement_signed', 'registered'].includes(x)),
  };
  for (const k of Object.keys(out) as (keyof AudienceFilters)[]) if (out[k] === undefined || (Array.isArray(out[k]) && !(out[k] as unknown[]).length)) delete out[k];
  return out;
}

/** SQL for the people in an audience: id, name, phone, email and the fields templates can use. */
export function audienceSql(base: 'leads' | 'customers', f: AudienceFilters): { sql: string; params: Params } {
  const where: string[] = [];
  const params: Params = {};
  const add = (cond: string, p: Params = {}) => (where.push(cond), Object.assign(params, p));
  if (base === 'leads') {
    if (f.stage_ids?.length) add('l.stage_id = ANY(:st::int[])', { st: pgArr(f.stage_ids) });
    if (f.outcome?.length) add('st.kind = ANY(:oc::text[])', { oc: pgArr(f.outcome) });
    if (f.source_ids?.length) add('l.source_id = ANY(:so::int[])', { so: pgArr(f.source_ids) });
    if (f.project_ids?.length) add('l.project_id = ANY(:pj::int[])', { pj: pgArr(f.project_ids) });
    if (f.owner_ids?.length) add('l.assigned_to = ANY(:ow::int[])', { ow: pgArr(f.owner_ids) });
    if (f.cities?.length) add('lower(l.city) = ANY(:ci::text[])', { ci: pgArr(f.cities.map((c) => c.toLowerCase())) });
    if (f.channels?.length) add('l.origin_channel = ANY(:ch::text[])', { ch: pgArr(f.channels) });
    if (f.utm_campaigns?.length) add('l.utm_campaign = ANY(:uc::text[])', { uc: pgArr(f.utm_campaigns) });
    if (f.created_from) add('l.created_at >= CAST(:cf AS date)', { cf: f.created_from });
    if (f.created_to) add("l.created_at < CAST(:ct AS date) + INTERVAL '1 day'", { ct: f.created_to });
    if (f.has_email) add("COALESCE(l.email, '') <> ''");
    if (f.partner === 'any') add('l.partner_id IS NOT NULL');
    if (f.partner === 'none') add('l.partner_id IS NULL');
    if (f.not_contacted_days) add(`COALESCE(l.last_activity_at, l.created_at) < NOW() - make_interval(days => :nc)`, { nc: f.not_contacted_days });
    return {
      sql: `SELECT l.id, l.name, l.phone, l.email, l.city, st.name AS stage, p.name AS project, u.name AS owner, 'lead' AS kind
        FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id LEFT JOIN projects p ON p.id = l.project_id LEFT JOIN users u ON u.id = l.assigned_to
        WHERE l.deleted_at IS NULL${where.length ? ` AND ${where.join(' AND ')}` : ''}`,
      params,
    };
  }
  if (f.project_ids?.length) add('EXISTS (SELECT 1 FROM bookings b JOIN properties pr ON pr.id = b.property_id WHERE b.customer_id = c.id AND b.deleted_at IS NULL AND pr.project_id = ANY(:pj::int[]))', { pj: pgArr(f.project_ids) });
  if (f.booking_status?.length) add('EXISTS (SELECT 1 FROM bookings b WHERE b.customer_id = c.id AND b.deleted_at IS NULL AND b.status = ANY(:bs::text[]))', { bs: pgArr(f.booking_status) });
  if (f.cities?.length) add('lower(c.city) = ANY(:ci::text[])', { ci: pgArr(f.cities.map((x) => x.toLowerCase())) });
  if (f.has_email) add("COALESCE(c.email, '') <> ''");
  if (f.created_from) add('c.created_at >= CAST(:cf AS date)', { cf: f.created_from });
  if (f.created_to) add("c.created_at < CAST(:ct AS date) + INTERVAL '1 day'", { ct: f.created_to });
  return {
    sql: `SELECT c.id, c.name, c.phone, c.email, c.city, NULL::text AS stage,
        (SELECT pj.name FROM bookings b JOIN properties pr ON pr.id = b.property_id JOIN projects pj ON pj.id = pr.project_id WHERE b.customer_id = c.id AND b.deleted_at IS NULL ORDER BY b.booking_date DESC LIMIT 1) AS project,
        NULL::text AS owner, 'customer' AS kind
      FROM customers c WHERE c.deleted_at IS NULL${where.length ? ` AND ${where.join(' AND ')}` : ''}`,
    params,
  };
}

/** How many people an audience reaches on a channel, after removing missing addresses and opt-outs. */
export async function audienceCount(base: 'leads' | 'customers', f: AudienceFilters, channel?: Channel) {
  const q = audienceSql(base, f);
  const r = await one(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE COALESCE(a.phone, '') <> '') AS with_phone, COUNT(*) FILTER (WHERE COALESCE(a.email, '') <> '') AS with_email,
      COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM contact_optouts o WHERE o.contact IN (a.phone, lower(a.email)) AND (o.channel = 'all'${channel ? ' OR o.channel = :chan' : ''}))) AS opted_out
    FROM (${q.sql}) a`, { ...q.params, ...(channel ? { chan: channel } : {}) });
  const sample = await all(`SELECT a.* FROM (${q.sql}) a ORDER BY a.id DESC LIMIT 8`, q.params);
  return {
    total: Number(r?.total ?? 0), with_phone: Number(r?.with_phone ?? 0), with_email: Number(r?.with_email ?? 0), opted_out: Number(r?.opted_out ?? 0),
    sample: sample.map((s) => ({ id: Number(s.id), name: s.name, phone: s.phone, email: s.email, city: s.city, stage: s.stage, project: s.project })),
  };
}

// ------------------------------------------------------------------ opt-outs
export const contactKey = (channel: Channel | 'all', raw: string): string | null => {
  if (!raw) return null;
  if (channel === 'email' || raw.includes('@')) return raw.trim().toLowerCase().slice(0, 190);
  return normalizePhone(raw);
};
export async function optOut(channel: Channel | 'all', raw: string, source: 'staff' | 'unsubscribe' | 'reply' | 'provider', reason: string | null, userId: number | null = null): Promise<boolean> {
  const contact = contactKey(channel, raw);
  if (!contact) return false;
  await run(`INSERT INTO contact_optouts (channel, contact, reason, source, created_by) VALUES (:ch, :c, :r, :s, :u) ON CONFLICT (channel, contact) DO NOTHING`, { ch: channel, c: contact, r: reason?.slice(0, 255) ?? null, s: source, u: userId });
  // Anything still queued for this person on that channel is skipped.
  await run(`UPDATE campaign_recipients SET status = 'skipped', error = 'Opted Out' WHERE status = 'queued' AND (:ch = 'all' OR channel = :ch) AND (phone = :c OR lower(email) = :c)`, { ch: channel, c: contact });
  return true;
}
async function isOptedOut(channel: Channel, contact: string): Promise<boolean> {
  return !!(await value(`SELECT 1 FROM contact_optouts WHERE contact = :c AND channel IN (:ch, 'all') LIMIT 1`, { c: contact, ch: channel }));
}

// ------------------------------------------------------------------ templates
export interface Person { id?: number | null; name?: string | null; phone?: string | null; email?: string | null; city?: string | null; stage?: string | null; project?: string | null; owner?: string | null }
export const FIELDS = ['name', 'first_name', 'phone', 'email', 'city', 'project', 'stage', 'owner', 'company'] as const;

async function fieldValues(p: Person): Promise<Record<string, string>> {
  const company = await Settings.setting('company_name', 'Aarna Infra Developers');
  return {
    name: p.name ?? '', first_name: (p.name ?? '').trim().split(/\s+/)[0] ?? '', phone: p.phone ? `+${p.phone}` : '', email: p.email ?? '', city: p.city ?? '',
    project: p.project ?? '', stage: p.stage ?? '', owner: p.owner ?? '', company,
  };
}
export const render = (text: string, v: Record<string, string>) => text.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, k: string) => v[k.toLowerCase()] ?? '');
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Plain text with blank-line paragraphs and bare links → simple, mobile-friendly HTML in the brand colours. */
async function emailHtml(text: string, rid: number | null, base: string, fromName: string): Promise<{ html: string; unsubscribe: string | null }> {
  const unsubscribe = rid ? `${base}/api/t/u/${rid}.${await sign(rid, 'u')}` : null;
  const paras = escapeHtml(text).split(/\n{2,}/).map((p) => p.replace(/\n/g, '<br>'));
  let body = paras.map((p) => `<p style="margin:0 0 14px;line-height:1.6">${p}</p>`).join('');
  if (rid) {
    const urls = [...new Set(body.match(/https?:\/\/[^\s<"]+/g) ?? [])];
    for (const u of urls) {
      const raw = u.replace(/&amp;/g, '&');
      const link = `${base}/api/t/c/${rid}.${await sign(rid, 'c', raw)}?u=${encodeURIComponent(raw)}`;
      body = body.split(u).join(`<a href="${escapeHtml(link)}" style="color:#800000">${u}</a>`);
    }
  }
  const pixel = rid ? `<img src="${base}/api/t/o/${rid}.${await sign(rid, 'o')}.gif" width="1" height="1" alt="" style="display:block;border:0">` : '';
  const html = `<!doctype html><html><body style="margin:0;background:#faf7f2;font-family:Inter,Segoe UI,Arial,sans-serif;color:#1f1a17">
<div style="max-width:600px;margin:0 auto;padding:24px 16px"><div style="background:#fff;border-radius:14px;border-top:4px solid #800000;padding:28px 24px">${body}</div>
<p style="font-size:12px;color:#8a817c;text-align:center;margin:16px 0">${escapeHtml(fromName)}${unsubscribe ? ` · <a href="${unsubscribe}" style="color:#8a817c">Unsubscribe</a>` : ''}</p></div>${pixel}</body></html>`;
  return { html, unsubscribe };
}

// ------------------------------------------------------------------ sending one message
export interface Template { id: number; channel: Channel; name: string; subject: string | null; body: string | null; provider_ref: string | null; language: string | null; variables: any; voice_settings: any; is_active: number }

export async function loadTemplate(id: number): Promise<Template> {
  const t = await one<Template & Row>('SELECT * FROM campaign_templates WHERE id = :id AND deleted_at IS NULL', { id });
  if (!t) throw HttpError.validation({ template_id: 'Choose A Template.' });
  return { ...t, id: Number(t.id), variables: asArr(t.variables), voice_settings: asObj(t.voice_settings) };
}

/** Is the channel's provider set up? (Checked before a campaign starts, so nothing is queued that can't be sent.) */
export async function channelReady(ch: Channel): Promise<string | null> {
  if (ch === 'email') return P.emailReady() ? null : 'E-Mail Is Not Set Up: Add SMTP_HOST, SMTP_USER, SMTP_PASSWORD And MAIL_FROM To The Server Settings.';
  if (ch === 'whatsapp') {
    const wa = await getIntegration('whatsapp');
    return wa?.settings.phone_number_id && wa.secrets.access_token ? null : 'WhatsApp Is Not Set Up: Connect WhatsApp Business In Lead Integrations First.';
  }
  if (ch === 'sms') return (await getIntegration('msg91'))?.secrets.authkey ? null : 'SMS Is Not Set Up: Save Your MSG91 Auth Key In Campaign Setup.';
  return (await getIntegration('bland'))?.secrets.api_key ? null : 'AI Voice Calls Are Not Set Up: Save Your Bland AI API Key In Campaign Setup.';
}

/** Checks a template has what its channel needs. */
export function templateProblem(t: Pick<Template, 'channel' | 'subject' | 'body' | 'provider_ref' | 'language'>): string | null {
  if (t.channel === 'email' && (!t.subject || !t.body)) return 'An E-Mail Template Needs A Subject And A Message.';
  if (t.channel === 'whatsapp' && !t.provider_ref) return 'Enter The Approved WhatsApp Template Name.';
  if (t.channel === 'sms' && !t.provider_ref) return 'Enter The MSG91 Template (Flow) ID Of A DLT-Approved Template.';
  if (t.channel === 'voice' && !t.body && !t.provider_ref) return 'Write What The AI Caller Should Say And Do, Or Enter A Bland Pathway ID.';
  return null;
}

let cachedBase: string | null = null;
export const setPublicBase = (b: string) => void (cachedBase = b);
const base = () => config.siteUrl || cachedBase || 'http://localhost:3000';

/** Sends one message. Returns the provider's id. `rid` null = a test message (no tracking, nothing recorded). */
export async function deliver(t: Template, person: Person, rid: number | null): Promise<string> {
  const v = await fieldValues(person);
  if (t.channel === 'email') {
    if (!person.email) throw new P.ProviderError('No E-Mail Address.', true);
    const fromName = await Settings.setting('company_name', 'Aarna Infra Developers');
    const text = render(t.body ?? '', v);
    const { html, unsubscribe } = await emailHtml(text, rid, base(), fromName);
    return P.sendEmail({ to: person.email, fromName, subject: render(t.subject ?? '', v), html, text: `${text}${unsubscribe ? `\n\nUnsubscribe: ${unsubscribe}` : ''}`, unsubscribeUrl: unsubscribe });
  }
  if (!person.phone) throw new P.ProviderError('No Phone Number.', true);
  if (t.channel === 'whatsapp') return P.sendWhatsAppTemplate({ phone: person.phone, template: t.provider_ref!, language: t.language || 'en', params: asArr(t.variables).map((k) => v[String(k)] ?? '') });
  if (t.channel === 'sms') {
    const vars: Record<string, string> = {};
    for (const m of asArr(t.variables)) if (m && typeof m === 'object' && m.var) vars[String(m.var)] = (v[String(m.field)] ?? '').slice(0, 30);
    return P.sendSms({ phone: person.phone, flowId: t.provider_ref!, vars });
  }
  const b = await getIntegration('bland');
  const vs = asObj(t.voice_settings);
  return P.startCall({
    phone: person.phone, task: t.provider_ref ? null : render(t.body ?? '', v), pathwayId: t.provider_ref || null, firstSentence: vs.first_sentence ? render(String(vs.first_sentence), v) : null,
    voice: vs.voice ?? null, maxMinutes: vs.max_minutes ?? null, language: vs.language ?? null,
    webhook: `${base()}/api/hooks/bland/${b?.secrets.webhook_token ?? 'none'}`, metadata: { aarna_recipient: rid ?? 0 }, requestData: v,
  });
}

// ------------------------------------------------------------------ campaign lifecycle
export async function startCampaign(id: number, userId: number | null): Promise<{ queued: number; skipped: number }> {
  const c = await one('SELECT * FROM campaigns WHERE id = :id AND deleted_at IS NULL', { id });
  if (!c) throw HttpError.notFound('Campaign');
  if (!['draft', 'scheduled'].includes(c.status)) throw HttpError.validation({ status: 'This Campaign Was Already Started.' });
  const ch = c.channel as Channel;
  const ready = await channelReady(ch);
  if (ready) throw HttpError.validation({ channel: ready });
  const t = await loadTemplate(Number(c.template_id));
  const problem = templateProblem(t) ?? (t.channel !== ch ? 'The Template Is For Another Channel.' : !Number(t.is_active) ? 'The Template Is Archived.' : null);
  if (problem) throw HttpError.validation({ template_id: problem });
  const a = await one('SELECT * FROM campaign_audiences WHERE id = :id AND deleted_at IS NULL', { id: c.audience_id });
  if (!a) throw HttpError.validation({ audience_id: 'Choose An Audience.' });
  const q = audienceSql(a.base, cleanFilters(a.filters));
  const people = await all(`SELECT a.* FROM (${q.sql}) a ORDER BY a.id LIMIT 50000`, q.params);
  if (!people.length) throw HttpError.validation({ audience_id: 'This Audience Has Nobody In It Right Now.' });
  let queued = 0;
  let skipped = 0;
  const seen = new Set<string>();
  for (const p of people) {
    const phone = p.phone ? normalizePhone(String(p.phone)) : null;
    const email = p.email ? String(p.email).trim().toLowerCase() : null;
    const contact = ch === 'email' ? email : phone;
    let status = 'queued';
    let error: string | null = null;
    if (!contact) [status, error] = ['skipped', ch === 'email' ? 'No E-Mail Address' : 'No Valid Phone Number'];
    else if (seen.has(contact)) [status, error] = ['skipped', 'Same Contact Already In This Campaign'];
    else if (await isOptedOut(ch, contact)) [status, error] = ['skipped', 'Opted Out'];
    if (contact) seen.add(contact);
    const isLead = p.kind === 'lead';
    const r = await run(`INSERT INTO campaign_recipients (campaign_id, channel, template_id, lead_id, customer_id, name, phone, email, status, error)
        VALUES (:c, :ch, :t, :l, :cu, :n, :ph, :em, :s, :e) ON CONFLICT DO NOTHING`, {
      c: id, ch, t: t.id, l: isLead ? Number(p.id) : null, cu: isLead ? null : Number(p.id), n: String(p.name ?? '').slice(0, 150), ph: phone, em: email, s: status, e: error,
    });
    if (r.affectedRows) status === 'queued' ? queued++ : skipped++;
  }
  await run(`UPDATE campaigns SET status = :s, started_at = NOW(), started_by = :u WHERE id = :id`, { id, s: queued ? 'sending' : 'completed', u: userId });
  if (!queued) await run('UPDATE campaigns SET completed_at = NOW() WHERE id = :id', { id });
  return { queued, skipped };
}

const nextOccurrence = (at: string, every: string): string => {
  const d = new Date(at.replace(' ', 'T') + 'Z');
  if (every === 'daily') d.setUTCDate(d.getUTCDate() + 1);
  else if (every === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 19).replace('T', ' ');
};

/** Starts scheduled campaigns that are due, and books the next run of a repeating one. */
export async function startDue(): Promise<number> {
  const due = await all(`SELECT id, name, channel, template_id, audience_id, scheduled_at, repeat_every, repeat_until, per_minute, notes, created_by
      FROM campaigns WHERE status = 'scheduled' AND deleted_at IS NULL AND scheduled_at <= ist_now() ORDER BY scheduled_at LIMIT 20`);
  let n = 0;
  for (const c of due) {
    try {
      await startCampaign(Number(c.id), c.created_by ? Number(c.created_by) : null);
      n++;
    } catch (e) {
      await run(`UPDATE campaigns SET status = 'cancelled', notes = :m WHERE id = :id`, { id: c.id, m: `Could Not Start: ${(e as HttpError).fields ? Object.values((e as HttpError).fields).join(' ') : (e as Error).message}`.slice(0, 500) });
      const { notify } = await import('../core/notifier.js');
      if (c.created_by) await notify(Number(c.created_by), 'campaign_failed', `Scheduled Campaign Did Not Start: ${c.name}`, String((e as Error).message), `/admin/campaign/${c.id}`);
    }
    if (c.repeat_every !== 'none') {
      const next = nextOccurrence(String(c.scheduled_at), String(c.repeat_every));
      if (!c.repeat_until || next.slice(0, 10) <= String(c.repeat_until)) {
        await insert('campaigns', {
          name: c.name, channel: c.channel, template_id: c.template_id, audience_id: c.audience_id, status: 'scheduled', scheduled_at: next, repeat_every: c.repeat_every,
          repeat_until: c.repeat_until, parent_id: c.id, per_minute: c.per_minute, notes: null, created_by: c.created_by,
        });
      }
      await run(`UPDATE campaigns SET repeat_every = 'none' WHERE id = :id`, { id: c.id }); // the repeat moved to the next run
    }
  }
  return n;
}

const toPerson = (r: Row): Person => ({ id: r.lead_id ?? r.customer_id, name: r.name, phone: r.phone, email: r.email, city: r.city, stage: r.stage, project: r.project, owner: r.owner });

async function sendRecipient(r: Row, t: Template): Promise<void> {
  try {
    const ref = await deliver(t, toPerson(r), Number(r.id));
    await run(`UPDATE campaign_recipients SET status = 'sent', sent_at = NOW(), provider_ref = :ref, error = NULL WHERE id = :id`, { id: r.id, ref: ref || null });
    if (r.lead_id) {
      const what = t.channel === 'voice' ? `AI Voice Call Started (${t.name})` : `${CHANNEL_LABEL[t.channel]} Sent: ${t.name}`;
      const type = { email: 'email', whatsapp: 'whatsapp', sms: 'system', voice: 'call' }[t.channel];
      await run(`INSERT INTO lead_activities (lead_id, type, body, user_id) VALUES (:l, :ty, :b, NULL)`, { l: r.lead_id, ty: type, b: `${what}${r.campaign_name ? ` · Campaign “${r.campaign_name}”` : ''}.`.slice(0, 1000) }).catch(() => undefined);
    }
  } catch (e) {
    await run(`UPDATE campaign_recipients SET status = 'failed', error = :e WHERE id = :id`, { id: r.id, e: (e as Error).message.slice(0, 500) });
    if (!(e instanceof P.ProviderError) || !e.permanent) throw e; // a provider-wide problem: stop this batch
  }
}

const RECIPIENT_SELECT = `SELECT r.*, c.name AS campaign_name, COALESCE(l.city, cu.city) AS city, st.name AS stage, pj.name AS project, u.name AS owner
  FROM campaign_recipients r LEFT JOIN campaigns c ON c.id = r.campaign_id LEFT JOIN leads l ON l.id = r.lead_id LEFT JOIN customers cu ON cu.id = r.customer_id
  LEFT JOIN pipeline_stages st ON st.id = l.stage_id LEFT JOIN projects pj ON pj.id = l.project_id LEFT JOIN users u ON u.id = l.assigned_to`;

/** Sends the next batch of every running campaign (at most `per_minute` each). */
export async function processQueue(onlyCampaign?: number): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const running = await all(`SELECT id, template_id, per_minute FROM campaigns WHERE status = 'sending' AND deleted_at IS NULL${onlyCampaign ? ' AND id = :c' : ''}`, onlyCampaign ? { c: onlyCampaign } : {});
  for (const c of running) {
    const t = await loadTemplate(Number(c.template_id));
    // Claim the batch so two servers never send the same message.
    const ids = await all(`UPDATE campaign_recipients SET status = 'sent', error = 'Sending…' WHERE id IN (
        SELECT id FROM campaign_recipients WHERE campaign_id = :c AND status = 'queued' ORDER BY id LIMIT :n FOR UPDATE SKIP LOCKED) RETURNING id`, { c: c.id, n: Number(c.per_minute) || 60 });
    let stopped: string | null = null;
    for (const { id } of ids) {
      const r = await one(`${RECIPIENT_SELECT} WHERE r.id = :id`, { id });
      if (!r) continue;
      if (stopped) {
        await run(`UPDATE campaign_recipients SET status = 'queued', error = NULL WHERE id = :id`, { id });
        continue;
      }
      try {
        await sendRecipient(r, t);
        const s = await value<string>('SELECT status FROM campaign_recipients WHERE id = :id', { id });
        s === 'failed' ? out.failed++ : out.sent++;
      } catch (e) {
        out.failed++;
        stopped = (e as Error).message;
      }
    }
    if (stopped) {
      await run(`UPDATE campaigns SET status = 'paused', notes = :m WHERE id = :id`, { id: c.id, m: `Paused Automatically: ${stopped}`.slice(0, 500) });
      continue;
    }
    if (!(await value(`SELECT 1 FROM campaign_recipients WHERE campaign_id = :c AND status = 'queued' LIMIT 1`, { c: c.id })))
      await run(`UPDATE campaigns SET status = 'completed', completed_at = NOW() WHERE id = :id AND status = 'sending'`, { id: c.id });
  }
  return out;
}

/** One-off send from an automation step (recorded with the run, counted in analytics under the automation). */
export async function sendForAutomation(runId: number, templateId: number, leadId: number): Promise<string> {
  const t = await loadTemplate(templateId);
  const ready = await channelReady(t.channel);
  if (ready) throw new Error(ready);
  const l = await one(`SELECT l.id, l.name, l.phone, l.email, l.city, st.name AS stage, p.name AS project, u.name AS owner FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id
      LEFT JOIN projects p ON p.id = l.project_id LEFT JOIN users u ON u.id = l.assigned_to WHERE l.id = :id AND l.deleted_at IS NULL`, { id: leadId });
  if (!l) throw new Error('The Lead No Longer Exists.');
  const contact = t.channel === 'email' ? (l.email ? String(l.email).toLowerCase() : null) : l.phone ? normalizePhone(String(l.phone)) : null;
  if (!contact) return 'Skipped: No Address';
  if (await isOptedOut(t.channel, contact)) return 'Skipped: Opted Out';
  const rid = await insert('campaign_recipients', { campaign_id: null, channel: t.channel, template_id: t.id, automation_run_id: runId, lead_id: leadId, name: l.name, phone: t.channel === 'email' ? null : contact, email: t.channel === 'email' ? contact : l.email, status: 'queued' });
  const r = await one(`${RECIPIENT_SELECT} WHERE r.id = :id`, { id: rid });
  await sendRecipient(r!, t).catch(() => undefined);
  return (await value<string>('SELECT status FROM campaign_recipients WHERE id = :id', { id: rid })) === 'sent' ? `${CHANNEL_LABEL[t.channel]} Sent` : `${CHANNEL_LABEL[t.channel]} Failed`;
}

// ------------------------------------------------------------------ provider callbacks
const rank: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3, clicked: 4, replied: 5 };
async function advance(id: number, status: 'delivered' | 'read' | 'clicked' | 'replied' | 'failed', error: string | null = null) {
  const r = await one('SELECT status FROM campaign_recipients WHERE id = :id', { id });
  if (!r) return;
  const col = { delivered: 'delivered_at', read: 'read_at', clicked: 'clicked_at', replied: 'replied_at', failed: null }[status];
  if (col) await run(`UPDATE campaign_recipients SET ${col} = COALESCE(${col}, NOW()) WHERE id = :id`, { id });
  if (status === 'failed') {
    if (r.status === 'sent') await run(`UPDATE campaign_recipients SET status = 'failed', error = :e WHERE id = :id`, { id, e: error?.slice(0, 500) ?? 'Not Delivered' });
    return;
  }
  // A read implies delivery; a click implies it was opened.
  if (status !== 'delivered') await run('UPDATE campaign_recipients SET delivered_at = COALESCE(delivered_at, NOW()) WHERE id = :id', { id });
  if (status === 'clicked') await run('UPDATE campaign_recipients SET read_at = COALESCE(read_at, NOW()) WHERE id = :id', { id });
  if ((rank[status] ?? 0) > (rank[r.status] ?? -1) && r.status !== 'failed') await run('UPDATE campaign_recipients SET status = :s WHERE id = :id', { id, s: status });
}

export async function trackOpen(id: number) {
  await advance(id, 'read');
}
export async function trackClick(id: number) {
  await advance(id, 'clicked');
}

/** WhatsApp Cloud API status updates (sent / delivered / read / failed) for messages the CRM sent. */
export async function whatsappStatuses(statuses: { id?: string; status?: string; errors?: { title?: string; message?: string; code?: number }[] }[]): Promise<number> {
  let n = 0;
  for (const s of statuses) {
    if (!s.id) continue;
    const r = await one(`SELECT id FROM campaign_recipients WHERE provider_ref = :ref AND channel = 'whatsapp'`, { ref: s.id });
    if (!r) continue;
    n++;
    if (s.status === 'delivered' || s.status === 'read') await advance(Number(r.id), s.status);
    else if (s.status === 'failed') await advance(Number(r.id), 'failed', s.errors?.[0] ? `${s.errors[0].title ?? s.errors[0].message ?? 'Failed'}${s.errors[0].code ? ` (${s.errors[0].code})` : ''}` : 'Not Delivered');
  }
  return n;
}

const STOP_WORDS = /^\s*(stop|unsubscribe|stop all|opt ?out|band karo|बंद)\s*[.!]?\s*$/i;
/** A WhatsApp message from someone the CRM messaged: marks the latest message replied; "STOP" opts them out. */
export async function whatsappInbound(from: string, text: string | null): Promise<void> {
  const phone = normalizePhone(`+${from}`);
  if (!phone) return;
  if (text && STOP_WORDS.test(text)) await optOut('whatsapp', phone, 'reply', `Replied “${text.trim().slice(0, 40)}”`);
  const r = await one(`SELECT id FROM campaign_recipients WHERE phone = :p AND channel = 'whatsapp' AND status IN ('sent','delivered','read') AND sent_at > NOW() - INTERVAL '14 days' ORDER BY sent_at DESC LIMIT 1`, { p: phone });
  if (r) await advance(Number(r.id), 'replied');
}

/** MSG91 delivery reports (one entry per number; fields vary between report formats). */
export async function msg91Report(body: unknown): Promise<number> {
  const items: any[] = Array.isArray(body) ? body : Array.isArray((body as any)?.data) ? (body as any).data : body && typeof body === 'object' ? [body] : [];
  let n = 0;
  for (const it of items.flatMap((x) => (Array.isArray(x?.report) ? x.report.map((r: any) => ({ ...r, requestId: x.requestId ?? x.request_id })) : [x]))) {
    const req = String(it.requestId ?? it.request_id ?? it.requestID ?? '');
    const phone = normalizePhone(String(it.number ?? it.mobile ?? it.mobiles ?? it.customerNumber ?? ''));
    if (!req) continue;
    const r = await one(`SELECT id FROM campaign_recipients WHERE provider_ref = :ref AND channel = 'sms'${phone ? ' AND phone = :p' : ''} ORDER BY id DESC LIMIT 1`, { ref: req, ...(phone ? { p: phone } : {}) });
    if (!r) continue;
    n++;
    const st = String(it.status ?? it.desc ?? it.deliveryStatus ?? '').toLowerCase();
    if (st === '1' || /deliver/.test(st)) await advance(Number(r.id), 'delivered');
    else if (st === '2' || st === '16' || /fail|reject|undeliv|ndnc|block|expired/.test(st)) await advance(Number(r.id), 'failed', `SMS ${String(it.desc ?? it.status ?? 'Failed')}`.slice(0, 200));
  }
  return n;
}

/** Bland AI post-call webhook: the call's outcome, length, summary, transcript and recording. */
export async function blandCallDone(b: any): Promise<boolean> {
  const rid = Number(b?.metadata?.aarna_recipient ?? 0);
  const r = await one(`SELECT id, lead_id FROM campaign_recipients WHERE channel = 'voice' AND (provider_ref = :ref${rid ? ' OR id = :rid' : ''}) ORDER BY id DESC LIMIT 1`, { ref: String(b?.call_id ?? ''), ...(rid ? { rid } : {}) });
  if (!r) return false;
  const answeredBy = String(b.answered_by ?? '').toLowerCase();
  const secs = b.call_length !== undefined && b.call_length !== null ? Math.round(Number(b.call_length) * 60) : null;
  const human = answeredBy === 'human' || (!answeredBy && (secs ?? 0) > 10 && b.completed !== false);
  const callStatus = b.error_message ? 'failed' : answeredBy === 'voicemail' ? 'voicemail' : human ? 'completed' : String(b.status ?? 'no-answer').toLowerCase().slice(0, 20);
  await run(`UPDATE campaign_recipients SET call_status = :cs, call_seconds = :sec, call_summary = :sum, call_transcript = :tr, recording_url = :rec WHERE id = :id`, {
    id: r.id, cs: callStatus, sec: secs, sum: b.summary ? String(b.summary).slice(0, 4000) : null, tr: b.concatenated_transcript ? String(b.concatenated_transcript).slice(0, 60000) : null,
    rec: typeof b.recording_url === 'string' && /^https:\/\//.test(b.recording_url) ? b.recording_url.slice(0, 500) : null,
  });
  if (human) await advance(Number(r.id), 'replied');
  else if (callStatus === 'voicemail') await advance(Number(r.id), 'delivered');
  else await advance(Number(r.id), 'failed', b.error_message ? String(b.error_message) : `Call ${callStatus}`);
  if (r.lead_id && (b.summary || callStatus))
    await run(`INSERT INTO lead_activities (lead_id, type, body, user_id) VALUES (:l, 'call', :b, NULL)`, { l: r.lead_id, b: `AI Voice Call ${callStatus === 'completed' ? 'Answered' : callStatus}${secs ? ` (${Math.round(secs / 6) / 10} min)` : ''}${b.summary ? `: ${String(b.summary).slice(0, 800)}` : '.'}` }).catch(() => undefined);
  return true;
}

// ------------------------------------------------------------------ analytics
const STATS = `COUNT(*) FILTER (WHERE r.status <> 'skipped') AS total,
  COUNT(*) FILTER (WHERE r.status IN ('sent','delivered','read','clicked','replied')) AS sent,
  COUNT(*) FILTER (WHERE r.delivered_at IS NOT NULL) AS delivered, COUNT(*) FILTER (WHERE r.read_at IS NOT NULL) AS read,
  COUNT(*) FILTER (WHERE r.clicked_at IS NOT NULL) AS clicked, COUNT(*) FILTER (WHERE r.replied_at IS NOT NULL) AS replied,
  COUNT(*) FILTER (WHERE r.status = 'failed') AS failed, COUNT(*) FILTER (WHERE r.status = 'skipped') AS skipped, COUNT(*) FILTER (WHERE r.status = 'queued') AS queued,
  COUNT(*) FILTER (WHERE r.call_status = 'completed') AS answered, COALESCE(SUM(r.call_seconds), 0) AS call_seconds`;
const num = (r: Row | null, k: string) => Number(r?.[k] ?? 0);
export const statsOf = (r: Row | null) => ({
  total: num(r, 'total'), sent: num(r, 'sent'), delivered: num(r, 'delivered'), read: num(r, 'read'), clicked: num(r, 'clicked'), replied: num(r, 'replied'),
  failed: num(r, 'failed'), skipped: num(r, 'skipped'), queued: num(r, 'queued'), answered: num(r, 'answered'), call_seconds: num(r, 'call_seconds'),
});

export async function campaignStats(id: number) {
  const s = statsOf(await one(`SELECT ${STATS} FROM campaign_recipients r WHERE r.campaign_id = :id`, { id }));
  // Outcomes after the campaign started: site visits and bookings from people who received it (within 60 days).
  const o = await one(`SELECT
      COUNT(DISTINCT r.lead_id) FILTER (WHERE EXISTS (SELECT 1 FROM site_visits v WHERE v.lead_id = r.lead_id AND v.deleted_at IS NULL AND v.created_at >= c.started_at AND v.created_at < c.started_at + INTERVAL '60 days')) AS visits,
      COUNT(DISTINCT r.lead_id) FILTER (WHERE EXISTS (SELECT 1 FROM bookings b WHERE b.lead_id = r.lead_id AND b.deleted_at IS NULL AND b.status <> 'cancelled' AND b.created_at >= c.started_at AND b.created_at < c.started_at + INTERVAL '60 days')) AS bookings,
      COALESCE((SELECT SUM(b.agreement_value) FROM bookings b WHERE b.deleted_at IS NULL AND b.status <> 'cancelled' AND b.created_at >= c.started_at AND b.created_at < c.started_at + INTERVAL '60 days'
        AND b.lead_id IN (SELECT r2.lead_id FROM campaign_recipients r2 WHERE r2.campaign_id = c.id AND r2.status <> 'skipped')), 0) AS booked_value
    FROM campaigns c LEFT JOIN campaign_recipients r ON r.campaign_id = c.id AND r.status <> 'skipped' WHERE c.id = :id AND c.started_at IS NOT NULL GROUP BY c.id, c.started_at`, { id });
  return { ...s, visits: num(o, 'visits'), bookings: num(o, 'bookings'), booked_value: num(o, 'booked_value') };
}

export async function overview(from: string, to: string) {
  const byChannel = await all(`SELECT r.channel, ${STATS} FROM campaign_recipients r WHERE r.created_at BETWEEN :f AND :t GROUP BY r.channel`, { f: from, t: to });
  const daily = await all(`SELECT to_char(r.sent_at, 'YYYY-MM-DD') AS day, r.channel, COUNT(*) AS n FROM campaign_recipients r
      WHERE r.sent_at BETWEEN :f AND :t GROUP BY 1, 2 ORDER BY 1`, { f: from, t: to });
  const top = await all(`SELECT c.id, c.name, c.channel, c.status, c.started_at, ${STATS} FROM campaigns c JOIN campaign_recipients r ON r.campaign_id = c.id
      WHERE c.deleted_at IS NULL AND c.started_at BETWEEN :f AND :t GROUP BY c.id ORDER BY c.started_at DESC LIMIT 30`, { f: from, t: to });
  const automations = await all(`SELECT a.id, a.name, ${STATS} FROM automations a JOIN automation_runs ar ON ar.automation_id = a.id JOIN campaign_recipients r ON r.automation_run_id = ar.id
      WHERE r.created_at BETWEEN :f AND :t GROUP BY a.id ORDER BY a.name`, { f: from, t: to });
  const optouts = await one(`SELECT COUNT(*) AS n FROM contact_optouts WHERE created_at BETWEEN :f AND :t`, { f: from, t: to });
  const campaigns = [];
  for (const c of top) campaigns.push({ id: Number(c.id), name: c.name, channel: c.channel, status: c.status, started_at: c.started_at, ...(await campaignStats(Number(c.id))) });
  return {
    channels: CHANNELS.map((ch) => ({ channel: ch, ...statsOf(byChannel.find((x) => x.channel === ch) ?? null) })),
    daily: daily.map((d) => ({ day: d.day, channel: d.channel, n: Number(d.n) })),
    campaigns,
    automations: automations.map((a) => ({ id: Number(a.id), name: a.name, ...statsOf(a) })),
    optouts: num(optouts, 'n'),
  };
}

// ------------------------------------------------------------------ background job
let running = false;
/** One pass: due schedules, queued messages, due automation steps, inactivity checks. Safe to call often. */
export async function tick(): Promise<{ started: number; sent: number; failed: number; steps: number }> {
  if (running) return { started: 0, sent: 0, failed: 0, steps: 0 };
  running = true;
  const client = await getPool().connect().catch(() => null);
  if (!client) {
    running = false;
    return { started: 0, sent: 0, failed: 0, steps: 0 };
  }
  try {
    const lock = await client.query('SELECT pg_try_advisory_lock(424243) AS ok');
    if (!lock.rows[0]?.ok) return { started: 0, sent: 0, failed: 0, steps: 0 };
    try {
      const started = await startDue();
      const q = await processQueue();
      const { processDue, scanInactive } = await import('./automations.js');
      await scanInactive();
      const steps = await processDue();
      return { started, ...q, steps };
    } finally {
      await client.query('SELECT pg_advisory_unlock(424243)');
    }
  } finally {
    client.release();
    running = false;
  }
}

let timer: NodeJS.Timeout | null = null;
export function startCampaignWorker(log: (m: string) => void): void {
  if (timer || process.env.NODE_ENV === 'test' || process.env.CAMPAIGN_WORKER === 'off') return;
  timer = setInterval(() => {
    tick().then((r) => { if (r.started || r.sent || r.failed) log(`[aarna] campaigns: ${r.started} started, ${r.sent} sent, ${r.failed} failed, ${r.steps} automation steps`); }).catch((e) => log(`[aarna] campaign worker: ${(e as Error).message}`));
  }, 60_000);
  timer.unref?.();
}

export { nowIst };
