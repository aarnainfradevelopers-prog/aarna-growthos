import * as Audit from '../core/audit.js';
import { currentUser } from '../core/context.js';
import { all, one, value, type Params } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import { HANDLED, sendJson, type Req } from '../core/http.js';
import { hit } from '../core/rateLimiter.js';
import * as ListQuery from '../services/listQuery.js';
import {
  CHANNELS, CHANNEL_LABEL, DEFAULT_GRAPH_VERSION, META_CHANNELS, allIntegrations, getIntegration, isChannel, isPush, isWeb, markError, markEvent,
  newToken, publicBase, requiredMissing, safeEqual, saveIntegration, statusOf, validMetaSignature, type Channel, type Integration,
} from '../services/integrations.js';
import { MAPPABLE, fingerprint, flatten, intake, mapRecord, parseCsv, recordsOf, type IntakeResult } from '../services/leadIntake.js';
import { handleLeadgen, handleWhatsApp, subscribeChannel, syncLeadForms, verifyChannel } from '../services/metaLeads.js';
import { DEFAULT_LINKEDIN_VERSION, opvListings, readGoogleLead, receiveGoogleLead, syncLinkedIn, verifyLinkedIn, type GoogleLead } from '../services/adLeads.js';

/**
 * Lead Integrations (Settings › Integrations) and the public webhook endpoints the providers call:
 *   GET/POST /api/hooks/meta                          Facebook & Instagram Lead Ads, WhatsApp (one Meta app)
 *   GET/POST /api/hooks/portals/{channel}/{token}     99acres, MagicBricks, Housing.com, NoBroker, Square Yards, Justdial
 *   GET/POST /api/hooks/web/{channel}/{token}         enquiry forms on OPV Website, OPV AI Realty Tech, Aarna Infra Website
 *   GET      /api/feeds/{channel}/{token}/listings    available units for each website (read by its server)
 *   GET/POST /api/hooks/google-ads/{token}            Google Ads lead forms (with the form's webhook key)
 */

// ------------------------------------------------------------------ admin view
const mask = (s: string | undefined) => (s ? (s.length > 8 ? `••••${s.slice(-4)}` : '••••') : null);

function base(req: Req) {
  return publicBase(req.header('x-forwarded-host') ?? req.header('host'), req.header('x-forwarded-proto'));
}

async function view(i: Integration, ctx: { meta: Integration | null; fb: Integration | null; stats: Map<string, Record<string, number>>; base: string }) {
  const r = i.row;
  const s = i.settings;
  const out: Record<string, unknown> = {
    channel: i.channel, label: CHANNEL_LABEL[i.channel], enabled: i.enabled, status: statusOf(i, ctx.meta, ctx.fb), missing: requiredMissing(i, ctx.meta, ctx.fb),
    verified_at: r.verified_at, verified_detail: r.verified_detail, last_event_at: r.last_event_at, last_success_at: r.last_success_at,
    last_error: r.last_error, last_error_at: r.last_error_at, last_sync_at: r.last_sync_at, sync_cursor: r.sync_cursor,
    stats: ctx.stats.get(i.channel) ?? { created: 0, duplicate: 0, failed: 0 },
    settings: {
      assign_mode: s.assign_mode ?? 'none', assign_user_id: s.assign_user_id ?? null, assign_team_id: s.assign_team_id ?? null, default_project_id: s.default_project_id ?? null,
    },
  };
  const st = out.settings as Record<string, unknown>;
  if (i.channel === 'meta') {
    Object.assign(st, { app_id: s.app_id ?? '', graph_version: s.graph_version ?? DEFAULT_GRAPH_VERSION, webhook_verified_at: s.webhook_verified_at ?? null });
    out.secrets = { app_secret: mask(i.secrets.app_secret) };
    out.verify_token = i.secrets.verify_token ?? null; // pasted into Meta's webhook settings, so admins can see it
    out.webhook_url = `${ctx.base}/api/hooks/meta`;
  } else if (i.channel === 'facebook') {
    Object.assign(st, { page_id: s.page_id ?? '' });
    out.secrets = { page_token: mask(i.secrets.page_token) };
  } else if (i.channel === 'whatsapp') {
    Object.assign(st, { phone_number_id: s.phone_number_id ?? '', waba_id: s.waba_id ?? '' });
    out.secrets = { access_token: mask(i.secrets.access_token) };
  } else if (i.channel === 'google_ads') {
    Object.assign(st, { campaign_names: s.campaign_names ?? {} });
    out.webhook_url = i.secrets.push_token ? `${ctx.base}/api/hooks/google-ads/${i.secrets.push_token}` : null;
    out.google_key = i.secrets.google_key ?? null; // pasted into the Google Ads lead form, so admins can see it
  } else if (i.channel === 'linkedin') {
    Object.assign(st, { ad_account_id: s.ad_account_id ?? '', api_version: s.api_version ?? DEFAULT_LINKEDIN_VERSION, client_id: s.client_id ?? '', token_expires_at: s.token_expires_at ?? null, campaign_names: s.campaign_names ?? {} });
    out.secrets = { access_token: mask(i.secrets.access_token), client_secret: mask(i.secrets.client_secret), refresh_token: mask(i.secrets.refresh_token) };
  } else if (isPush(i.channel)) {
    Object.assign(st, { field_map: s.field_map ?? {} });
    out.push_url = i.secrets.push_token ? `${ctx.base}/api/hooks/${isWeb(i.channel) ? 'web' : 'portals'}/${i.channel}/${i.secrets.push_token}` : null;
    if (isWeb(i.channel)) {
      Object.assign(st, { publish_listings: !!s.publish_listings, feed_prices: !!s.feed_prices, feed_project_ids: s.feed_project_ids ?? [] });
      out.feed_url = s.publish_listings && i.secrets.feed_token ? `${ctx.base}/api/feeds/${i.channel}/${i.secrets.feed_token}/listings` : null;
    }
  }
  return out;
}

export async function index(req: Req) {
  const list = await allIntegrations();
  const meta = list.find((i) => i.channel === 'meta') ?? null;
  const fb = list.find((i) => i.channel === 'facebook') ?? null;
  const rows = await all(`SELECT channel, status, COUNT(*) AS n FROM lead_inbox WHERE received_at > NOW() - INTERVAL '30 days' GROUP BY channel, status`);
  const stats = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const m = stats.get(r.channel) ?? { created: 0, duplicate: 0, failed: 0 };
    m[r.status] = Number(r.n);
    stats.set(r.channel, m);
  }
  const ctx = { meta, fb, stats, base: base(req) };
  const order = CHANNELS as readonly string[];
  const items = await Promise.all(list.sort((a, b) => order.indexOf(a.channel) - order.indexOf(b.channel)).map((i) => view(i, ctx)));
  return { items, base_url: ctx.base, site_url_set: !!process.env.SITE_URL, encrypted: !!process.env.INTEGRATIONS_KEY, mappable: MAPPABLE };
}

const channelParam = (req: Req): Channel => {
  const c = req.params.channel;
  if (!isChannel(c)) throw HttpError.notFound('Integration');
  return c;
};

const idLike = (v: string) => /^[0-9]{5,25}$/.test(v);

/** Saves options and (write-only) secrets. Changing a credential clears the last verification. */
export async function save(req: Req) {
  const channel = channelParam(req);
  const body = await req.json();
  const cur = (await getIntegration(channel))!;
  const s = (body.settings && typeof body.settings === 'object' ? body.settings : {}) as Record<string, unknown>;
  const secretsIn = (body.secrets && typeof body.secrets === 'object' ? body.secrets : {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const settings: Record<string, unknown> = {};
  const secrets: Record<string, string | null> = {};
  const str = (k: string) => (s[k] === undefined ? undefined : String(s[k] ?? '').trim());
  const sec = (k: string) => (secretsIn[k] === undefined || secretsIn[k] === '' ? undefined : String(secretsIn[k]).trim());

  // assignment & project (every lead channel)
  if (channel !== 'meta') {
    const mode = str('assign_mode');
    if (mode !== undefined) {
      if (!['none', 'user', 'round_robin'].includes(mode)) errors.assign_mode = 'Choose How New Leads Are Assigned.';
      else settings.assign_mode = mode;
    }
    for (const k of ['assign_user_id', 'assign_team_id', 'default_project_id']) {
      const v = str(k);
      if (v === undefined) continue;
      if (v && !/^\d+$/.test(v)) errors[k] = 'Choose From The List.';
      else settings[k] = v ? Number(v) : null;
    }
    if (settings.assign_user_id && !(await value('SELECT 1 FROM users WHERE id = :id AND is_active = 1 AND deleted_at IS NULL', { id: settings.assign_user_id }))) errors.assign_user_id = 'Choose An Active User.';
    if ((settings.assign_mode ?? cur.settings.assign_mode) === 'user' && !(settings.assign_user_id ?? cur.settings.assign_user_id)) errors.assign_user_id = 'Choose Who Receives The Leads.';
    if (settings.assign_team_id && !(await value('SELECT 1 FROM teams WHERE id = :id AND deleted_at IS NULL', { id: settings.assign_team_id }))) errors.assign_team_id = 'Choose A Team.';
    if (settings.default_project_id && !(await value('SELECT 1 FROM projects WHERE id = :id AND deleted_at IS NULL', { id: settings.default_project_id }))) errors.default_project_id = 'Choose A Project.';
  }
  let credentialChanged = false;
  if (channel === 'meta') {
    const appId = str('app_id');
    if (appId !== undefined) appId && !idLike(appId) ? (errors.app_id = 'The App ID Is A Number From The Meta App Dashboard.') : (settings.app_id = appId);
    const ver = str('graph_version');
    if (ver !== undefined) /^v\d{2}\.0$/.test(ver) ? (settings.graph_version = ver) : (errors.graph_version = 'Use A Version Like v25.0.');
    const secret = sec('app_secret');
    if (secret !== undefined) /^[a-f0-9]{32}$/i.test(secret) ? ((secrets.app_secret = secret), (credentialChanged = true)) : (errors.app_secret = 'The App Secret Is 32 Letters And Digits (App Settings › Basic).');
    if (!cur.secrets.verify_token) secrets.verify_token = newToken();
  } else if (channel === 'facebook') {
    const page = str('page_id');
    if (page !== undefined) page && !idLike(page) ? (errors.page_id = 'The Page ID Is A Number (Page › About › Page Transparency, Or Meta Business Suite).') : ((settings.page_id = page), (credentialChanged ||= page !== cur.settings.page_id));
    const t = sec('page_token');
    if (t !== undefined) t.length < 40 || /\s/.test(t) ? (errors.page_token = 'Paste The Full Page Access Token.') : ((secrets.page_token = t), (credentialChanged = true));
  } else if (channel === 'whatsapp') {
    const pn = str('phone_number_id');
    if (pn !== undefined) pn && !idLike(pn) ? (errors.phone_number_id = 'The Phone Number ID Is A Number (WhatsApp › API Setup).') : ((settings.phone_number_id = pn), (credentialChanged ||= pn !== cur.settings.phone_number_id));
    const waba = str('waba_id');
    if (waba !== undefined) waba && !idLike(waba) ? (errors.waba_id = 'The WhatsApp Business Account ID Is A Number (WhatsApp › API Setup).') : (settings.waba_id = waba);
    const t = sec('access_token');
    if (t !== undefined) t.length < 40 || /\s/.test(t) ? (errors.access_token = 'Paste The Full Access Token (A System User Token Is Recommended).') : ((secrets.access_token = t), (credentialChanged = true));
  } else if (channel === 'google_ads') {
    if (!cur.secrets.push_token) secrets.push_token = newToken();
    if (!cur.secrets.google_key) secrets.google_key = newToken().slice(0, 32);
  } else if (channel === 'linkedin') {
    const acct = str('ad_account_id');
    if (acct !== undefined) acct && !/^\d{5,20}$/.test(acct) ? (errors.ad_account_id = 'The Ad Account ID Is A Number (Campaign Manager › Account Settings).') : ((settings.ad_account_id = acct), (credentialChanged ||= acct !== cur.settings.ad_account_id));
    const ver = str('api_version');
    if (ver !== undefined) /^20\d{2}(0[1-9]|1[0-2])$/.test(ver) ? (settings.api_version = ver) : (errors.api_version = 'Use A Version Like 202610 (Year And Month).');
    const cid = str('client_id');
    if (cid !== undefined) cid && !/^[A-Za-z0-9]{8,40}$/.test(cid) ? (errors.client_id = 'The Client ID Is On The App’s Auth Tab.') : (settings.client_id = cid);
    const t = sec('access_token');
    if (t !== undefined) t.length < 30 || /\s/.test(t) ? (errors.access_token = 'Paste The Full Access Token.') : ((secrets.access_token = t), (credentialChanged = true), (settings.token_expires_at = null));
    const cs = sec('client_secret');
    if (cs !== undefined) cs.length < 8 || /\s/.test(cs) ? (errors.client_secret = 'Paste The Primary Client Secret.') : (secrets.client_secret = cs);
    const rt = sec('refresh_token');
    if (rt !== undefined) rt.length < 30 || /\s/.test(rt) ? (errors.refresh_token = 'Paste The Full Refresh Token.') : ((secrets.refresh_token = rt), (credentialChanged = true));
  } else if (isPush(channel)) {
    if (isWeb(channel)) {
      if (s.publish_listings !== undefined) settings.publish_listings = !!s.publish_listings;
      if (s.feed_prices !== undefined) settings.feed_prices = !!s.feed_prices;
      if (s.feed_project_ids !== undefined) {
        const ids = Array.isArray(s.feed_project_ids) ? [...new Set(s.feed_project_ids.map(Number))].filter((n) => Number.isInteger(n) && n > 0).slice(0, 200) : [];
        settings.feed_project_ids = ids;
      }
      if (settings.publish_listings && !cur.secrets.feed_token) secrets.feed_token = newToken();
    }
    if (s.field_map !== undefined) {
      const fm: Record<string, string> = {};
      if (s.field_map && typeof s.field_map === 'object') {
        for (const [k, v] of Object.entries(s.field_map as Record<string, unknown>)) {
          if (!(MAPPABLE as readonly string[]).includes(k)) continue;
          const name = String(v ?? '').trim();
          if (name) fm[k] = name.slice(0, 80);
        }
      }
      settings.field_map = fm;
    }
    if (!cur.secrets.push_token) secrets.push_token = newToken();
  }
  if ((channel === 'google_ads' || channel === 'linkedin') && s.campaign_names !== undefined) {
    const names: Record<string, string> = {};
    for (const [k, val] of Object.entries((s.campaign_names && typeof s.campaign_names === 'object' ? s.campaign_names : {}) as Record<string, unknown>)) {
      const id = String(k).trim();
      const name = String(val ?? '').trim().slice(0, 120);
      if (!id && !name) continue;
      if (!/^\d{3,20}$/.test(id)) errors.campaign_names = 'Campaign IDs Are Numbers.';
      else if (name) names[id] = name;
    }
    if (Object.keys(names).length > 100) errors.campaign_names = 'Name Up To 100 Campaigns.';
    settings.campaign_names = names;
  }
  if (Object.keys(errors).length) throw HttpError.validation(errors);
  const enabled = body.enabled === undefined ? undefined : !!body.enabled;
  await saveIntegration(channel, { enabled, settings, secrets, userId: currentUser()!.id, resetVerification: credentialChanged });
  const changed = [...Object.keys(settings), ...Object.keys(secrets).map((k) => `${k} (secret)`), ...(enabled !== undefined && enabled !== cur.enabled ? [enabled ? 'enabled' : 'disabled'] : [])];
  if (changed.length) await Audit.log('updated', 'integrations', channel, `Updated ${CHANNEL_LABEL[channel]}: ${changed.join(', ')}`.slice(0, 255));
  return index(req);
}

export async function verify(req: Req) {
  const channel = channelParam(req);
  if (channel === 'google_ads') throw new HttpError(422, 'Google Ads Is Checked By Google: Click “Send Test Data” On The Lead Form In Google Ads. The Card Turns Connected When It Arrives.');
  if (channel === 'linkedin') {
    await hit(`integration-verify:${currentUser()!.id}`, 20, 600);
    try {
      const detail = await verifyLinkedIn();
      await Audit.log('verified', 'integrations', channel, `Checked ${CHANNEL_LABEL[channel]}: ${detail}`.slice(0, 255));
      return { ok: true, detail, ...(await index(req)) };
    } catch (e) {
      throw new HttpError(422, (e as Error).message);
    }
  }
  if (!(META_CHANNELS as readonly string[]).includes(channel)) throw new HttpError(422, 'Portals Have No Status API. Their Status Changes To “Receiving” When The First Real Enquiry Arrives.');
  await hit(`integration-verify:${currentUser()!.id}`, 20, 600);
  try {
    const detail = await verifyChannel(channel as 'facebook' | 'instagram' | 'whatsapp');
    await Audit.log('verified', 'integrations', channel, `Checked ${CHANNEL_LABEL[channel]}: ${detail}`.slice(0, 255));
    return { ok: true, detail, ...(await index(req)) };
  } catch (e) {
    throw new HttpError(422, (e as Error).message);
  }
}

export async function subscribe(req: Req) {
  const channel = channelParam(req);
  if (channel !== 'facebook' && channel !== 'whatsapp') throw HttpError.notFound('Action');
  await hit(`integration-verify:${currentUser()!.id}`, 20, 600);
  try {
    const detail = await subscribeChannel(channel);
    await Audit.log('updated', 'integrations', channel, `Subscribed The Meta App To ${CHANNEL_LABEL[channel]} Webhooks`);
    return { ok: true, detail, ...(await index(req)) };
  } catch (e) {
    throw new HttpError(422, (e as Error).message);
  }
}

export async function sync(req: Req) {
  const channel = channelParam(req);
  if (channel !== 'facebook' && channel !== 'instagram' && channel !== 'linkedin') throw new HttpError(422, 'Only Facebook, Instagram And LinkedIn Leads Can Be Pulled. Other Channels Deliver Enquiries To The CRM Themselves.');
  await hit(`integration-sync:${currentUser()!.id}`, 10, 600);
  const days = Number((await req.json()).days ?? 0);
  if (days && (!Number.isInteger(days) || days < 1 || days > 90)) throw HttpError.validation({ days: 'Choose 1 To 90 Days.' });
  if (channel === 'linkedin') {
    try {
      const r = await syncLinkedIn({ days: days || undefined });
      await Audit.log('synced', 'integrations', 'linkedin', `Pulled LinkedIn Leads: ${r.created} New, ${r.duplicates} Repeat, ${r.failed} Failed (${r.forms} Forms)`);
      return { ok: true, result: r, ...(await index(req)) };
    } catch (e) {
      throw new HttpError(422, (e as Error).message);
    }
  }
  try {
    const r = await syncLeadForms({ days: days || undefined });
    await Audit.log('synced', 'integrations', 'facebook', `Pulled Lead Forms: ${r.created} New, ${r.duplicates} Repeat, ${r.failed} Failed (${r.forms} Forms)`);
    return { ok: true, result: r, ...(await index(req)) };
  } catch (e) {
    throw new HttpError(422, (e as Error).message);
  }
}

export async function rotate(req: Req) {
  const channel = channelParam(req);
  if (channel === 'google_ads') {
    await saveIntegration(channel, { secrets: { push_token: newToken(), google_key: newToken().slice(0, 32) }, userId: currentUser()!.id, resetVerification: true });
    await Audit.log('updated', 'integrations', channel, 'Generated A New Webhook URL And Key For Google Ads Lead Forms');
    return index(req);
  }
  if (isWeb(channel) && ((await req.json().catch(() => ({}))) as Record<string, unknown>).what === 'feed') {
    await saveIntegration(channel, { secrets: { feed_token: newToken() }, userId: currentUser()!.id });
    await Audit.log('updated', 'integrations', channel, `Generated A New Listings Feed URL For ${CHANNEL_LABEL[channel]}`);
    return index(req);
  }
  if (channel !== 'meta' && !isPush(channel)) throw HttpError.notFound('Action');
  await saveIntegration(channel, { secrets: { [channel === 'meta' ? 'verify_token' : 'push_token']: newToken() }, userId: currentUser()!.id, ...(channel === 'meta' ? { settings: { webhook_verified_at: null } } : {}) });
  await Audit.log('updated', 'integrations', channel, `Generated A New ${channel === 'meta' ? 'webhook verify token' : 'push URL'} For ${CHANNEL_LABEL[channel]}`);
  return index(req);
}

/** Shows how a sample request from a portal would be read — nothing is saved. */
export async function parseTest(req: Req) {
  const body = await req.json();
  const channel = String(body.channel ?? '');
  if (!isPush(channel)) throw HttpError.validation({ channel: 'Choose a portal.' });
  const text = String(body.payload ?? '').trim();
  if (!text) throw HttpError.validation({ payload: 'Paste A Sample Request Body From The Portal.' });
  const parsed = parseLoose(text);
  if (!parsed) throw HttpError.validation({ payload: 'This Is Neither JSON Nor Form Data (key=value&…).' });
  const integ = await getIntegration(channel);
  const fieldMap = { ...(integ?.settings.field_map ?? {}), ...((body.field_map && typeof body.field_map === 'object') ? body.field_map : {}) } as Record<string, string>;
  const records = recordsOf(parsed).slice(0, 20);
  const out = [];
  for (const rec of records) {
    const flat = flatten(rec);
    const m = mapRecord(flat, fieldMap);
    const r = await intake({ channel, via: 'webhook', ...m }, { dryRun: true });
    out.push({ fields: Object.keys(flat), mapped: { name: m.name, phone: m.phone, email: m.email, city: m.city, project: m.projectHint, message: m.message, budget_min: m.budgetMin, budget_max: m.budgetMax, property_type: m.propertyType, external_id: m.externalId }, used: m.used, outcome: r.status, matched_by: r.matchedBy ?? null, lead_id: r.leadId ?? null, error: r.error ?? null });
  }
  return { records: out };
}

function parseLoose(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    if (/^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(text.replace(/\n/g, ''))) return Object.fromEntries(new URLSearchParams(text.replace(/\n/g, '')));
    return null;
  }
}

// ------------------------------------------------------------------ file import (portal exports, ad exports)
export async function importFile(req: Req) {
  const body = await req.json();
  const channel = String(body.channel ?? '');
  if (!isChannel(channel) || channel === 'meta') throw HttpError.validation({ channel: 'Choose where these leads came from.' });
  const csv = String(body.csv ?? '');
  if (!csv.trim()) throw HttpError.validation({ csv: 'Choose A CSV File.' });
  const rows = parseCsv(csv);
  if (rows.length < 2) throw HttpError.validation({ csv: 'The File Needs A Header Row And At Least One Lead.' });
  if (rows.length > 2001) throw HttpError.validation({ csv: 'Import Up To 2,000 Leads At A Time.' });
  const header = rows[0].map((h) => h.trim());
  const fieldMap = (body.field_map && typeof body.field_map === 'object' ? body.field_map : {}) as Record<string, string>;
  const dry = body.dry_run !== false;
  const summary = { total: rows.length - 1, created: 0, duplicate: 0, failed: 0, skipped: 0 };
  const preview: unknown[] = [];
  let used: Record<string, string> = {};
  if (!dry) await hit(`integration-import:${currentUser()!.id}`, 10, 600);
  for (const [i, r] of rows.slice(1).entries()) {
    const rec: Record<string, string> = {};
    header.forEach((h, j) => h && r[j] !== undefined && r[j].trim() !== '' && (rec[h] = r[j].trim()));
    const flat = flatten(rec);
    const m = mapRecord(flat, fieldMap);
    if (i === 0) used = m.used;
    const res: IntakeResult = await intake({ channel, via: 'import', ...m, externalId: m.externalId ? `import:${m.externalId}` : fingerprint(channel, flat), payload: { row: i + 2, ...rec } }, { dryRun: dry });
    summary[res.status]++;
    if (preview.length < 25) preview.push({ row: i + 2, name: m.name, phone: m.phone, email: m.email, project: m.projectHint, outcome: res.status, error: res.error ?? null, lead_id: res.leadId ?? null });
  }
  if (!dry) await Audit.log('imported', 'integrations', channel, `Imported ${summary.total} Row(s) As ${CHANNEL_LABEL[channel]}: ${summary.created} New, ${summary.duplicate} Repeat, ${summary.failed} Failed, ${summary.skipped} Already Imported`);
  return { dry_run: dry, header, used, summary, preview };
}

// ------------------------------------------------------------------ lead inbox (every enquiry received)
const INBOX_STATUS = ['created', 'duplicate', 'failed', 'ignored'];
export async function inbox(req: Req) {
  const where: string[] = [];
  const params: Params = {};
  ListQuery.enumFilter(req, 'channel', 'i.channel', CHANNELS, where, params);
  ListQuery.enumFilter(req, 'status', 'i.status', INBOX_STATUS, where, params);
  ListQuery.enumFilter(req, 'via', 'i.via', ['webhook', 'pull', 'import'], where, params);
  ListQuery.search(req, ['i.name', 'i.phone', 'i.email', 'i.project_hint'], where, params);
  ListQuery.dateFilter(req, 'i.received_at', where, params);
  const select = `SELECT i.id, i.channel, i.via, i.external_id, i.status, i.lead_id, i.matched_by, i.name, i.phone, i.email, i.project_hint, i.message, i.detail, i.error, i.received_at,
      l.name AS lead_name, u.name AS assigned_name FROM lead_inbox i LEFT JOIN leads l ON l.id = i.lead_id LEFT JOIN users u ON u.id = l.assigned_to`;
  const page = await ListQuery.paginate(req, select, where, params, 'i.received_at DESC, i.id DESC', (r) => ({ ...r, id: Number(r.id), lead_id: r.lead_id === null ? null : Number(r.lead_id), channel_label: CHANNEL_LABEL[r.channel as Channel] ?? r.channel }));
  const counts = await all(`SELECT status, COUNT(*) AS n FROM lead_inbox WHERE received_at > NOW() - INTERVAL '30 days' GROUP BY status`);
  return { ...page, counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
}

export async function inboxShow(req: Req) {
  const r = await one('SELECT * FROM lead_inbox WHERE id = :id', { id: Number(req.params.id) });
  if (!r) throw HttpError.notFound('Enquiry');
  return { ...r, id: Number(r.id), channel_label: CHANNEL_LABEL[r.channel as Channel] ?? r.channel };
}

/** Runs a failed enquiry again (re-fetching a Meta lead, or re-reading the stored portal/WhatsApp payload). */
export async function inboxRetry(req: Req) {
  const r = await one('SELECT * FROM lead_inbox WHERE id = :id', { id: Number(req.params.id) });
  if (!r) throw HttpError.notFound('Enquiry');
  if (r.status !== 'failed') throw new HttpError(422, 'Only Failed Enquiries Can Be Retried.');
  const payload = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload ?? {};
  let res: IntakeResult | null = null;
  if ((r.channel === 'facebook' || r.channel === 'instagram') && r.external_id) {
    const fb = await getIntegration('facebook');
    res = await handleLeadgen({ leadgen_id: r.external_id, page_id: fb?.settings.page_id });
  } else if (r.channel === 'whatsapp' && payload.message) {
    const out = await handleWhatsApp({ metadata: {}, contacts: payload.contact ? [payload.contact] : [], messages: [payload.message] });
    res = out[0] ?? null;
  } else if (r.channel === 'google_ads') {
    res = await intake({ channel: 'google_ads', via: 'webhook', ...readGoogleLead(payload as GoogleLead, await getIntegration('google_ads')), externalId: r.external_id });
  } else if (isPush(r.channel)) {
    const integ = await getIntegration(r.channel);
    const { row: _row, ...rec } = payload as Record<string, unknown>;
    const m = mapRecord(flatten(rec), integ?.settings.field_map ?? {});
    res = await intake({ channel: r.channel, via: r.via === 'import' ? 'import' : 'webhook', ...m, externalId: r.external_id, payload });
  }
  if (!res) throw new HttpError(422, 'This Enquiry Cannot Be Retried. Check The Integration Settings.');
  if (res.status === 'failed') throw new HttpError(422, res.error ?? 'Still Failing.');
  await Audit.log('retried', 'integrations', String(r.id), `Retried Enquiry #${r.id}: ${res.status}`);
  return { ok: true, result: res };
}

// ------------------------------------------------------------------ public webhooks
/** Meta's webhook check (GET) and deliveries (POST, signed with the app secret). */
export async function metaVerify(req: Req) {
  const meta = await getIntegration('meta');
  const mode = req.query('hub.mode');
  const tokenSent = req.query('hub.verify_token');
  const challenge = req.query('hub.challenge');
  const ok = mode === 'subscribe' && !!meta?.secrets.verify_token && safeEqual(tokenSent, meta.secrets.verify_token) && /^[\w.-]{1,200}$/.test(challenge);
  if (!ok) throw new HttpError(403, 'Verification Failed.');
  await saveIntegration('meta', { settings: { webhook_verified_at: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' ') } });
  await markEvent('meta');
  req.res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(challenge);
  return HANDLED;
}

export async function metaReceive(req: Req) {
  await hit(`hook:meta:${req.ip()}`, 600, 60, 'Too many requests.');
  const raw = await req.rawBody();
  const meta = await getIntegration('meta');
  if (!meta?.secrets.app_secret) throw new HttpError(503, 'Webhook Not Configured.');
  if (!validMetaSignature(raw, req.header('x-hub-signature-256'), meta.secrets.app_secret)) {
    await markError('meta', 'A Webhook Call Was Rejected: The Signature Did Not Match The Saved App Secret.');
    throw new HttpError(401, 'Invalid Signature.');
  }
  await markEvent('meta');
  let body: any;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
  const results: string[] = [];
  for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
    for (const ch of Array.isArray(entry?.changes) ? entry.changes : []) {
      try {
        if (body.object === 'page' && ch.field === 'leadgen') {
          const r = await handleLeadgen(ch.value ?? {});
          if (r) results.push(r.status);
        } else if (body.object === 'whatsapp_business_account' && ch.field === 'messages') {
          // Campaign messages: delivery / read receipts, replies and STOP requests.
          const Campaigns = await import('../services/campaigns.js');
          if (Array.isArray(ch.value?.statuses)) await Campaigns.whatsappStatuses(ch.value.statuses);
          for (const m of Array.isArray(ch.value?.messages) ? ch.value.messages : []) if (m?.from) await Campaigns.whatsappInbound(String(m.from), m.text?.body ?? m.button?.text ?? null);
          for (const r of await handleWhatsApp(ch.value ?? {})) results.push(r.status);
        }
      } catch (e) {
        console.error('[aarna] meta webhook item failed:', (e as Error).message);
        results.push('failed');
      }
    }
  }
  return { ok: true, processed: results.length };
}

/** Portal push: JSON, form-encoded or query-string enquiries, authenticated by the secret token in the URL. */
export async function portalReceive(req: Req) {
  const channel = req.params.channel;
  await hit(`hook:portal:${req.ip()}`, 300, 60, 'Too many requests.');
  if (!isPush(channel)) throw HttpError.notFound('Endpoint');
  const integ = await getIntegration(channel);
  if (!integ?.secrets.push_token || !safeEqual(req.params.token, integ.secrets.push_token)) throw new HttpError(404, 'Endpoint Not Found.');
  if (!integ.enabled) throw new HttpError(403, `${CHANNEL_LABEL[channel]} Is Switched Off In The CRM.`);
  const query = Object.fromEntries([...req.url.searchParams.entries()].filter(([k]) => k !== 'dry_run'));
  let body: unknown = {};
  if (req.method === 'POST') {
    const raw = (await req.rawBody()).toString('utf8').trim();
    const type = req.header('content-type') ?? '';
    if (raw) {
      if (type.includes('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(raw));
      else body = parseLoose(raw) ?? null;
      if (body === null) throw new HttpError(400, 'Send JSON Or Form Data.');
    }
  }
  const records = recordsOf(Array.isArray(body) ? body : { ...query, ...(body as object) }).filter((r) => Object.keys(r).length);
  if (!records.length || (req.method === 'GET' && !Object.keys(query).length)) {
    return { ok: true, message: `Aarna CRM Is Ready To Receive ${CHANNEL_LABEL[channel]} Enquiries At This Address.` };
  }
  await markEvent(channel);
  const dry = req.query('dry_run') === '1';
  const results: { status: string; error?: string }[] = [];
  for (const rec of records.slice(0, 200)) {
    const flat = flatten(rec);
    const m = mapRecord(flat, integ.settings.field_map ?? {});
    const r = await intake({ channel, via: 'webhook', ...m, externalId: m.externalId ?? fingerprint(channel, flat), payload: rec }, { dryRun: dry });
    results.push({ status: r.status, ...(r.error ? { error: r.error } : {}) });
  }
  const count = (s: string) => results.filter((r) => r.status === s).length;
  const summary = { ok: count('failed') === 0, dry_run: dry, received: results.length, created: count('created'), duplicates: count('duplicate'), already_received: count('skipped'), failed: count('failed'), errors: results.filter((r) => r.error).map((r) => r.error).slice(0, 5) };
  if (!dry && summary.failed && summary.failed === summary.received) await markError(channel, `An Enquiry Was Rejected: ${summary.errors[0] ?? 'unreadable'}`);
  if (summary.failed === summary.received) {
    sendJson(req.res, summary, 422);
    return HANDLED;
  }
  return summary;
}


/** Google Ads lead form webhook: the URL carries a secret token and the body carries the form's key. */
export async function googleReceive(req: Req) {
  await hit(`hook:google:${req.ip()}`, 300, 60, 'Too many requests.');
  const integ = await getIntegration('google_ads');
  if (!integ?.secrets.push_token || !safeEqual(req.params.token, integ.secrets.push_token)) throw new HttpError(404, 'Endpoint Not Found.');
  if (req.method === 'GET') return { ok: true, message: 'Aarna CRM Is Ready To Receive Google Ads Lead Form Webhooks At This Address.' };
  if (!integ.enabled) throw new HttpError(403, 'Google Ads Lead Forms Are Switched Off In The CRM.');
  let body: GoogleLead;
  try {
    body = JSON.parse((await req.rawBody()).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
  if (!body || typeof body !== 'object' || !safeEqual(String(body.google_key ?? ''), integ.secrets.google_key ?? '')) {
    await markError('google_ads', 'A Lead Was Rejected: Its Key Does Not Match. Copy The Key From The CRM Into The Lead Form’s Webhook Settings In Google Ads.');
    throw new HttpError(403, 'Invalid Key.');
  }
  const r = await receiveGoogleLead(body);
  if (r.status === 'failed') await markError('google_ads', `A Lead Was Rejected: ${r.error ?? 'unreadable'}`);
  return {}; // Google expects HTTP 200 with an empty JSON object
}

/** Listings for a company website (opv, opvairealtytech, aarnainfra), read by the website's own server with the private feed token. */
export async function opvFeed(req: Req) {
  const channel = req.params.channel || 'opv';
  if (!isWeb(channel)) throw new HttpError(404, 'Feed Not Found.');
  await hit(`feed:${channel}:${req.ip()}`, 120, 60, 'Too many requests.');
  const integ = await getIntegration(channel);
  if (!integ?.secrets.feed_token || !integ.settings.publish_listings || !safeEqual(req.params.token, integ.secrets.feed_token)) throw new HttpError(404, 'Feed Not Found.');
  const data = await opvListings(!!integ.settings.feed_prices, Array.isArray(integ.settings.feed_project_ids) ? integ.settings.feed_project_ids.map(Number) : null);
  req.res.setHeader('Cache-Control', 'private, max-age=300');
  return data;
}
