import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../core/config.js';
import { all, one, run, value, type Row } from '../core/db.js';
import { notify, usersWith } from '../core/notifier.js';

/**
 * Lead integrations: one row per channel in `integrations`.
 *  - meta        the Meta (Facebook) app shared by Facebook, Instagram and WhatsApp: app secret (webhook signatures),
 *                webhook verify token and Graph API version.
 *  - facebook    Facebook Lead Ads of one Page (Page id + Page access token).
 *  - instagram   Instagram Lead Ads, delivered by Meta through the same Page (the Instagram account linked to it).
 *  - whatsapp    WhatsApp Business Platform (Cloud API): phone number id, WhatsApp Business Account id, access token.
 *  - portals     99acres, MagicBricks, Housing.com, NoBroker, Square Yards and Justdial push enquiries to a private URL with a secret token.
 *  - websites    opv (openplotsandvillas.com), opvairealtytech (opvairealtytech.com) and aarnainfra (aarnainfradevelopers.in):
 *                each website's server pushes form enquiries to its own private URL and can read a private listings feed.
 *  - google_ads  Google Ads lead forms (Search, YouTube, Discovery / Demand Gen): Google posts each lead to a private
 *                webhook URL with the key configured on the form.
 *  - linkedin    LinkedIn Lead Gen Forms, pulled from the Lead Sync API every 15 minutes for one ad account.
 * Status shown in the CRM is always evidence-based: "Connected" only after the provider's own API answered with the
 * configured credentials, "Receiving" only after a real enquiry was processed. Nothing is ever assumed.
 */
export const META_CHANNELS = ['facebook', 'instagram', 'whatsapp'] as const;
export const PORTALS = ['99acres', 'magicbricks', 'housing', 'nobroker', 'squareyards', 'justdial'] as const;
export const WEB_CHANNELS = ['opv', 'opvairealtytech', 'aarnainfra'] as const;
/** Channels that push enquiries to a private URL (portals and the company websites). */
export const PUSH_CHANNELS = [...PORTALS, ...WEB_CHANNELS] as const;
export const AD_CHANNELS = ['google_ads', 'linkedin'] as const;
export const CHANNELS = ['meta', ...META_CHANNELS, ...AD_CHANNELS, ...WEB_CHANNELS, ...PORTALS] as const;
export type Channel = (typeof CHANNELS)[number];
/** Sending providers used by Campaigns (stored like integrations, never listed on the Lead Integrations screen). */
export type SenderChannel = 'msg91' | 'bland';
export const isChannel = (c: string): c is Channel => (CHANNELS as readonly string[]).includes(c);
export const isWeb = (c: string): c is (typeof WEB_CHANNELS)[number] => (WEB_CHANNELS as readonly string[]).includes(c);
/** Channels that push enquiries to a private URL: the property portals and the company websites. */
export const isPush = (c: string): c is (typeof PUSH_CHANNELS)[number] => (PUSH_CHANNELS as readonly string[]).includes(c);

export const CHANNEL_LABEL: Record<Channel, string> = {
  meta: 'Meta App', facebook: 'Facebook Lead Ads', instagram: 'Instagram Lead Ads', whatsapp: 'WhatsApp Business',
  '99acres': '99acres', magicbricks: 'MagicBricks', housing: 'Housing.com', nobroker: 'NoBroker', squareyards: 'Square Yards', justdial: 'Justdial',
  opv: 'OPV Website', opvairealtytech: 'OPV AI Realty Tech', aarnainfra: 'Aarna Infra Website',
  google_ads: 'Google Ads Lead Forms', linkedin: 'LinkedIn Lead Gen Forms',
};
/** Lead source each channel files its leads under. */
export const SOURCE_NAME: Record<Exclude<Channel, 'meta'>, string> = {
  facebook: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', '99acres': '99acres', magicbricks: 'MagicBricks', housing: 'Housing.com', nobroker: 'NoBroker',
  squareyards: 'Square Yards', justdial: 'Justdial', opv: 'OPV Website', opvairealtytech: 'OPV AI Realty Tech', aarnainfra: 'Aarna Infra Website',
  google_ads: 'Google Ads', linkedin: 'LinkedIn',
};
export const DEFAULT_GRAPH_VERSION = 'v25.0';

// ------------------------------------------------------------------ secrets at rest
// Tokens are stored in the database and never returned to the browser. With INTEGRATIONS_KEY set (any long random
// string) they are also encrypted with AES-256-GCM; values saved before the key was set still read correctly.
const key = () => (process.env.INTEGRATIONS_KEY ? createHash('sha256').update(process.env.INTEGRATIONS_KEY).digest() : null);

export function sealSecret(plain: string): string {
  const k = key();
  if (!k) return plain;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `enc:v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}

export function openSecret(stored: unknown): string {
  const s = typeof stored === 'string' ? stored : '';
  if (!s.startsWith('enc:v1:')) return s;
  const k = key();
  if (!k) throw new Error('This Token Was Saved Encrypted; Set The Same INTEGRATIONS_KEY On The Server To Use It.');
  const raw = Buffer.from(s.slice(7), 'base64');
  const d = createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

export const newToken = () => randomBytes(24).toString('hex');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

// ------------------------------------------------------------------ rows
export interface Integration {
  channel: Channel;
  enabled: boolean;
  settings: Record<string, any>;
  secrets: Record<string, string>;
  row: Row;
}

const asObj = (v: unknown): Record<string, any> => {
  if (!v) return {};
  if (typeof v === 'string') {
    try {
      return JSON.parse(v);
    } catch {
      return {};
    }
  }
  return v as Record<string, any>;
};

export async function getIntegration(channel: Channel | SenderChannel): Promise<Integration | null> {
  const row = await one('SELECT * FROM integrations WHERE channel = :c', { c: channel });
  if (!row) return null;
  const sealed = asObj(row.secrets);
  const secrets: Record<string, string> = {};
  for (const [k, v] of Object.entries(sealed)) {
    try {
      secrets[k] = openSecret(v);
    } catch {
      secrets[k] = '';
    }
  }
  return { channel: channel as Channel, enabled: Number(row.enabled) === 1, settings: asObj(row.settings), secrets, row };
}

export async function allIntegrations(): Promise<Integration[]> {
  const rows = await all('SELECT channel FROM integrations');
  const out: Integration[] = [];
  for (const r of rows) if (isChannel(r.channel)) out.push((await getIntegration(r.channel))!);
  return out;
}

export async function saveIntegration(channel: Channel | SenderChannel, patch: { enabled?: boolean; settings?: Record<string, unknown>; secrets?: Record<string, string | null>; userId?: number | null; resetVerification?: boolean }): Promise<void> {
  const cur = await getIntegration(channel);
  if (!cur) throw new Error(`Unknown Channel ${channel}`);
  const settings = { ...cur.settings, ...(patch.settings ?? {}) };
  const sealed = asObj(cur.row.secrets);
  for (const [k, v] of Object.entries(patch.secrets ?? {})) {
    if (v === null || v === '') delete sealed[k];
    else sealed[k] = sealSecret(v);
  }
  await run(
    `UPDATE integrations SET enabled = :e, settings = CAST(:s AS jsonb), secrets = CAST(:x AS jsonb), updated_by = :u, updated_at = NOW()
       ${patch.resetVerification ? ', verified_at = NULL, verified_detail = NULL' : ''} WHERE channel = :c`,
    { e: patch.enabled === undefined ? (cur.enabled ? 1 : 0) : patch.enabled ? 1 : 0, s: JSON.stringify(settings), x: JSON.stringify(sealed), u: patch.userId ?? null, c: channel },
  );
}

export async function markEvent(channel: Channel): Promise<void> {
  await run('UPDATE integrations SET last_event_at = NOW() WHERE channel = :c', { c: channel });
}
export async function markSuccess(channel: Channel): Promise<void> {
  await run('UPDATE integrations SET last_event_at = NOW(), last_success_at = NOW() WHERE channel = :c', { c: channel });
}
export async function markVerified(channel: Channel, detail: string): Promise<void> {
  await run('UPDATE integrations SET verified_at = NOW(), verified_detail = :d, last_error = NULL, last_error_at = NULL WHERE channel = :c', { c: channel, d: detail.slice(0, 255) });
}

/** Records a failure and tells the integration managers — at most once every 6 hours per channel. */
export async function markError(channel: Channel, message: string): Promise<void> {
  const msg = message.slice(0, 500);
  await run('UPDATE integrations SET last_error = :m, last_error_at = NOW() WHERE channel = :c', { c: channel, m: msg });
  const recent = await value(`SELECT 1 FROM notifications WHERE type = 'integration_error' AND link = :l AND created_at > NOW() - INTERVAL '6 hours' LIMIT 1`, { l: `/admin/integrations?channel=${channel}` });
  if (!recent) await notify(await usersWith('integrations.manage'), 'integration_error', `${CHANNEL_LABEL[channel]} Needs Attention`, msg, `/admin/integrations?channel=${channel}`);
}

/** Where providers send their requests. SITE_URL wins; otherwise the address the admin is using right now. */
export function publicBase(hostHeader?: string, proto?: string): string {
  if (config.siteUrl) return config.siteUrl;
  const host = (hostHeader ?? 'localhost').split(',')[0].trim();
  const local = /^(localhost|127\.|\[::1\])/.test(host);
  return `${proto?.split(',')[0].trim() || (local ? 'http' : 'https')}://${host}`;
}

// ------------------------------------------------------------------ Meta Graph API
export class GraphError extends Error {
  constructor(message: string, public code?: number, public subcode?: number) {
    super(message);
  }
}

/** Calls graph.facebook.com with the configured version, an appsecret_proof when the app secret is known, and a timeout. */
export async function graph<T = any>(path: string, token: string, opts: { method?: 'GET' | 'POST'; params?: Record<string, string>; absoluteUrl?: string } = {}): Promise<T> {
  const meta = await getIntegration('meta');
  const version = String(meta?.settings.graph_version || DEFAULT_GRAPH_VERSION);
  const url = new URL(opts.absoluteUrl ?? `https://graph.facebook.com/${version}/${path.replace(/^\//, '')}`);
  for (const [k, v] of Object.entries(opts.params ?? {})) url.searchParams.set(k, v);
  if (!opts.absoluteUrl || !url.searchParams.has('access_token')) url.searchParams.set('access_token', token);
  const secret = meta?.secrets.app_secret;
  if (secret) url.searchParams.set('appsecret_proof', createHmac('sha256', secret).update(token).digest('hex'));
  let res: Response;
  try {
    res = await fetch(url, { method: opts.method ?? 'GET', signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } });
  } catch (e) {
    throw new GraphError(`Could Not Reach Meta (${(e as Error).name === 'TimeoutError' ? 'timed out' : (e as Error).message}).`);
  }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || body?.error) {
    const err = body?.error ?? {};
    throw new GraphError(`Meta: ${err.message ?? `HTTP ${res.status}`}${err.code ? ` (code ${err.code}${err.error_subcode ? `/${err.error_subcode}` : ''})` : ''}`, err.code, err.error_subcode);
  }
  return body as T;
}

/** Verifies X-Hub-Signature-256 (HMAC-SHA256 of the exact body with the app secret). */
export function validMetaSignature(raw: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith('sha256=') || !appSecret) return false;
  const expected = 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex');
  return safeEqual(header, expected);
}

// ------------------------------------------------------------------ status (evidence only)
export type Status = 'not_configured' | 'disabled' | 'not_verified' | 'connected' | 'waiting' | 'receiving' | 'error';

const ms = (v: unknown) => (v ? new Date(String(v).replace(' ', 'T')).getTime() : 0);

export function requiredMissing(i: Integration, meta: Integration | null, fb: Integration | null): string[] {
  const miss: string[] = [];
  const need = (ok: unknown, what: string) => !ok && miss.push(what);
  if (i.channel === 'meta') {
    need(i.secrets.app_secret, 'App Secret');
    need(i.secrets.verify_token, 'Verify Token');
  } else if (i.channel === 'facebook') {
    need(meta?.secrets.app_secret, 'Meta App Secret');
    need(i.settings.page_id, 'Page ID');
    need(i.secrets.page_token, 'Page Access Token');
  } else if (i.channel === 'instagram') {
    need(meta?.secrets.app_secret, 'Meta App Secret');
    need(fb?.settings.page_id && fb?.secrets.page_token, 'Facebook Page (set up Facebook Lead Ads first)');
  } else if (i.channel === 'whatsapp') {
    need(meta?.secrets.app_secret, 'Meta App Secret');
    need(i.settings.phone_number_id, 'Phone Number ID');
    need(i.secrets.access_token, 'Access Token');
  } else if (i.channel === 'google_ads') {
    need(i.secrets.push_token && i.secrets.google_key, 'Webhook URL And Key (Save Once To Create Them)');
  } else if (i.channel === 'linkedin') {
    need(i.settings.ad_account_id, 'Ad Account ID');
    need(i.secrets.access_token || (i.secrets.refresh_token && i.secrets.client_secret && i.settings.client_id), 'Access Token');
  } else {
    need(i.secrets.push_token, 'Push URL');
  }
  return miss;
}

export function statusOf(i: Integration, meta: Integration | null, fb: Integration | null): Status {
  const r = i.row;
  if (requiredMissing(i, meta, fb).length) return 'not_configured';
  if (i.channel !== 'meta' && !i.enabled) return 'disabled';
  const errAt = ms(r.last_error_at);
  if (errAt && errAt >= Math.max(ms(r.verified_at), ms(r.last_success_at))) return 'error';
  if (isPush(i.channel)) return r.last_success_at ? 'receiving' : 'waiting';
  // Google Ads: "Connected" once Google's own "Send Test Data" reached the CRM with the right key; "Receiving" after a real lead.
  if (i.channel === 'google_ads') return r.last_success_at ? 'receiving' : r.verified_at ? 'connected' : 'waiting';
  if (i.channel === 'meta') return i.settings.webhook_verified_at ? 'connected' : 'not_verified';
  return r.verified_at ? 'connected' : 'not_verified';
}

