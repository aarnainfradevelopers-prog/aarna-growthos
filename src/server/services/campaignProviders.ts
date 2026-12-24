import { config } from '../core/config.js';
import { getIntegration } from './integrations.js';

/**
 * The four sending channels. Every provider call is a real API call; nothing is simulated.
 *   email     SMTP (the SMTP_* settings in .env) through nodemailer
 *   whatsapp  WhatsApp Cloud API template messages, with the WhatsApp Business number set up in Lead Integrations
 *   sms       MSG91 Flow API (DLT-approved templates), auth key saved in Campaign Setup
 *   voice     Bland AI outbound calls, API key saved in Campaign Setup; results arrive by webhook
 */

export type SendChannel = 'email' | 'whatsapp' | 'sms' | 'voice';
export class ProviderError extends Error {
  constructor(message: string, public permanent = false) {
    super(message);
  }
}

// ------------------------------------------------------------------ e-mail
export interface MailTransport { sendMail: (o: Record<string, unknown>) => Promise<{ messageId?: string } | unknown> }
let transport: MailTransport | null | undefined;
/** Lets the automated tests capture mail instead of using a real SMTP server. */
export function setMailTransport(t: MailTransport | null | undefined): void {
  transport = t;
}
export const emailReady = () => !!(transport || (config.mail.host && config.mail.from && (!config.mail.user || config.mail.password)));

async function mailer(): Promise<MailTransport> {
  if (transport) return transport;
  if (!config.mail.host || !config.mail.from || (config.mail.user && !config.mail.password)) throw new ProviderError('E-Mail Is Not Set Up: Add SMTP_HOST, SMTP_USER, SMTP_PASSWORD And MAIL_FROM To The Server Settings.');
  const mod: any = await import('nodemailer' as string).catch(() => null);
  if (!mod) throw new ProviderError('E-Mail Needs The nodemailer Package: Run npm install On The Server.');
  transport = (mod.default ?? mod).createTransport({ host: config.mail.host, port: config.mail.port, secure: config.mail.port === 465, ...(config.mail.user ? { auth: { user: config.mail.user, pass: config.mail.password } } : {}), pool: true, maxConnections: 3 });
  return transport!;
}

export async function sendEmail(o: { to: string; fromName: string; subject: string; html: string; text: string; unsubscribeUrl?: string | null }): Promise<string> {
  const t = await mailer();
  try {
    const r: any = await t.sendMail({
      from: `${o.fromName.replace(/[<>"]/g, '')} <${config.mail.from || 'no-reply@localhost'}>`,
      to: o.to, subject: o.subject, html: o.html, text: o.text,
      headers: o.unsubscribeUrl ? { 'List-Unsubscribe': `<${o.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {},
    });
    return String(r?.messageId ?? '');
  } catch (e) {
    const m = (e as Error).message;
    throw new ProviderError(`E-Mail Not Sent: ${m}`, /recipient|mailbox|address|550|553/i.test(m));
  }
}

// ------------------------------------------------------------------ WhatsApp Cloud API
async function whatsappCreds() {
  const wa = await getIntegration('whatsapp');
  if (!wa?.settings.phone_number_id || !wa.secrets.access_token) throw new ProviderError('WhatsApp Is Not Set Up: Connect WhatsApp Business In Lead Integrations First.');
  const meta = await getIntegration('meta');
  return { phoneId: String(wa.settings.phone_number_id), token: wa.secrets.access_token, wabaId: String(wa.settings.waba_id ?? ''), version: String(meta?.settings.graph_version || 'v21.0') };
}
export const whatsappReady = async () => !!(await getIntegration('whatsapp'))?.row.verified_at;

export async function sendWhatsAppTemplate(o: { phone: string; template: string; language: string; params: string[] }): Promise<string> {
  const c = await whatsappCreds();
  const body = {
    messaging_product: 'whatsapp', to: o.phone, type: 'template',
    template: { name: o.template, language: { code: o.language || 'en' }, ...(o.params.length ? { components: [{ type: 'body', parameters: o.params.map((t) => ({ type: 'text', text: t || '-' })) }] } : {}) },
  };
  let res: Response;
  try {
    res = await fetch(`https://graph.facebook.com/${c.version}/${c.phoneId}/messages`, { method: 'POST', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (e) {
    throw new ProviderError(`Could Not Reach WhatsApp (${(e as Error).message}).`);
  }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || j.error) {
    const err = j.error ?? {};
    // 131026 undeliverable, 131047/131051 not a WhatsApp user etc. are about the recipient, not the campaign.
    throw new ProviderError(`WhatsApp: ${err.error_data?.details ?? err.message ?? `HTTP ${res.status}`}${err.code ? ` (code ${err.code})` : ''}`, [131026, 131047, 131051, 131021, 100].includes(Number(err.code)) || res.status === 400);
  }
  return String(j.messages?.[0]?.id ?? '');
}

/** Approved message templates of the WhatsApp Business Account (for the template picker). */
export async function whatsappTemplates(): Promise<{ name: string; language: string; category: string; body: string; params: number }[]> {
  const c = await whatsappCreds();
  if (!c.wabaId) throw new ProviderError('Add The WhatsApp Business Account ID In Lead Integrations › WhatsApp First.');
  const res = await fetch(`https://graph.facebook.com/${c.version}/${c.wabaId}/message_templates?status=APPROVED&limit=200&fields=name,language,category,components`, { signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${c.token}` } });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new ProviderError(`WhatsApp: ${j.error?.message ?? `HTTP ${res.status}`}`);
  return (j.data ?? []).map((t: any) => {
    const body = String((t.components ?? []).find((x: any) => x.type === 'BODY')?.text ?? '');
    return { name: t.name, language: t.language, category: t.category, body, params: new Set(body.match(/\{\{\d+\}\}/g) ?? []).size };
  });
}

// ------------------------------------------------------------------ MSG91 (SMS)
export async function sendSms(o: { phone: string; flowId: string; vars: Record<string, string> }): Promise<string> {
  const m = await getIntegration('msg91');
  if (!m?.secrets.authkey) throw new ProviderError('SMS Is Not Set Up: Save Your MSG91 Auth Key In Campaign Setup.');
  let res: Response;
  try {
    res = await fetch('https://control.msg91.com/api/v5/flow', {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { authkey: m.secrets.authkey, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ template_id: o.flowId, short_url: '0', recipients: [{ mobiles: o.phone, ...o.vars }] }),
    });
  } catch (e) {
    throw new ProviderError(`Could Not Reach MSG91 (${(e as Error).message}).`);
  }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || j.type === 'error') throw new ProviderError(`MSG91: ${j.message ?? `HTTP ${res.status}`}`, false);
  return String(j.message ?? j.request_id ?? '');
}

// ------------------------------------------------------------------ Bland AI (voice)
export async function startCall(o: { phone: string; task: string | null; pathwayId: string | null; firstSentence?: string | null; voice?: string | null; maxMinutes?: number | null; language?: string | null; webhook: string; metadata: Record<string, unknown>; requestData: Record<string, unknown> }): Promise<string> {
  const b = await getIntegration('bland');
  if (!b?.secrets.api_key) throw new ProviderError('AI Voice Calls Are Not Set Up: Save Your Bland AI API Key In Campaign Setup.');
  const body: Record<string, unknown> = {
    phone_number: `+${o.phone}`, record: true, webhook: o.webhook, metadata: o.metadata, request_data: o.requestData,
    ...(o.pathwayId ? { pathway_id: o.pathwayId } : { task: o.task }),
    ...(o.firstSentence ? { first_sentence: o.firstSentence } : {}),
    ...(o.voice || b.settings.voice ? { voice: o.voice || b.settings.voice } : {}),
    ...(b.settings.from_number ? { from: b.settings.from_number } : {}),
    ...(o.language ? { language: o.language } : {}),
    max_duration: Math.min(30, Math.max(1, Number(o.maxMinutes) || 5)),
  };
  let res: Response;
  try {
    res = await fetch('https://api.bland.ai/v1/calls', { method: 'POST', signal: AbortSignal.timeout(20_000), headers: { authorization: b.secrets.api_key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (e) {
    throw new ProviderError(`Could Not Reach Bland AI (${(e as Error).message}).`);
  }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || j.status === 'error' || !j.call_id) throw new ProviderError(`Bland AI: ${j.message ?? j.errors?.[0]?.message ?? `HTTP ${res.status}`}`, res.status === 400);
  return String(j.call_id);
}

/** Checks the Bland AI key (account details). */
export async function checkBland(): Promise<string> {
  const b = await getIntegration('bland');
  if (!b?.secrets.api_key) throw new ProviderError('Save The API Key First.');
  const res = await fetch('https://api.bland.ai/v1/me', { signal: AbortSignal.timeout(15_000), headers: { authorization: b.secrets.api_key } });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ProviderError(`Bland AI: ${j.message ?? j.errors?.[0]?.message ?? `HTTP ${res.status}`} — Check The API Key.`);
  const bal = j.billing?.current_balance ?? j.current_balance;
  return `Bland AI Account Connected${bal !== undefined ? ` · Balance $${Number(bal).toFixed(2)}` : ''}`;
}
