import { all, insert, run } from '../core/db.js';
import { CHANNEL_LABEL, getIntegration, markError, markEvent, markVerified, saveIntegration, type Integration } from './integrations.js';
import { intake, type Enquiry, type IntakeResult } from './leadIntake.js';

/**
 * Ad platforms with lead forms:
 *   Google Ads  — Google posts each lead-form submission (Search, YouTube, Demand Gen) to a webhook URL together with
 *                 the "key" set on the form. Docs: developers.google.com/google-ads/webhook/docs/implementation
 *   LinkedIn    — Lead Gen Form responses are pulled from the Lead Sync API (r_marketing_leadgen_automation)
 *                 for one ad account. Docs: learn.microsoft.com/linkedin/marketing/lead-sync/leadsync
 * Both record the campaign on the lead (utm_source / utm_medium / utm_campaign and the click id) for attribution.
 */

const nowIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
const title = (s: string) => s.replace(/[_?]+/g, ' ').trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** Admin-maintained names for campaign ids (the webhook / API only sends the id). */
export function campaignName(i: Integration | null, id: string | null | undefined, fallback: string): string | null {
  if (!id) return null;
  const names = (i?.settings.campaign_names ?? {}) as Record<string, string>;
  return names[id] || `${fallback} ${id}`;
}

// ------------------------------------------------------------------ Google Ads lead forms
interface GoogleColumn { column_id?: string; column_name?: string; string_value?: string }
export interface GoogleLead {
  lead_id?: string; user_column_data?: GoogleColumn[]; api_version?: string; form_id?: number | string; campaign_id?: number | string; adgroup_id?: number | string;
  creative_id?: number | string; google_key?: string; is_test?: boolean; gcl_id?: string; lead_submit_time?: string; asset_id?: number | string;
}

/** Turns Google's user_column_data into an enquiry. Unknown questions are kept as extra answers. */
export function readGoogleLead(body: GoogleLead, integ: Integration | null): Omit<Enquiry, 'channel' | 'via'> {
  const cols = Array.isArray(body.user_column_data) ? body.user_column_data : [];
  const get = (...ids: string[]) => cols.find((c) => c.column_id && ids.includes(c.column_id.toUpperCase()) && c.string_value)?.string_value ?? null;
  const known = new Set(['FULL_NAME', 'FIRST_NAME', 'LAST_NAME', 'EMAIL', 'WORK_EMAIL', 'PHONE_NUMBER', 'WORK_PHONE', 'CITY']);
  const extra: Record<string, string> = {};
  let budget: string | null = null;
  let project: string | null = null;
  let propertyType: string | null = null;
  for (const c of cols) {
    if (!c.string_value || (c.column_id && known.has(c.column_id.toUpperCase()))) continue;
    const label = title(c.column_name || c.column_id || 'Answer');
    const low = label.toLowerCase();
    if (!budget && /budget|price/.test(low)) budget = c.string_value;
    else if (!project && /project|property name|location|locality/.test(low)) project = c.string_value;
    else if (!propertyType && /property type|type of property|looking for|configuration|bhk/.test(low)) propertyType = c.string_value;
    if (Object.keys(extra).length < 12) extra[label.slice(0, 60)] = c.string_value.slice(0, 300);
  }
  const first = get('FIRST_NAME');
  const last = get('LAST_NAME');
  const campaign = campaignName(integ, body.campaign_id ? String(body.campaign_id) : null, 'Google Ads Campaign');
  if (body.adgroup_id) extra['Ad Group'] = String(body.adgroup_id);
  if (body.form_id) extra['Lead Form'] = String(body.form_id);
  return {
    externalId: body.lead_id ? String(body.lead_id) : null,
    name: get('FULL_NAME') ?? ([first, last].filter(Boolean).join(' ') || null),
    phone: get('PHONE_NUMBER', 'WORK_PHONE'),
    email: get('EMAIL', 'WORK_EMAIL'),
    city: get('CITY'),
    projectHint: project,
    propertyType: propertyType && /plot|land/i.test(propertyType) ? 'plot' : propertyType && /villa/i.test(propertyType) ? 'villa' : propertyType && /flat|apartment|bhk/i.test(propertyType) ? 'apartment' : null,
    budgetMax: budget ? Number(String(budget).replace(/[^\d.]/g, '')) * (/cr/i.test(budget) ? 1e7 : /l|lac|lakh/i.test(budget) ? 1e5 : 1) || null : null,
    detail: campaign ? `Google Ads · ${campaign}` : 'Google Ads Lead Form',
    extra,
    utmSource: 'google',
    utmMedium: 'cpc',
    utmCampaign: campaign,
    clickId: body.gcl_id ?? null,
    payload: { ...body, google_key: undefined },
  };
}

/**
 * One webhook call. A lead marked is_test (Google Ads › Lead form › "Send test data") proves the URL and key work: it
 * is logged in the Lead Inbox as a test and marks the integration Connected, but never creates a lead.
 */
export async function receiveGoogleLead(body: GoogleLead): Promise<IntakeResult & { test?: boolean }> {
  const integ = await getIntegration('google_ads');
  await markEvent('google_ads');
  const e = readGoogleLead(body, integ);
  if (body.is_test) {
    await insert('lead_inbox', {
      channel: 'google_ads', via: 'test', external_id: e.externalId ? `test:${e.externalId}:${Date.now()}` : null, status: 'ignored', name: e.name ?? null, phone: e.phone ?? null,
      email: e.email ?? null, detail: 'Test Data From Google Ads', payload: e.payload ?? null,
    });
    await markVerified('google_ads', `Google Ads Test Data Received ${nowIst().slice(0, 16)}${e.utmCampaign ? ` · ${e.utmCampaign}` : ''}`);
    return { status: 'skipped', test: true };
  }
  return intake({ channel: 'google_ads', via: 'webhook', ...e });
}

// ------------------------------------------------------------------ LinkedIn Lead Sync API
export const DEFAULT_LINKEDIN_VERSION = '202610';
const LI_API = 'https://api.linkedin.com/rest';

export class LinkedInError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

/** Exchanges the refresh token for a new access token (LinkedIn programmatic refresh tokens last a year). */
async function refreshToken(i: Integration): Promise<string> {
  const { refresh_token, client_secret } = i.secrets;
  const client_id = String(i.settings.client_id ?? '');
  if (!refresh_token || !client_secret || !client_id) throw new LinkedInError('LinkedIn: The Access Token Expired And No Refresh Token Is Saved. Paste A New Access Token.', 401);
  let res: Response;
  try {
    res = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST', signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token, client_id, client_secret }),
    });
  } catch (e) {
    throw new LinkedInError(`Could Not Reach LinkedIn (${(e as Error).message}).`);
  }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new LinkedInError(`LinkedIn Refused The Refresh Token: ${body.error_description ?? body.error ?? `HTTP ${res.status}`}. Create A New Token In The LinkedIn Developer Portal.`, res.status);
  const expires = body.expires_in ? new Date(Date.now() + 5.5 * 3600e3 + Number(body.expires_in) * 1000).toISOString().slice(0, 19).replace('T', ' ') : null;
  await saveIntegration('linkedin', { secrets: { access_token: body.access_token, ...(body.refresh_token ? { refresh_token: body.refresh_token } : {}) }, settings: { token_expires_at: expires } });
  i.secrets.access_token = body.access_token;
  return body.access_token;
}

/** GET on the versioned REST API. `query` is appended as-is (Rest.li 2.0 values are pre-encoded by the caller). */
export async function linkedin<T = any>(i: Integration, path: string, query = '', retried = false): Promise<T> {
  let token = i.secrets.access_token;
  if (!token) token = await refreshToken(i);
  const version = String(i.settings.api_version || DEFAULT_LINKEDIN_VERSION);
  let res: Response;
  try {
    res = await fetch(`${LI_API}${path}${query ? `?${query}` : ''}`, {
      signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${token}`, 'LinkedIn-Version': version, 'X-Restli-Protocol-Version': '2.0.0', accept: 'application/json' },
    });
  } catch (e) {
    throw new LinkedInError(`Could Not Reach LinkedIn (${(e as Error).name === 'TimeoutError' ? 'timed out' : (e as Error).message}).`);
  }
  if (res.status === 401 && !retried && i.secrets.refresh_token) {
    await refreshToken(i);
    return linkedin<T>(i, path, query, true);
  }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.message ?? `HTTP ${res.status}`;
    const hint = res.status === 401 ? ' The Access Token Is Invalid Or Expired.' : res.status === 403 ? ' The Token Needs The r_marketing_leadgen_automation Permission And A Role On The Ad Account And Company Page.' : res.status === 426 || /version/i.test(msg) ? ` LinkedIn-Version ${version} May Be Retired — Use A Newer One (YYYYMM).` : '';
    throw new LinkedInError(`LinkedIn: ${msg}.${hint}`, res.status);
  }
  return body as T;
}

const enc = encodeURIComponent;
const accountUrn = (id: string) => `urn:li:sponsoredAccount:${id}`;

/** Checks the token against the ad account and records its name. */
export async function verifyLinkedIn(): Promise<string> {
  const i = await getIntegration('linkedin');
  if (!i?.settings.ad_account_id) throw new LinkedInError('Enter The Ad Account ID First.');
  try {
    const acct = await linkedin(i, `/adAccounts/${i.settings.ad_account_id}`);
    // Reading lead responses needs a separate permission: ask for one (it may be empty) so a missing scope shows now.
    await linkedin(i, '/leadFormResponses', `q=owner&owner=(sponsoredAccount:${enc(accountUrn(i.settings.ad_account_id))})&leadType=(leadType:SPONSORED)&count=1`);
    const detail = `Ad Account: ${acct?.name ?? i.settings.ad_account_id}${acct?.status ? ` (${String(acct.status).toLowerCase()})` : ''}`;
    await markVerified('linkedin', detail);
    return detail;
  } catch (e) {
    await markError('linkedin', (e as Error).message);
    throw e;
  }
}

interface LiQuestion { questionId: number; name?: string; predefinedField?: string; question?: { localized?: Record<string, string> }; questionDetails?: { multipleChoiceQuestionDetails?: { options?: { id: number; text?: { localized?: Record<string, string> } }[] } } }
interface LiResponse {
  id: string; submittedAt: number; testLead?: boolean; versionedLeadGenFormUrn?: string;
  leadMetadata?: { sponsoredLeadMetadata?: { campaign?: string } };
  formResponse?: { answers?: { questionId: number; answerDetails?: { textQuestionAnswer?: { answer?: string }; multipleChoiceAnswer?: { options?: number[] } } }[] };
}

const first = (m?: Record<string, string>) => (m ? Object.values(m)[0] : undefined);

/** Reads one response with its form's questions. Exported for tests. */
export function readLinkedInLead(r: LiResponse, questions: LiQuestion[], formName: string | null, campaign: string | null): Omit<Enquiry, 'channel' | 'via'> {
  const byId = new Map(questions.map((q) => [Number(q.questionId), q]));
  const fields: Record<string, string> = {};
  const extra: Record<string, string> = {};
  for (const a of r.formResponse?.answers ?? []) {
    const q = byId.get(Number(a.questionId));
    let value = a.answerDetails?.textQuestionAnswer?.answer ?? '';
    if (!value && a.answerDetails?.multipleChoiceAnswer?.options?.length) {
      const opts = q?.questionDetails?.multipleChoiceQuestionDetails?.options ?? [];
      value = a.answerDetails.multipleChoiceAnswer.options.map((id) => first(opts.find((o) => o.id === id)?.text?.localized) ?? String(id)).join(', ');
    }
    if (!value) continue;
    if (q?.predefinedField) fields[q.predefinedField] = value;
    else if (Object.keys(extra).length < 12) extra[(first(q?.question?.localized) ?? q?.name ?? `Question ${a.questionId}`).slice(0, 60)] = value.slice(0, 300);
  }
  for (const k of ['COMPANY_NAME', 'JOB_TITLE', 'SENIORITY', 'INDUSTRY', 'COUNTRY', 'STATE', 'ZIP_CODE']) if (fields[k]) extra[title(k)] = fields[k];
  const budgetKey = Object.keys(extra).find((k) => /budget|price/i.test(k));
  const projectKey = Object.keys(extra).find((k) => /project|location|locality/i.test(k));
  return {
    externalId: r.id,
    name: [fields.FIRST_NAME, fields.LAST_NAME].filter(Boolean).join(' ') || null,
    phone: fields.PHONE_NUMBER ?? fields.WORK_PHONE_NUMBER ?? null,
    email: fields.EMAIL ?? fields.WORK_EMAIL ?? null,
    city: fields.CITY ?? null,
    projectHint: projectKey ? extra[projectKey] : null,
    budgetMax: budgetKey ? Number(extra[budgetKey].replace(/[^\d.]/g, '')) * (/cr/i.test(extra[budgetKey]) ? 1e7 : /l|lac|lakh/i.test(extra[budgetKey]) ? 1e5 : 1) || null : null,
    detail: [formName ? `LinkedIn · ${formName}` : 'LinkedIn Lead Gen Form', campaign].filter(Boolean).join(' · '),
    extra,
    utmSource: 'linkedin',
    utmMedium: 'paid_social',
    utmCampaign: campaign,
    payload: r,
  };
}

export interface SyncResult { created: number; duplicates: number; failed: number; tests: number; forms: number }

/** Pulls responses submitted since the last pull (or the last `days` days) and runs each through lead intake. */
export async function syncLinkedIn(opts: { days?: number } = {}): Promise<SyncResult> {
  const i = await getIntegration('linkedin');
  if (!i?.enabled) throw new LinkedInError('Turn On “Receive Leads” For LinkedIn First.');
  const acct = String(i.settings.ad_account_id ?? '');
  if (!/^\d{5,20}$/.test(acct)) throw new LinkedInError('Enter The Ad Account ID First.');
  const now = Date.now();
  const cursor = i.row.sync_cursor ? Date.parse(String(i.row.sync_cursor).replace(' ', 'T') + '+05:30') : 0;
  const start = opts.days ? now - opts.days * 86_400_000 : cursor ? cursor - 5 * 60_000 : now - 7 * 86_400_000; // 5-minute overlap; repeats are skipped by lead id
  const out: SyncResult = { created: 0, duplicates: 0, failed: 0, tests: 0, forms: 0 };
  const forms = new Map<string, { name: string | null; questions: LiQuestion[] }>();
  const campaigns = new Map<string, string | null>();
  let newest = cursor;
  try {
    for (let page = 0, startAt = 0; page < 30; page++) {
      const q = `q=owner&owner=(sponsoredAccount:${enc(accountUrn(acct))})&leadType=(leadType:SPONSORED)&limitedToTestLeads=false&submittedAtTimeRange=(start:${start},end:${now})&count=100&start=${startAt}`;
      const body = await linkedin<{ elements?: LiResponse[]; paging?: { total?: number } }>(i, '/leadFormResponses', q);
      const items = body.elements ?? [];
      for (const r of items) {
        newest = Math.max(newest, Number(r.submittedAt) || 0);
        const formId = /leadGenForm:(\d+)/.exec(r.versionedLeadGenFormUrn ?? '')?.[1] ?? '';
        if (formId && !forms.has(formId)) {
          const f = await linkedin(i, `/leadForms/${formId}`).catch(() => null);
          forms.set(formId, { name: f?.name ?? null, questions: f?.content?.questions ?? [] });
        }
        const campId = /sponsoredCampaign:(\d+)/.exec(r.leadMetadata?.sponsoredLeadMetadata?.campaign ?? '')?.[1] ?? '';
        if (campId && !campaigns.has(campId)) {
          const saved = (i.settings.campaign_names ?? {})[campId];
          const c = saved ? null : await linkedin(i, `/adAccounts/${acct}/adCampaigns/${campId}`).catch(() => null);
          campaigns.set(campId, saved || c?.name || `LinkedIn Campaign ${campId}`);
        }
        const form = forms.get(formId) ?? { name: null, questions: [] };
        const e = readLinkedInLead(r, form.questions, form.name, campId ? campaigns.get(campId) ?? null : null);
        if (r.testLead) {
          out.tests++;
          continue;
        }
        const res = await intake({ channel: 'linkedin', via: 'pull', ...e });
        if (res.status === 'created') out.created++;
        else if (res.status === 'duplicate') out.duplicates++;
        else if (res.status === 'failed') out.failed++;
      }
      if (items.length < 100) break;
      startAt += 100;
    }
    out.forms = forms.size;
    const stamp = newest ? new Date(newest + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' ') : null;
    await run('UPDATE integrations SET last_sync_at = NOW(), sync_cursor = COALESCE(CAST(:c AS timestamp), sync_cursor), last_error = NULL, last_error_at = NULL WHERE channel = :ch', { c: stamp, ch: 'linkedin' });
    if (!i.row.verified_at) await markVerified('linkedin', `Ad Account ${acct} · Leads Read Successfully`);
    return out;
  } catch (e) {
    await run('UPDATE integrations SET last_sync_at = NOW() WHERE channel = :ch', { ch: 'linkedin' });
    await markError('linkedin', (e as Error).message);
    throw e;
  }
}

/** Called by the 15-minute background job. */
export async function linkedInDue(): Promise<boolean> {
  const rows = await all(`SELECT 1 FROM integrations WHERE channel = 'linkedin' AND enabled = 1 AND verified_at IS NOT NULL
      AND (last_sync_at IS NULL OR last_sync_at < ist_now() - INTERVAL '14 minutes')`);
  return rows.length > 0;
}

export const LINKEDIN_LABEL = CHANNEL_LABEL.linkedin;

// ------------------------------------------------------------------ OPV website: listings feed
/**
 * Available inventory for the company website, read by the website's server with a private token. Only projects that
 * are active or upcoming and units that are available are listed; prices only when the admin allows it.
 */
export async function opvListings(withPrices: boolean, projectIds: number[] | null) {
  const projects = await all(`SELECT id, name, code, project_type, status, location, city, rera_number, description FROM projects
      WHERE deleted_at IS NULL AND status IN ('active','upcoming') ${projectIds?.length ? 'AND id = ANY(:ids::int[])' : ''} ORDER BY name`,
  projectIds?.length ? { ids: `{${projectIds.join(',')}}` } : {});
  const units = await all(`SELECT p.project_id, p.unit_no, p.property_type, p.block, p.floor, p.facing, p.bedrooms, p.area, p.area_unit, p.base_price, p.updated_at
      FROM properties p WHERE p.deleted_at IS NULL AND p.status = 'available' ORDER BY p.project_id, p.block NULLS FIRST, p.unit_no`);
  const byProject = new Map<number, typeof units>();
  for (const u of units) byProject.set(Number(u.project_id), [...(byProject.get(Number(u.project_id)) ?? []), u]);
  return {
    generated_at: new Date().toISOString(),
    projects: projects.map((p) => {
      const list = byProject.get(Number(p.id)) ?? [];
      const prices = list.map((u) => Number(u.base_price)).filter((n) => n > 0);
      return {
        id: Number(p.id), name: p.name, code: p.code, type: p.project_type, status: p.status, location: p.location, city: p.city, rera_number: p.rera_number, description: p.description,
        units_available: list.length,
        ...(withPrices && prices.length ? { price_from: Math.min(...prices), price_to: Math.max(...prices) } : {}),
        units: list.map((u) => ({
          unit_no: u.unit_no, type: u.property_type, block: u.block, floor: u.floor, facing: u.facing, bedrooms: u.bedrooms === null ? null : Number(u.bedrooms),
          area: u.area === null ? null : Number(u.area), area_unit: u.area_unit, ...(withPrices ? { price: u.base_price === null ? null : Number(u.base_price) } : {}), updated_at: u.updated_at,
        })),
      };
    }),
  };
}
