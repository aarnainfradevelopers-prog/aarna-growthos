import { getPool, value } from '../core/db.js';
import { CHANNEL_LABEL, GraphError, getIntegration, graph, markError, markEvent, markVerified, type Integration } from './integrations.js';
import { intake, type Enquiry, type IntakeResult } from './leadIntake.js';

/**
 * Facebook & Instagram Lead Ads and WhatsApp Business (Cloud API), all through one Meta app.
 *  - Lead Ads: Meta calls our webhook with a leadgen_id; we fetch the answers from the Graph API with the Page token.
 *    Instagram lead ads arrive the same way (platform "ig"). A scheduled pull of the Page's forms catches up on
 *    anything a webhook missed (server down, app not yet subscribed).
 *  - WhatsApp: incoming messages arrive by webhook; the sender's number and profile name become a lead.
 */
const LEAD_FIELDS = 'id,created_time,field_data,form_id,ad_id,ad_name,adset_name,campaign_name,platform,is_organic';
const LEAD_FIELDS_BASIC = 'id,created_time,field_data,form_id,ad_id,platform';

interface MetaLead { id: string; created_time?: string; field_data?: { name: string; values?: string[] }[]; form_id?: string; ad_name?: string; campaign_name?: string; platform?: string; is_organic?: boolean }

const FB_KEYS: Record<string, string> = {
  full_name: 'name', name: 'name', first_name: 'first', last_name: 'last', phone_number: 'phone', phone: 'phone', mobile_number: 'phone', whatsapp_number: 'phone',
  email: 'email', city: 'city', street_address: 'address', zip_code: 'zip', post_code: 'zip', state: 'state', job_title: 'job', company_name: 'company',
};

/** Turns Meta's field_data into an enquiry. Custom questions are kept as extra answers on the lead. */
export function leadToEnquiry(lead: MetaLead, formName?: string): Omit<Enquiry, 'channel' | 'via'> {
  const v: Record<string, string> = {};
  const extra: Record<string, string> = {};
  for (const f of lead.field_data ?? []) {
    const val = (f.values ?? []).join(', ').trim();
    if (!val) continue;
    const k = FB_KEYS[f.name.toLowerCase()];
    if (k) v[k] ??= val;
    else extra[f.name.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\?$/, '')] = val;
  }
  const projectQ = Object.entries(extra).find(([k]) => /project|property|location|interested/i.test(k));
  const budgetQ = Object.entries(extra).find(([k]) => /budget/i.test(k));
  return {
    externalId: lead.id, name: v.name ?? ([v.first, v.last].filter(Boolean).join(' ') || null), phone: v.phone ?? null, email: v.email ?? null, city: v.city ?? null,
    projectHint: projectQ?.[1] ?? null, detail: [formName && `Form: ${formName}`, lead.campaign_name && `Campaign: ${lead.campaign_name}`, lead.ad_name && `Ad: ${lead.ad_name}`, lead.is_organic && 'Organic'].filter(Boolean).join(' · ') || null,
    message: budgetQ ? `Budget: ${budgetQ[1]}` : null, extra, payload: lead,
  };
}

async function fetchLead(leadId: string, token: string): Promise<MetaLead> {
  try {
    return await graph<MetaLead>(leadId, token, { params: { fields: LEAD_FIELDS } });
  } catch (e) {
    // Older apps may not have access to ad/campaign names; fall back to the essentials.
    if (e instanceof GraphError && e.code === 100) return graph<MetaLead>(leadId, token, { params: { fields: LEAD_FIELDS_BASIC } });
    throw e;
  }
}

const formNames = new Map<string, string>();
async function formName(formId: string | undefined, token: string): Promise<string | undefined> {
  if (!formId) return undefined;
  if (!formNames.has(formId)) {
    const f = await graph<{ name?: string }>(formId, token, { params: { fields: 'name' } }).catch(() => ({ name: undefined }));
    if (f.name) formNames.set(formId, f.name);
  }
  return formNames.get(formId);
}

/** Which channel a lead belongs to: Instagram when Meta says so and Instagram is switched on; otherwise Facebook. */
function channelOf(lead: MetaLead, ig: Integration | null, fb: Integration | null): 'facebook' | 'instagram' | null {
  const wantIg = String(lead.platform ?? '').toLowerCase() === 'ig';
  if (wantIg && ig?.enabled) return 'instagram';
  if (wantIg && !ig?.enabled) return null;
  return fb?.enabled ? 'facebook' : null;
}

/** One leadgen change from the webhook. */
export async function handleLeadgen(change: { leadgen_id?: string | number; page_id?: string | number; form_id?: string | number }): Promise<IntakeResult | null> {
  const fb = await getIntegration('facebook');
  const ig = await getIntegration('instagram');
  const leadId = String(change.leadgen_id ?? '');
  if (!leadId) return null;
  if (!fb?.settings.page_id || String(change.page_id) !== String(fb.settings.page_id)) return null; // not our Page
  await markEvent('facebook');
  const token = fb.secrets.page_token;
  if (!token) {
    await markError('facebook', 'A Lead Arrived But No Page Access Token Is Saved.');
    return null;
  }
  const done = await value('SELECT 1 FROM lead_inbox WHERE channel IN (\'facebook\',\'instagram\') AND external_id = :x AND status <> \'failed\'', { x: leadId });
  if (done) return { status: 'skipped' };
  try {
    const lead = await fetchLead(leadId, token);
    const channel = channelOf(lead, ig, fb);
    if (!channel) return null; // Instagram lead while Instagram is switched off
    return await intake({ channel, via: 'webhook', ...leadToEnquiry(lead, await formName(lead.form_id, token)) });
  } catch (e) {
    await markError('facebook', `Could Not Read Lead ${leadId}: ${(e as Error).message}`);
    return intake({ channel: 'facebook', via: 'webhook', externalId: leadId, payload: { leadgen: change, error: (e as Error).message } }).catch(() => null);
  }
}

/**
 * Pulls leads created after the saved cursor (or the last `days` days) from every lead form of the Page.
 * Runs every 15 minutes in the background and from "Sync Now" in Integrations.
 */
export async function syncLeadForms(opts: { days?: number } = {}): Promise<{ checked: number; created: number; duplicates: number; failed: number; forms: number }> {
  const fb = await getIntegration('facebook');
  const ig = await getIntegration('instagram');
  const out = { checked: 0, created: 0, duplicates: 0, failed: 0, forms: 0 };
  if (!fb?.settings.page_id || !fb.secrets.page_token || (!fb.enabled && !ig?.enabled)) return out;
  const token = fb.secrets.page_token;
  const cursorMs = opts.days ? Date.now() - opts.days * 86400e3 : fb.row.sync_cursor ? new Date(String(fb.row.sync_cursor).replace(' ', 'T') + '+05:30').getTime() : Date.now() - 86400e3;
  const since = Math.floor(cursorMs / 1000) - 60;
  const started = Date.now();
  try {
    let next: string | undefined;
    const forms: { id: string; name?: string }[] = [];
    let page = 0;
    do {
      const r = await graph<{ data: { id: string; name?: string; status?: string }[]; paging?: { next?: string } }>(`${fb.settings.page_id}/leadgen_forms`, token, next ? { absoluteUrl: next } : { params: { fields: 'id,name,status', limit: '100' } });
      forms.push(...r.data);
      next = r.paging?.next;
    } while (next && ++page < 10);
    out.forms = forms.length;
    for (const f of forms) {
      if (f.name) formNames.set(f.id, f.name);
      let nextLeads: string | undefined;
      let pages = 0;
      do {
        const r = await graph<{ data: MetaLead[]; paging?: { next?: string } }>(`${f.id}/leads`, token, nextLeads ? { absoluteUrl: nextLeads } : {
          params: { fields: LEAD_FIELDS_BASIC, limit: '100', filtering: JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since }]) },
        });
        for (const lead of r.data) {
          out.checked++;
          const channel = channelOf(lead, ig, fb);
          if (!channel) continue;
          const res = await intake({ channel, via: 'pull', ...leadToEnquiry(lead, f.name) });
          if (res.status === 'created') out.created++;
          else if (res.status === 'duplicate') out.duplicates++;
          else if (res.status === 'failed') out.failed++;
        }
        nextLeads = r.paging?.next;
      } while (nextLeads && ++pages < 20);
    }
    const stamp = new Date(started + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
    await getPool().query('UPDATE integrations SET sync_cursor = $1, last_sync_at = ist_now() WHERE channel = \'facebook\'', [stamp]);
    if (out.forms || out.checked) await markVerified('facebook', String(fb.row.verified_detail ?? `Page ${fb.settings.page_id}`));
  } catch (e) {
    await markError('facebook', `Scheduled Sync Failed: ${(e as Error).message}`);
    throw e;
  }
  return out;
}

// ------------------------------------------------------------------ connection checks (real API calls)
export async function verifyChannel(channel: 'facebook' | 'instagram' | 'whatsapp'): Promise<string> {
  if (channel === 'whatsapp') {
    const wa = await getIntegration('whatsapp');
    if (!wa?.settings.phone_number_id || !wa.secrets.access_token) throw new Error('Enter The Phone Number ID And Access Token First.');
    try {
      const r = await graph<{ display_phone_number?: string; verified_name?: string; quality_rating?: string }>(String(wa.settings.phone_number_id), wa.secrets.access_token, { params: { fields: 'display_phone_number,verified_name,quality_rating' } });
      let detail = `${r.verified_name ?? 'WhatsApp Number'} · ${r.display_phone_number ?? wa.settings.phone_number_id}${r.quality_rating ? ` · Quality ${r.quality_rating}` : ''}`;
      if (wa.settings.waba_id) {
        const subs = await graph<{ data: unknown[] }>(`${wa.settings.waba_id}/subscribed_apps`, wa.secrets.access_token).catch(() => null);
        detail += subs ? (subs.data.length ? ' · Webhook Subscribed' : ' · Webhook Not Subscribed') : '';
      }
      await markVerified('whatsapp', detail);
      return detail;
    } catch (e) {
      await markError('whatsapp', (e as Error).message);
      throw e;
    }
  }
  const fb = await getIntegration('facebook');
  if (!fb?.settings.page_id || !fb.secrets.page_token) throw new Error('Enter The Facebook Page ID And Page Access Token First.');
  try {
    if (channel === 'instagram') {
      const r = await graph<{ instagram_business_account?: { id: string; username?: string } }>(String(fb.settings.page_id), fb.secrets.page_token, { params: { fields: 'instagram_business_account{id,username}' } });
      if (!r.instagram_business_account) throw new Error('No Instagram Professional Account Is Linked To This Facebook Page. Link It In Meta Business Suite › Settings › Instagram.');
      const detail = `@${r.instagram_business_account.username ?? r.instagram_business_account.id} (via the Facebook Page)`;
      await markVerified('instagram', detail);
      return detail;
    }
    const page = await graph<{ id: string; name?: string }>(String(fb.settings.page_id), fb.secrets.page_token, { params: { fields: 'id,name' } });
    const subs = await graph<{ data: { id?: string; name?: string; subscribed_fields?: string[] }[] }>(`${fb.settings.page_id}/subscribed_apps`, fb.secrets.page_token).catch(() => null);
    const meta = await getIntegration('meta');
    const ours = subs?.data.find((a) => !meta?.settings.app_id || String(a.id) === String(meta.settings.app_id));
    const leadgen = !!ours?.subscribed_fields?.includes('leadgen');
    const detail = `${page.name ?? 'Page'} (${page.id})${subs ? (leadgen ? ' · Leadgen Webhook Subscribed' : ' · Leadgen Webhook Not Subscribed') : ''}`;
    await markVerified('facebook', detail);
    return detail;
  } catch (e) {
    await markError(channel, (e as Error).message);
    throw e;
  }
}

/** Subscribes the Page (leadgen) or the WhatsApp Business Account (messages) to the Meta app. */
export async function subscribeChannel(channel: 'facebook' | 'whatsapp'): Promise<string> {
  if (channel === 'facebook') {
    const fb = await getIntegration('facebook');
    if (!fb?.settings.page_id || !fb.secrets.page_token) throw new Error('Enter The Facebook Page ID And Page Access Token First.');
    await graph(`${fb.settings.page_id}/subscribed_apps`, fb.secrets.page_token, { method: 'POST', params: { subscribed_fields: 'leadgen' } });
    return verifyChannel('facebook');
  }
  const wa = await getIntegration('whatsapp');
  if (!wa?.settings.waba_id || !wa.secrets.access_token) throw new Error('Enter The WhatsApp Business Account ID And Access Token First.');
  await graph(`${wa.settings.waba_id}/subscribed_apps`, wa.secrets.access_token, { method: 'POST' });
  return verifyChannel('whatsapp');
}

// ------------------------------------------------------------------ WhatsApp messages
interface WaValue {
  metadata?: { phone_number_id?: string; display_phone_number?: string };
  contacts?: { wa_id?: string; profile?: { name?: string } }[];
  messages?: { id?: string; from?: string; type?: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } }; referral?: { headline?: string; source_url?: string; body?: string }; image?: { caption?: string }; location?: { name?: string; address?: string } }[];
}

export async function handleWhatsApp(v: WaValue): Promise<IntakeResult[]> {
  const wa = await getIntegration('whatsapp');
  if (!wa?.enabled || !v.messages?.length) return [];
  if (wa.settings.phone_number_id && String(v.metadata?.phone_number_id) !== String(wa.settings.phone_number_id)) return [];
  await markEvent('whatsapp');
  const out: IntakeResult[] = [];
  for (const m of v.messages) {
    if (!m.from) continue;
    const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? null;
    const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.image?.caption
      ?? (m.location ? `Location: ${[m.location.name, m.location.address].filter(Boolean).join(', ')}` : m.type ? `[${m.type} message]` : null);
    out.push(await intake({
      channel: 'whatsapp', via: 'webhook', externalId: m.id ?? null, name, phone: `+${m.from}`, message: text,
      detail: m.referral ? `Click-To-WhatsApp Ad${m.referral.headline ? `: ${m.referral.headline}` : ''}` : null, payload: { message: m, contact: v.contacts?.find((c) => c.wa_id === m.from) ?? null },
    }));
  }
  return out;
}

/** Background pull of lead forms every 15 minutes (only one server instance runs it at a time). */
let timer: NodeJS.Timeout | null = null;
export function startBackgroundSync(log: (m: string) => void): void {
  if (timer || process.env.NODE_ENV === 'test' || process.env.INTEGRATIONS_BACKGROUND_SYNC === 'off') return;
  const tick = async () => {
    const client = await getPool().connect().catch(() => null);
    if (!client) return;
    try {
      const lock = await client.query('SELECT pg_try_advisory_lock(424242) AS ok');
      if (!lock.rows[0]?.ok) return;
      try {
        const due = await client.query("SELECT 1 FROM integrations WHERE channel = 'facebook' AND (last_sync_at IS NULL OR last_sync_at < ist_now() - INTERVAL '14 minutes')").catch(() => ({ rowCount: 0 }));
        if (due.rowCount) {
          const r = await syncLeadForms();
          if (r.created || r.duplicates || r.failed) log(`[aarna] ${CHANNEL_LABEL.facebook} sync: ${r.created} new, ${r.duplicates} repeat, ${r.failed} failed`);
        }
        // LinkedIn Lead Gen Forms have no webhook for most accounts: they are pulled on the same schedule.
        const { linkedInDue, syncLinkedIn } = await import('./adLeads.js');
        if (await linkedInDue().catch(() => false)) {
          const r = await syncLinkedIn().catch(() => null);
          if (r && (r.created || r.duplicates || r.failed)) log(`[aarna] ${CHANNEL_LABEL.linkedin} sync: ${r.created} new, ${r.duplicates} repeat, ${r.failed} failed`);
        }
      } finally {
        await client.query('SELECT pg_advisory_unlock(424242)');
      }
    } catch {
      /* recorded on the integration by syncLeadForms */
    } finally {
      client.release();
    }
  };
  timer = setInterval(() => void tick(), 15 * 60_000);
  timer.unref();
  setTimeout(() => void tick(), 60_000).unref();
}

