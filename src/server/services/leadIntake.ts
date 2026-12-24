import { createHash } from 'node:crypto';
import { all, insert, one, run, transaction, value, type Row } from '../core/db.js';
import { notify, usersWith } from '../core/notifier.js';
import { displayPhone, normalizePhone } from '../core/phone.js';
import { CHANNEL_LABEL, SOURCE_NAME, getIntegration, markSuccess, type Channel } from './integrations.js';

/**
 * One path for every enquiry that arrives from outside the CRM (Meta webhooks and scheduled pulls, WhatsApp messages,
 * portal pushes and file imports): normalise → find an existing lead or customer → create or update → log in
 * lead_inbox → notify. A repeat enquiry never creates a second lead; it is added to the existing lead's timeline.
 */
export interface Enquiry {
  channel: Exclude<Channel, 'meta'>;
  via: 'webhook' | 'pull' | 'import';
  externalId?: string | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  projectHint?: string | null;
  propertyType?: string | null;
  budgetMin?: number | null;
  budgetMax?: number | null;
  message?: string | null;
  detail?: string | null; // form / ad / listing name
  extra?: Record<string, string>; // other answers, shown on the lead
  /** Campaign attribution: UTM tags from a website form, or the ad platform's campaign. */
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  clickId?: string | null; // gclid / fbclid / li_fat_id
  payload?: unknown;
}

export interface IntakeResult {
  status: 'created' | 'duplicate' | 'failed' | 'skipped';
  leadId?: number;
  inboxId?: number;
  matchedBy?: string;
  error?: string;
}

const PROPERTY_TYPES = ['apartment', 'villa', 'plot', 'independent_house', 'commercial', 'farm_land'];
const clip = (v: unknown, n: number) => {
  const s = v === null || v === undefined ? '' : String(v).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, n) : null;
};
const validEmail = (v: string | null) => (v && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? v.toLowerCase().slice(0, 190) : null);

// ------------------------------------------------------------------ matching
export interface Match { kind: 'lead' | 'customer'; id: number; by: 'phone' | 'email' | 'customer_phone' | 'customer_email'; row: Row }

/** Same 10-digit number (any country-code formatting) first, then the same e-mail; leads before customers. */
export async function findMatch(phone: string | null, email: string | null, excludeLeadId = 0): Promise<Match | null> {
  if (phone) {
    const l = await one(`SELECT l.*, st.kind AS stage_kind, st.name AS stage_name FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id
        WHERE l.deleted_at IS NULL AND l.id <> :x AND (l.phone = :p OR right(l.phone, 10) = right(:p, 10))
        ORDER BY (l.phone = :p) DESC, (st.kind = 'open') DESC, l.updated_at DESC LIMIT 1`, { p: phone, x: excludeLeadId });
    if (l) return { kind: 'lead', id: Number(l.id), by: 'phone', row: l };
  }
  if (email) {
    const l = await one(`SELECT l.*, st.kind AS stage_kind, st.name AS stage_name FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id
        WHERE l.deleted_at IS NULL AND l.id <> :x AND lower(l.email) = :e ORDER BY (st.kind = 'open') DESC, l.updated_at DESC LIMIT 1`, { e: email, x: excludeLeadId });
    if (l) return { kind: 'lead', id: Number(l.id), by: 'email', row: l };
  }
  if (phone) {
    const c = await one(`SELECT * FROM customers WHERE deleted_at IS NULL AND (phone = :p OR right(phone, 10) = right(:p, 10) OR right(alt_phone, 10) = right(:p, 10)) ORDER BY id LIMIT 1`, { p: phone });
    if (c) return { kind: 'customer', id: Number(c.id), by: 'customer_phone', row: c };
  }
  if (email) {
    const c = await one('SELECT * FROM customers WHERE deleted_at IS NULL AND lower(email) = :e ORDER BY id LIMIT 1', { e: email });
    if (c) return { kind: 'customer', id: Number(c.id), by: 'customer_email', row: c };
  }
  return null;
}

// ------------------------------------------------------------------ assignment
/** Fixed user, round robin across active sales users (optionally one team), or nobody (managers assign). */
async function pickAssignee(channel: Enquiry['channel']): Promise<number | null> {
  const integ = await getIntegration(channel);
  const s = integ?.settings ?? {};
  if (s.assign_mode === 'user' && s.assign_user_id) {
    const ok = await value('SELECT 1 FROM users WHERE id = :id AND is_active = 1 AND deleted_at IS NULL', { id: Number(s.assign_user_id) });
    return ok ? Number(s.assign_user_id) : null;
  }
  if (s.assign_mode !== 'round_robin') return null;
  const pool = await all(
    `SELECT DISTINCT u.id FROM users u JOIN roles r ON r.id = u.role_id
       LEFT JOIN role_permissions rp ON rp.role_id = r.id LEFT JOIN permissions p ON p.id = rp.permission_id
     WHERE u.is_active = 1 AND u.deleted_at IS NULL AND p.slug = 'leads.edit' AND r.slug NOT IN ('super_admin')
       ${s.assign_team_id ? 'AND u.team_id = :t' : ''} ORDER BY u.id`,
    s.assign_team_id ? { t: Number(s.assign_team_id) } : {},
  );
  if (!pool.length) return null;
  const ids = pool.map((r) => Number(r.id));
  const last = Number(integ?.row.rr_last_user_id ?? 0);
  const next = ids.find((id) => id > last) ?? ids[0];
  await run('UPDATE integrations SET rr_last_user_id = :u WHERE channel = :c', { u: next, c: channel });
  return next;
}

async function projectFor(channel: Enquiry['channel'], hint: string | null): Promise<number | null> {
  if (hint) {
    const exact = await value<number>('SELECT id FROM projects WHERE deleted_at IS NULL AND (lower(name) = lower(:h) OR lower(code) = lower(:h)) LIMIT 1', { h: hint });
    if (exact) return Number(exact);
    const partial = await all('SELECT id, name FROM projects WHERE deleted_at IS NULL AND length(name) >= 4 AND position(lower(name) in lower(:h)) > 0', { h: hint });
    if (partial.length === 1) return Number(partial[0].id);
  }
  const def = (await getIntegration(channel))?.settings.default_project_id;
  if (def && (await value('SELECT 1 FROM projects WHERE id = :id AND deleted_at IS NULL', { id: Number(def) }))) return Number(def);
  return null;
}

async function sourceId(channel: Enquiry['channel']): Promise<number | null> {
  const id = await value<number>('SELECT id FROM lead_sources WHERE lower(name) = lower(:n) LIMIT 1', { n: SOURCE_NAME[channel] });
  return id ? Number(id) : null;
}

function describe(e: Enquiry): string {
  const bits = [e.detail && `${e.channel === 'whatsapp' ? '' : 'Form / Listing: '}${e.detail}`, e.projectHint && `Project: ${e.projectHint}`, e.city && `City: ${e.city}`,
    e.utmCampaign && `Campaign: ${e.utmCampaign}${e.utmSource ? ` (${[e.utmSource, e.utmMedium].filter(Boolean).join(' / ')})` : ''}`,
    (e.budgetMin || e.budgetMax) && `Budget: ${[e.budgetMin, e.budgetMax].filter(Boolean).map((n) => `₹${Number(n).toLocaleString('en-IN')}`).join(' – ')}`,
    ...Object.entries(e.extra ?? {}).slice(0, 12).map(([k, v]) => `${k}: ${v}`), e.message && `Message: ${e.message}`].filter(Boolean);
  return bits.join('\n');
}

// ------------------------------------------------------------------ intake
export async function intake(e: Enquiry, opts: { dryRun?: boolean } = {}): Promise<IntakeResult> {
  const externalId = clip(e.externalId, 160);
  let reuse: { id?: number } = {};
  if (externalId) {
    const prior = await one('SELECT id, status, lead_id FROM lead_inbox WHERE channel = :c AND external_id = :x', { c: e.channel, x: externalId });
    if (prior && prior.status !== 'failed') return { status: 'skipped', leadId: prior.lead_id ? Number(prior.lead_id) : undefined, inboxId: Number(prior.id) };
    if (prior && !opts.dryRun) {
      await run('DELETE FROM lead_inbox WHERE id = :id', { id: prior.id }); // a retry replaces the failed attempt (same inbox number)
      reuse = { id: Number(prior.id) };
    }
  }
  const phone = e.phone ? normalizePhone(String(e.phone)) : null;
  const email = validEmail(clip(e.email, 190));
  const name = clip(e.name, 120);
  const message = e.message ? String(e.message).slice(0, 4000).trim() || null : null;
  const base = {
    ...reuse,
    channel: e.channel, via: e.via, external_id: externalId, name, phone, email, project_hint: clip(e.projectHint, 200), message,
    detail: clip(e.detail, 255), payload: e.payload === undefined || e.payload === null ? null : typeof e.payload !== 'object' ? { value: String(e.payload).slice(0, 10_000) } : JSON.stringify(e.payload).length > 200_000 ? { truncated: true } : e.payload,
  };
  if (!phone) {
    const error = e.phone ? `“${String(e.phone).slice(0, 30)}” is not a valid phone number.` : 'The Enquiry Has No Phone Number.';
    if (opts.dryRun) return { status: 'failed', error };
    const inboxId = await insert('lead_inbox', { ...base, status: 'failed', error });
    return { status: 'failed', error, inboxId };
  }
  const match = await findMatch(phone, email);
  if (opts.dryRun) return match?.kind === 'lead' ? { status: 'duplicate', leadId: match.id, matchedBy: match.by } : { status: 'created', matchedBy: match?.by };

  const label = CHANNEL_LABEL[e.channel];
  const notes = describe(e);
  const attribution = { us: clip(e.utmSource, 120), um: clip(e.utmMedium, 120), uc: clip(e.utmCampaign, 160), ck: clip(e.clickId, 255) };
  try {
    return await transaction(async () => {
      if (match?.kind === 'lead') {
        const lead = match.row;
        // WhatsApp: a conversation is one enquiry per day, not one per message.
        const repeat = e.channel !== 'whatsapp' || !lead.last_enquiry_at || (await value(`SELECT CAST(:t AS timestamp) < NOW() - INTERVAL '24 hours'`, { t: lead.last_enquiry_at }));
        // The first campaign that brought the person in is kept; a later one only fills an empty attribution.
        await run(`UPDATE leads SET enquiry_count = enquiry_count + :n, last_enquiry_at = NOW(), last_activity_at = NOW(), updated_at = NOW(),
                     email = COALESCE(email, :e), city = COALESCE(city, :city),
                     utm_source = COALESCE(utm_source, :us), utm_medium = COALESCE(utm_medium, :um), utm_campaign = COALESCE(utm_campaign, :uc), click_id = COALESCE(click_id, :ck)
                   WHERE id = :id`, { n: repeat ? 1 : 0, e: email, city: clip(e.city, 80), id: match.id, ...attribution });
        const otherPhone = match.by === 'email' && phone !== lead.phone ? `\nNew phone number: ${displayPhone(phone)}` : '';
        await insert('lead_activities', {
          lead_id: match.id, user_id: null, type: e.channel === 'whatsapp' ? 'whatsapp' : 'system',
          body: (e.channel === 'whatsapp' ? `WhatsApp Message${message ? `: ${message}` : ''}` : `Repeat Enquiry Via ${label}.${notes ? `\n${notes}` : ''}`) + otherPhone,
        });
        const inboxId = await insert('lead_inbox', { ...base, status: 'duplicate', lead_id: match.id, matched_by: match.by });
        if (repeat) {
          const to = lead.assigned_to ? [Number(lead.assigned_to)] : await usersWith('leads.assign');
          const lost = lead.stage_kind === 'lost';
          await notify(to, 'lead_repeat', `${lost ? 'Lost Lead Enquired Again' : 'Repeat Enquiry'}: ${lead.name}`, `Via ${label}${e.projectHint ? ` · ${e.projectHint}` : ''}`, `/admin/leads/${match.id}`);
        }
        return { status: 'duplicate' as const, leadId: match.id, inboxId, matchedBy: match.by };
      }
      const assigned = await pickAssignee(e.channel);
      const stage = await value<number>("SELECT id FROM pipeline_stages WHERE is_active = 1 AND kind = 'open' ORDER BY sort_order, id LIMIT 1");
      let min = e.budgetMin && e.budgetMin > 0 ? Math.round(e.budgetMin) : null;
      let max = e.budgetMax && e.budgetMax > 0 ? Math.round(e.budgetMax) : null;
      if (min && max && max < min) [min, max] = [max, min];
      const leadId = await insert('leads', {
        name: name ?? (e.channel === 'whatsapp' ? `WhatsApp ${displayPhone(phone)}` : `Enquiry ${displayPhone(phone)}`),
        phone, email, city: clip(e.city, 80), source_id: await sourceId(e.channel), stage_id: stage, project_id: await projectFor(e.channel, base.project_hint),
        property_type: e.propertyType && PROPERTY_TYPES.includes(e.propertyType) ? e.propertyType : null, budget_min: min, budget_max: max,
        priority: 'medium', assigned_to: assigned, customer_id: match?.kind === 'customer' ? match.id : null, notes: notes || null,
        last_activity_at: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' '), last_enquiry_at: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 19).replace('T', ' '),
        origin_channel: e.channel, origin_ref: externalId, origin_detail: base.detail, created_by: null,
        utm_source: attribution.us, utm_medium: attribution.um, utm_campaign: attribution.uc, click_id: attribution.ck,
      });
      setImmediate(() => void import('./automations.js').then((m) => m.fire('lead_created', leadId, 'new')).catch(() => undefined));
      await insert('lead_activities', { lead_id: leadId, user_id: null, type: 'system', body: `Lead Received From ${label}${e.via === 'import' ? ' (file import)' : ''}.${base.detail ? ` ${base.detail}.` : ''}` });
      if (e.channel === 'whatsapp' && message) await insert('lead_activities', { lead_id: leadId, user_id: null, type: 'whatsapp', body: `WhatsApp Message: ${message}` });
      if (match?.kind === 'customer') await insert('lead_activities', { lead_id: leadId, user_id: null, type: 'system', body: `Existing Customer: ${match.row.name} (Matched By ${match.by === 'customer_phone' ? 'phone' : 'e-mail'}).` });
      if (assigned) await insert('lead_activities', { lead_id: leadId, user_id: null, type: 'assignment', body: `Assigned Automatically To ${(await value('SELECT name FROM users WHERE id = :id', { id: assigned })) ?? 'a user'}.` });
      const inboxId = await insert('lead_inbox', { ...base, status: 'created', lead_id: leadId, matched_by: match?.by ?? null });
      const shown = name ?? displayPhone(phone);
      if (assigned) await notify(assigned, 'lead_assigned', `New Lead From ${SOURCE_NAME[e.channel]}: ${shown}`, base.detail ?? base.project_hint ?? null, `/admin/leads/${leadId}`);
      else if (e.via !== 'import') await notify(await usersWith('leads.assign'), 'lead_unassigned', `New Unassigned Lead From ${SOURCE_NAME[e.channel]}: ${shown}`, base.detail ?? base.project_hint ?? null, `/admin/leads/${leadId}`);
      return { status: 'created' as const, leadId, inboxId, matchedBy: match?.by };
    }).then(async (r) => {
      await markSuccess(e.channel);
      return r;
    });
  } catch (err) {
    // Two copies of the same enquiry racing each other: the second one becomes a repeat of the first.
    if ((err as { code?: string }).code === '23505' && !(e as { __retry?: boolean }).__retry) return intake({ ...e, __retry: true } as Enquiry, opts);
    const error = `Could not save: ${(err as Error).message}`.slice(0, 500);
    const inboxId = await insert('lead_inbox', { ...base, status: 'failed', error });
    return { status: 'failed', error, inboxId };
  }
}

// ------------------------------------------------------------------ field extraction (portals, imports)
/** Common field names used by portals and CRMs; the admin's own mapping (Integrations › Field Mapping) wins. */
export const FIELD_ALIASES: Record<string, string[]> = {
  name: ['name', 'full_name', 'fullname', 'lead_name', 'leadname', 'contact_name', 'customer_name', 'client_name', 'sender_name', 'sendername', 'buyer_name', 'person_name', 'cust_name', 'username', 'user_name', 'query_name'],
  first_name: ['first_name', 'firstname', 'fname', 'given_name'],
  last_name: ['last_name', 'lastname', 'lname', 'surname', 'family_name'],
  phone: ['phone', 'mobile', 'mobile_no', 'mobileno', 'mobile_number', 'mobilenumber', 'phone_number', 'phonenumber', 'phone_no', 'contact_number', 'contactnumber', 'contact_no', 'contact', 'mob', 'mob_no', 'cell', 'cell_phone', 'whatsapp', 'whatsapp_number', 'sender_mobile', 'sendermobile', 'buyer_mobile', 'buyer_phone', 'cust_mobile', 'isd_mobile', 'primary_phone', 'telephone', 'tel'],
  country_code: ['country_code', 'countrycode', 'isd', 'isd_code', 'phone_country_code', 'dial_code'],
  email: ['email', 'email_id', 'emailid', 'e_mail', 'mail', 'email_address', 'sender_email', 'senderemail', 'buyer_email', 'cust_email'],
  city: ['city', 'city_name', 'lead_city', 'location', 'locality', 'user_city', 'buyer_city', 'area', 'brancharea', 'branch_area', 'lead_area'],
  project: ['project', 'project_name', 'projectname', 'property', 'property_name', 'propertyname', 'prop_name', 'listing', 'listing_name', 'listing_title', 'ad_title', 'title', 'society', 'society_name', 'building', 'building_name', 'project_title', 'subject', 'category'],
  message: ['message', 'msg', 'remarks', 'remark', 'comment', 'comments', 'query', 'enquiry', 'inquiry', 'requirement', 'requirements', 'description', 'details', 'note', 'notes', 'query_message', 'enquiry_message', 'lead_message'],
  budget: ['budget', 'price', 'expected_price', 'budget_range'],
  budget_min: ['min_budget', 'budget_min', 'minbudget', 'min_price'],
  budget_max: ['max_budget', 'budget_max', 'maxbudget', 'max_price'],
  property_type: ['property_type', 'propertytype', 'prop_type', 'unit_type', 'type_of_property'],
  external_id: ['lead_id', 'leadid', 'enquiry_id', 'enquiryid', 'inquiry_id', 'query_id', 'queryid', 'response_id', 'contact_id', 'uid', 'unique_id', 'id', 'lead_no', 'reference_id', 'ref_id'],
  date: ['date', 'created_at', 'created_time', 'enquiry_date', 'lead_date', 'query_time', 'received_on', 'timestamp', 'time'],
  utm_source: ['utm_source', 'utmsource', 'source_utm'],
  utm_medium: ['utm_medium', 'utmmedium'],
  utm_campaign: ['utm_campaign', 'utmcampaign', 'campaign', 'campaign_name'],
  click_id: ['gclid', 'gcl_id', 'fbclid', 'li_fat_id', 'msclkid', 'wbraid', 'gbraid', 'click_id'],
};
export const MAPPABLE = ['name', 'first_name', 'last_name', 'phone', 'country_code', 'email', 'city', 'project', 'message', 'budget', 'budget_min', 'budget_max', 'property_type', 'external_id'] as const;

const keyOf = (k: string) => k.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** Flattens one level of nesting ({lead:{...}}, {contact:{...}}) into simple key → text pairs. */
export function flatten(obj: Record<string, unknown>, prefix = '', out: Record<string, string> = {}, depth = 0): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'object' && !Array.isArray(v) && depth < 2) flatten(v as Record<string, unknown>, prefix, out, depth + 1);
    else if (Array.isArray(v)) {
      if (v.every((x) => typeof x !== 'object')) out[keyOf(k)] ??= v.join(', ');
    } else {
      const key = keyOf(prefix + k);
      if (!(key in out)) out[key] = String(v).slice(0, 2000);
    }
  }
  return out;
}

function money(v: string | undefined): number | null {
  if (!v) return null;
  const s = v.toLowerCase().replace(/[,₹\s]|rs\.?|inr/g, '');
  const m = /^(\d+(?:\.\d+)?)(cr|crore|crores|l|lac|lakh|lakhs|lacs|k)?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  const mul = !m[2] ? 1 : m[2].startsWith('c') ? 1e7 : m[2] === 'k' ? 1e3 : 1e5;
  return Number.isFinite(n) && n > 0 ? Math.round(n * mul) : null;
}

function budgetRange(v: string | undefined): [number | null, number | null] {
  if (!v) return [null, null];
  const parts = v.split(/\s*(?:-|–|to)\s*/i).filter(Boolean);
  if (parts.length === 2) {
    const unit = /(cr|crore|l|lac|lakh|k)\w*$/i.exec(parts[1])?.[0] ?? '';
    return [money(/[a-z]$/i.test(parts[0]) ? parts[0] : parts[0] + unit), money(parts[1])];
  }
  const n = money(v);
  return [null, n];
}

function propertyType(v: string | undefined): string | null {
  if (!v) return null;
  const s = v.toLowerCase();
  if (/plot|land/.test(s)) return /farm|agri/.test(s) ? 'farm_land' : 'plot';
  if (/villa|row ?house/.test(s)) return 'villa';
  if (/independent|house|bungalow/.test(s)) return 'independent_house';
  if (/office|shop|commercial|retail|showroom/.test(s)) return 'commercial';
  if (/flat|apartment|bhk|studio|penthouse/.test(s)) return 'apartment';
  return null;
}

/** Turns one flat record into an enquiry using the custom mapping first and the alias list second. */
export function mapRecord(flat: Record<string, string>, fieldMap: Record<string, string> = {}): Omit<Enquiry, 'channel' | 'via'> & { used: Record<string, string> } {
  const used: Record<string, string> = {};
  // "CustomerName", "customer_name" and "customer-name" are the same field.
  const squash = new Map<string, string>();
  for (const k of Object.keys(flat)) if (!squash.has(k.replace(/_/g, ''))) squash.set(k.replace(/_/g, ''), k);
  const pick = (field: string): string | undefined => {
    const custom = fieldMap[field] ? keyOf(fieldMap[field]) : '';
    if (custom && flat[custom] !== undefined) return (used[field] = custom), flat[custom];
    for (const a of FIELD_ALIASES[field] ?? []) {
      const k = flat[a] !== undefined ? a : squash.get(a.replace(/_/g, ''));
      if (k && flat[k] !== undefined && flat[k] !== '') return (used[field] = k), flat[k];
    }
    return undefined;
  };
  const first = pick('first_name');
  const last = pick('last_name');
  let name = pick('name') ?? ([first, last].filter(Boolean).join(' ') || undefined);
  let phone = pick('phone');
  const cc = pick('country_code')?.replace(/\D/g, '');
  if (phone && cc && !phone.trim().startsWith('+') && phone.replace(/\D/g, '').length <= 10 && cc !== '91') phone = `+${cc}${phone.replace(/\D/g, '')}`;
  const [bMin, bMax] = budgetRange(pick('budget'));
  const utm = { utmSource: pick('utm_source') ?? null, utmMedium: pick('utm_medium') ?? null, utmCampaign: pick('utm_campaign') ?? null, clickId: pick('click_id') ?? null };
  const known = new Set(Object.values(used));
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries(flat)) {
    if (known.has(k) || /token|secret|password|api_key|apikey|signature/.test(k) || v.length > 300) continue;
    if (Object.keys(extra).length < 12) extra[k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())] = v;
  }
  if (name && /^\d[\d\s+-]+$/.test(name)) name = undefined; // a number in the name field is not a name
  return {
    externalId: pick('external_id') ?? null, name: name ?? null, phone: phone ?? null, email: pick('email') ?? null, city: pick('city') ?? null,
    projectHint: pick('project') ?? null, message: pick('message') ?? null, budgetMin: money(pick('budget_min')) ?? bMin, budgetMax: money(pick('budget_max')) ?? bMax,
    propertyType: propertyType(pick('property_type')), extra, used,
    ...utm,
  };
}

/** A pushed body may be one enquiry, a list, or a wrapper such as {data:[…]}, {leads:[…]}, {enquiries:[…]}. */
export function recordsOf(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body.filter((x) => x && typeof x === 'object') as Record<string, unknown>[];
  if (!body || typeof body !== 'object') return [];
  const o = body as Record<string, unknown>;
  for (const k of ['data', 'leads', 'lead', 'enquiries', 'enquiry', 'records', 'responses', 'results', 'items', 'queries']) {
    const v = o[k];
    if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v as Record<string, unknown>[];
  }
  return [o];
}

/** Stable id for records without one, so the same row imported twice is recognised. */
export function fingerprint(channel: string, flat: Record<string, string>): string {
  return 'h:' + createHash('sha256').update(channel + '|' + Object.keys(flat).sort().map((k) => `${k}=${flat[k]}`).join('|')).digest('hex').slice(0, 40);
}

// ------------------------------------------------------------------ CSV
/** RFC 4180 CSV (also semicolon or tab separated, detected from the header line). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.slice(0, src.indexOf('\n') >= 0 ? src.indexOf('\n') : undefined);
  const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1]);
  const sep = counts[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
