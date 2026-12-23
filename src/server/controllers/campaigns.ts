import * as Audit from '../core/audit.js';
import { currentUser } from '../core/context.js';
import { one, run } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import { HANDLED, type Req } from '../core/http.js';
import { hit } from '../core/rateLimiter.js';
import * as V from '../core/validator.js';
import { getIntegration, newToken, publicBase, safeEqual, saveIntegration } from '../services/integrations.js';
import * as P from '../services/campaignProviders.js';
import * as C from '../services/campaigns.js';
import { config } from '../core/config.js';

/**
 * Campaigns & Automations actions beyond plain create/edit: provider setup, audience preview, send / schedule /
 * pause / resume / cancel, test messages, analytics, and the public endpoints (open & click tracking, unsubscribe,
 * MSG91 delivery reports, Bland AI call results).
 */

const me = () => currentUser()!;
const baseOf = (req: Req) => publicBase(req.header('x-forwarded-host') ?? req.header('host'), req.header('x-forwarded-proto'));
const mask = (v?: string) => (v ? `••••${v.slice(-4)}` : null);

// ------------------------------------------------------------------ provider setup
export async function setup(req: Req) {
  const base = baseOf(req);
  C.setPublicBase(base);
  const wa = await getIntegration('whatsapp');
  const msg = await getIntegration('msg91');
  const bl = await getIntegration('bland');
  return {
    email: { ready: P.emailReady(), from: config.mail.from || null, host: config.mail.host || null, note: P.emailReady() ? null : await C.channelReady('email') },
    whatsapp: { ready: !!(wa?.settings.phone_number_id && wa.secrets.access_token), verified: !!wa?.row.verified_at, detail: wa?.row.verified_detail ?? null, waba: !!wa?.settings.waba_id },
    sms: {
      ready: !!msg?.secrets.authkey, authkey: mask(msg?.secrets.authkey), sender_id: msg?.settings.sender_id ?? '',
      report_url: msg?.secrets.webhook_token ? `${base}/api/hooks/msg91/${msg.secrets.webhook_token}` : null, last_report_at: msg?.row.last_event_at ?? null,
    },
    voice: {
      ready: !!bl?.secrets.api_key, api_key: mask(bl?.secrets.api_key), from_number: bl?.settings.from_number ?? '', voice: bl?.settings.voice ?? '',
      verified: !!bl?.row.verified_at, detail: bl?.row.verified_detail ?? null, error: bl?.row.last_error ?? null, last_result_at: bl?.row.last_event_at ?? null,
    },
  };
}

export async function saveSetup(req: Req) {
  const provider = req.params.provider;
  const b = await req.json();
  if (provider === 'sms') {
    const d = V.check(b, { authkey: 'string:80', sender_id: 'string:6' });
    if (d.authkey && !/^[A-Za-z0-9]{16,64}$/.test(d.authkey)) throw HttpError.validation({ authkey: 'Paste The Auth Key From MSG91 › Authkey.' });
    if (d.sender_id && !/^[A-Z]{6}$/.test(String(d.sender_id).toUpperCase())) throw HttpError.validation({ sender_id: 'A DLT Sender ID Is 6 Letters.' });
    const cur = await getIntegration('msg91');
    await saveIntegration('msg91', {
      settings: { ...(d.sender_id !== undefined ? { sender_id: String(d.sender_id ?? '').toUpperCase() } : {}) },
      secrets: { ...(d.authkey ? { authkey: d.authkey } : {}), ...(!cur?.secrets.webhook_token ? { webhook_token: newToken() } : {}) }, userId: me().id,
    });
  } else if (provider === 'voice') {
    const d = V.check(b, { api_key: 'string:200', from_number: 'string:20', voice: 'string:60' });
    if (d.api_key && (d.api_key.length < 20 || /\s/.test(d.api_key))) throw HttpError.validation({ api_key: 'Paste The Full API Key From Bland AI › Settings.' });
    if (d.from_number && !/^\+\d{8,15}$/.test(d.from_number)) throw HttpError.validation({ from_number: 'Use The Number You Bought In Bland AI, Like +14155550123.' });
    const cur = await getIntegration('bland');
    await saveIntegration('bland', {
      settings: { ...(d.from_number !== undefined ? { from_number: d.from_number ?? '' } : {}), ...(d.voice !== undefined ? { voice: d.voice ?? '' } : {}) },
      secrets: { ...(d.api_key ? { api_key: d.api_key } : {}), ...(!cur?.secrets.webhook_token ? { webhook_token: newToken() } : {}) }, userId: me().id, resetVerification: !!d.api_key,
    });
    if (d.api_key) {
      try {
        const detail = await P.checkBland();
        await run(`UPDATE integrations SET verified_at = NOW(), verified_detail = :d, last_error = NULL WHERE channel = 'bland'`, { d: detail });
      } catch (e) {
        await run(`UPDATE integrations SET last_error = :m, last_error_at = NOW() WHERE channel = 'bland'`, { m: (e as Error).message.slice(0, 500) });
      }
    }
  } else throw HttpError.notFound('Provider');
  await Audit.log('updated', 'campaigns', provider, `Updated ${provider === 'sms' ? 'MSG91 SMS' : 'Bland AI Voice'} Settings`);
  return setup(req);
}

export async function whatsappTemplates() {
  try {
    return { items: await P.whatsappTemplates() };
  } catch (e) {
    throw new HttpError(422, (e as Error).message);
  }
}

// ------------------------------------------------------------------ audiences
export async function previewAudience(req: Req) {
  const b = await req.json();
  const base = b.base === 'customers' ? 'customers' : 'leads';
  const channel = (C.CHANNELS as readonly string[]).includes(String(b.channel)) ? (b.channel as C.Channel) : undefined;
  return C.audienceCount(base, C.cleanFilters(b.filters), channel);
}

// ------------------------------------------------------------------ campaign actions
async function campaign(id: number) {
  const c = await one('SELECT * FROM campaigns WHERE id = :id AND deleted_at IS NULL', { id });
  if (!c) throw HttpError.notFound('Campaign');
  return c;
}

export async function send(req: Req) {
  const id = Number(req.params.id);
  C.setPublicBase(baseOf(req));
  const c = await campaign(id);
  await hit(`campaign-send:${me().id}`, 30, 600);
  const r = await C.startCampaign(id, me().id);
  await Audit.log('sent', 'campaigns', String(id), `Started Campaign “${c.name}”: ${r.queued} Queued, ${r.skipped} Skipped`);
  // The first batch goes out straight away; the background job sends the rest at the campaign's rate.
  setImmediate(() => void C.processQueue(id).catch(() => undefined));
  return { ok: true, ...r };
}

export async function schedule(req: Req) {
  const id = Number(req.params.id);
  const c = await campaign(id);
  if (!['draft', 'scheduled'].includes(c.status)) throw HttpError.validation({ status: 'Only A Draft Or Scheduled Campaign Can Be Scheduled.' });
  const d = V.check(await req.json(), { scheduled_at: 'required|datetime', repeat_every: 'in:none,daily,weekly,monthly', repeat_until: 'date' });
  if (String(d.scheduled_at) <= C.nowIst()) throw HttpError.validation({ scheduled_at: 'Choose A Time In The Future.' });
  if (d.repeat_until && String(d.repeat_until) < String(d.scheduled_at).slice(0, 10)) throw HttpError.validation({ repeat_until: 'End The Repeat After The First Send.' });
  const ready = await C.channelReady(c.channel);
  if (ready) throw HttpError.validation({ channel: ready });
  await run(`UPDATE campaigns SET status = 'scheduled', scheduled_at = :at, repeat_every = :r, repeat_until = :u WHERE id = :id`, { id, at: d.scheduled_at, r: d.repeat_every ?? 'none', u: d.repeat_until ?? null });
  await Audit.log('scheduled', 'campaigns', String(id), `Scheduled Campaign “${c.name}” For ${d.scheduled_at}${d.repeat_every && d.repeat_every !== 'none' ? `, Repeating ${d.repeat_every}` : ''}`);
  return { ok: true };
}

export async function setState(req: Req) {
  const id = Number(req.params.id);
  const action = req.params.action;
  const c = await campaign(id);
  const moves: Record<string, [string[], string]> = { pause: [['sending'], 'paused'], resume: [['paused'], 'sending'], cancel: [['draft', 'scheduled', 'sending', 'paused'], 'cancelled'], unschedule: [['scheduled'], 'draft'] };
  const m = moves[action];
  if (!m) throw HttpError.notFound('Action');
  if (!m[0].includes(c.status)) throw HttpError.validation({ status: `A ${c.status.charAt(0).toUpperCase()}${c.status.slice(1)} Campaign Cannot Be ${action === 'unschedule' ? 'Unscheduled' : `${action.charAt(0).toUpperCase()}${action.slice(1)}d`}.` });
  if (action === 'resume') {
    const ready = await C.channelReady(c.channel);
    if (ready) throw HttpError.validation({ channel: ready });
  }
  await run(`UPDATE campaigns SET status = :s${action === 'cancel' ? ', completed_at = NOW()' : ''}${action === 'resume' ? ', notes = NULL' : ''}${action === 'unschedule' ? ', scheduled_at = NULL' : ''} WHERE id = :id`, { id, s: m[1] });
  if (action === 'cancel') await run(`UPDATE campaign_recipients SET status = 'skipped', error = 'Campaign Cancelled' WHERE campaign_id = :id AND status = 'queued'`, { id });
  if (action === 'resume') setImmediate(() => void C.processQueue(id).catch(() => undefined));
  await Audit.log(action, 'campaigns', String(id), `${action.charAt(0).toUpperCase()}${action.slice(1)} Campaign “${c.name}”`);
  return { ok: true };
}

/** Sends one test message from a template to an address you choose (nothing is recorded as a campaign send). */
export async function test(req: Req) {
  await hit(`campaign-test:${me().id}`, 20, 600);
  C.setPublicBase(baseOf(req));
  const d = V.check(await req.json(), { template_id: 'required|int', to: 'required|string:190', name: 'string:150' });
  const t = await C.loadTemplate(Number(d.template_id));
  const ready = await C.channelReady(t.channel);
  if (ready) throw HttpError.validation({ to: ready });
  const person: C.Person = { name: d.name || me().name, project: 'Sample Project', city: 'Hyderabad', stage: 'New', owner: me().name };
  if (t.channel === 'email') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.to)) throw HttpError.validation({ to: 'Enter An E-Mail Address.' });
    person.email = d.to;
  } else {
    const { normalizePhone } = await import('../core/phone.js');
    const p = normalizePhone(d.to);
    if (!p) throw HttpError.validation({ to: 'Enter A Mobile Number.' });
    person.phone = p;
  }
  try {
    const ref = await C.deliver(t, person, null);
    await Audit.log('test', 'campaigns', String(t.id), `Sent A Test ${C.CHANNEL_LABEL[t.channel]} From “${t.name}” To ${d.to}`);
    return { ok: true, ref };
  } catch (e) {
    throw new HttpError(422, (e as Error).message);
  }
}

export async function analytics(req: Req) {
  const days = Math.min(365, Math.max(1, Number(req.query('days', '30')) || 30));
  const to = C.nowIst();
  const from = new Date(Date.now() + 5.5 * 3600e3 - days * 86_400_000).toISOString().slice(0, 10) + ' 00:00:00';
  return { days, ...(await C.overview(from, to)) };
}

export async function processNow() {
  await hit(`campaign-process:${me().id}`, 30, 600);
  return C.tick();
}

// ------------------------------------------------------------------ public endpoints
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export async function trackOpen(req: Req) {
  const id = await C.verifySigned(String(req.params.token).replace(/\.gif$/, ''), 'o');
  if (id) await C.trackOpen(id).catch(() => undefined);
  req.res.writeHead(200, { 'content-type': 'image/gif', 'content-length': GIF.length, 'cache-control': 'no-store, private' });
  req.res.end(GIF);
  return HANDLED;
}

export async function trackClick(req: Req) {
  const url = req.query('u');
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{22})$/.exec(String(req.params.token));
  const ok = m && /^https?:\/\//i.test(url) && (await C.sign(m[1], 'c', url)) === m[2];
  if (!ok) throw new HttpError(404, 'Link Not Found.');
  await C.trackClick(Number(m![1])).catch(() => undefined);
  req.res.writeHead(302, { location: url, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  req.res.end();
  return HANDLED;
}

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
<body style="margin:0;background:#faf7f2;font-family:Inter,Segoe UI,Arial,sans-serif;color:#1f1a17"><main style="max-width:480px;margin:12vh auto;padding:0 16px">
<div style="background:#fff;border-radius:14px;border-top:4px solid #800000;padding:28px 24px"><h1 style="font-size:20px;margin:0 0 10px">${title}</h1>${body}</div></main></body></html>`;

/** Unsubscribe: GET shows a confirm button (mail scanners follow links), POST (or one-click List-Unsubscribe) opts out. */
export async function unsubscribe(req: Req) {
  const token = String(req.params.token);
  const id = await C.verifySigned(token, 'u');
  const r = id ? await one('SELECT email, phone, channel FROM campaign_recipients WHERE id = :id', { id }) : null;
  const send = (status: number, html: string) => {
    req.res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" });
    req.res.end(html);
    return HANDLED;
  };
  if (!r) return send(404, page('Link Not Valid', '<p>This unsubscribe link is not valid.</p>'));
  const who = r.email ?? r.phone;
  if (req.method === 'POST') {
    await hit(`unsub:${req.ip()}`, 30, 600);
    await C.optOut('email', String(r.email ?? ''), 'unsubscribe', 'Unsubscribe Link');
    return send(200, page('You’re Unsubscribed', `<p>${String(who).replace(/[<>&"]/g, '')} will no longer receive our e-mails.</p>`));
  }
  return send(200, page('Unsubscribe?', `<p>Stop e-mails to ${String(who).replace(/[<>&"]/g, '')}?</p><form method="post"><button style="background:#800000;color:#fff;border:0;border-radius:999px;padding:10px 18px;font-size:15px;cursor:pointer">Unsubscribe</button></form>`));
}

export async function msg91Hook(req: Req) {
  await hit(`hook:msg91:${req.ip()}`, 600, 60, 'Too many requests.');
  const m = await getIntegration('msg91');
  if (!m?.secrets.webhook_token || !safeEqual(String(req.params.token), m.secrets.webhook_token)) throw new HttpError(404, 'Endpoint Not Found.');
  if (req.method === 'GET') return { ok: true, message: 'Aarna CRM Is Ready For MSG91 Delivery Reports At This Address.' };
  let body: unknown;
  try {
    const raw = (await req.rawBody()).toString('utf8');
    body = raw.trim().startsWith('{') || raw.trim().startsWith('[') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (typeof (body as any)?.data === 'string') body = JSON.parse((body as any).data);
  } catch {
    throw new HttpError(400, 'Invalid Body.');
  }
  const n = await C.msg91Report(body);
  await run(`UPDATE integrations SET last_event_at = NOW() WHERE channel = 'msg91'`);
  return { ok: true, matched: n };
}

export async function blandHook(req: Req) {
  await hit(`hook:bland:${req.ip()}`, 600, 60, 'Too many requests.');
  const b = await getIntegration('bland');
  if (!b?.secrets.webhook_token || !safeEqual(String(req.params.token), b.secrets.webhook_token)) throw new HttpError(404, 'Endpoint Not Found.');
  let body: any;
  try {
    body = JSON.parse((await req.rawBody()).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
  const ok = await C.blandCallDone(body);
  await run(`UPDATE integrations SET last_event_at = NOW() WHERE channel = 'bland'`);
  return { ok: true, matched: ok };
}
