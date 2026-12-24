import { useEffect, useLayoutEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, ArrowRightLeft, Building2, CheckCircle2, Clock3, Copy, FileUp, Inbox, Link2, Megaphone, PlugZap, RefreshCw, RotateCw, ShieldCheck, Sparkles, Users2, Webhook } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation, type Paged } from '../useAdmin';
import { idOptions, useOptions } from '../crm/options';
import { DataTable, FilterSelect, ModuleTabs, PageHeader, Pagination, Panel, SearchBox, StatCard, type Column } from '../ui/kit';
import { useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { ConfirmDialog, Modal } from '@/components/ui/Modal';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { PageSkeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/context/ToastContext';
import { Link, useSearchParams } from '@/lib/router';
import { displayPhone, formatDateTime, timeAgo } from '@/lib/format';
import { cn } from '@/lib/cn';
import { DuplicatesPanel } from './DuplicatesPage';

// ------------------------------------------------------------------ types
type Channel = 'meta' | 'facebook' | 'instagram' | 'whatsapp' | '99acres' | 'magicbricks' | 'housing' | 'nobroker' | 'squareyards' | 'justdial' | 'opv' | 'opvairealtytech' | 'aarnainfra' | 'google_ads' | 'linkedin';
type Status = 'not_configured' | 'disabled' | 'not_verified' | 'connected' | 'waiting' | 'receiving' | 'error';
interface Integration {
  channel: Channel; label: string; enabled: boolean; status: Status; missing: string[];
  verified_at: string | null; verified_detail: string | null; last_event_at: string | null; last_success_at: string | null;
  last_error: string | null; last_error_at: string | null; last_sync_at: string | null;
  stats: { created?: number; duplicate?: number; failed?: number };
  settings: Record<string, any>; secrets?: Record<string, string | null>;
  verify_token?: string | null; webhook_url?: string | null; push_url?: string | null; google_key?: string | null; feed_url?: string | null;
}
interface IndexData { items: Integration[]; base_url: string; site_url_set: boolean; encrypted: boolean; mappable: string[] }

const PORTALS: Channel[] = ['99acres', 'magicbricks', 'housing', 'nobroker', 'squareyards', 'justdial'];
const WEB: Channel[] = ['opv', 'opvairealtytech', 'aarnainfra'];
const WEB_DOMAIN: Partial<Record<Channel, string>> = {
  opv: 'openplotsandvillas.com',
  opvairealtytech: 'www.opvairealtytech.com',
  aarnainfra: 'www.aarnainfradevelopers.in',
};
const isWebChannel = (c: Channel) => WEB.includes(c);
/** Channels that push enquiries to a private URL (portals and the company websites). */
const PUSH: Channel[] = [...PORTALS, ...WEB];
const META: Channel[] = ['facebook', 'instagram', 'whatsapp'];
const ADS_WEB: Channel[] = ['google_ads', 'linkedin', ...WEB];

/** Monogram tiles (no third-party logos): a quick visual key for each channel. */
const MONO: Record<Channel, { text: string; cls: string }> = {
  meta: { text: 'M', cls: 'from-sky-500 to-indigo-600' },
  facebook: { text: 'FB', cls: 'from-blue-500 to-blue-700' },
  instagram: { text: 'IG', cls: 'from-fuchsia-500 via-rose-500 to-amber-400' },
  whatsapp: { text: 'WA', cls: 'from-emerald-500 to-emerald-700' },
  '99acres': { text: '99', cls: 'from-sky-600 to-blue-800' },
  magicbricks: { text: 'MB', cls: 'from-red-500 to-red-700' },
  housing: { text: 'HC', cls: 'from-violet-500 to-purple-700' },
  nobroker: { text: 'NB', cls: 'from-rose-500 to-pink-700' },
  squareyards: { text: 'SY', cls: 'from-orange-500 to-red-600' },
  justdial: { text: 'JD', cls: 'from-orange-500 to-amber-600' },
  opv: { text: 'OPV', cls: 'from-brand-500 to-brand-800' },
  opvairealtytech: { text: 'AI', cls: 'from-cyan-600 to-teal-800' },
  aarnainfra: { text: 'AID', cls: 'from-amber-600 to-brand-700' },
  google_ads: { text: 'G', cls: 'from-blue-500 via-emerald-500 to-amber-400' },
  linkedin: { text: 'in', cls: 'from-sky-600 to-sky-800' },
};
const BLURB: Record<Channel, string> = {
  meta: 'One Meta App Receives Facebook, Instagram And WhatsApp Webhooks For The CRM.',
  facebook: 'Lead Ads Forms On Your Facebook Page — Every Submission Becomes A Lead Within Seconds.',
  instagram: 'Lead Ads Shown On Instagram, Delivered Through The Facebook Page Linked To Your Instagram Account.',
  whatsapp: 'Messages To Your WhatsApp Business Number (Cloud API) Become Leads; Replies Join The Lead’s Timeline.',
  '99acres': 'Buyer Responses On Your 99acres Listings And Projects, Pushed To A Private CRM Address.',
  magicbricks: 'Enquiries From MagicBricks Listings And Projects, Pushed To A Private CRM Address.',
  housing: 'Enquiries From Housing.com, Pushed To A Private CRM Address Or Imported From Its Lead Export.',
  nobroker: 'Enquiries From NoBroker, Pushed To A Private CRM Address Or Imported From Its Lead Export.',
  squareyards: 'Enquiries From Square Yards Listings And Projects, Pushed To A Private CRM Address By Your Account Manager.',
  justdial: 'Enquiries From Justdial Listings And Calls, Pushed To A Private CRM Address (GET/POST, JSON Or Form Data).',
  opv: 'Your Website, openplotsandvillas.com: Enquiry Forms Flow In With Campaign Tags, And The Site Can Show Live Available Units.',
  opvairealtytech: 'Your Website, opvairealtytech.com: Enquiry Forms Flow In With Campaign Tags, And The Site Can Show Live Available Units.',
  aarnainfra: 'Your Website, aarnainfradevelopers.in: Enquiry Forms Flow In With Campaign Tags, And The Site Can Show Live Available Units.',
  google_ads: 'Lead Forms On Google Search, YouTube And Demand Gen Ads — Each Lead Arrives Instantly With Its Campaign.',
  linkedin: 'LinkedIn Lead Gen Forms On Sponsored Content, Pulled Every 15 Minutes With The Campaign Name.',
};

const STATUS: Record<Status, { label: string; cls: string; icon: ReactNode }> = {
  connected: { label: 'Connected', cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200', icon: <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> },
  receiving: { label: 'Receiving Leads', cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200', icon: <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> },
  waiting: { label: 'Waiting For First Lead', cls: 'bg-amber-50 text-amber-800 ring-amber-200', icon: <Clock3 className="h-3.5 w-3.5" aria-hidden /> },
  not_verified: { label: 'Not Verified Yet', cls: 'bg-amber-50 text-amber-800 ring-amber-200', icon: <Clock3 className="h-3.5 w-3.5" aria-hidden /> },
  error: { label: 'Needs Attention', cls: 'bg-red-50 text-red-800 ring-red-200', icon: <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> },
  disabled: { label: 'Switched Off', cls: 'bg-stone-100 text-stone-700 ring-stone-200', icon: null },
  not_configured: { label: 'Not Set Up', cls: 'bg-stone-100 text-stone-600 ring-stone-200', icon: null },
};

function StatusPill({ status }: { status: Status }) {
  const s = STATUS[status];
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[0.72rem] font-semibold ring-1 ring-inset', s.cls)}>{s.icon}{s.label}</span>;
}

function Mono({ channel, size = 'md' }: { channel: Channel; size?: 'md' | 'lg' }) {
  const m = MONO[channel];
  return <span className={cn('grid shrink-0 place-items-center rounded-xl bg-gradient-to-br font-semibold tracking-tight text-white shadow-soft', m.cls, size === 'lg' ? 'h-12 w-12 text-base' : 'h-10 w-10 text-[0.8rem]')} aria-hidden>{m.text}</span>;
}

function CopyField({ label, value, hint, secret }: { label: string; value: string; hint?: string; secret?: boolean }) {
  const toast = useToast();
  const [shown, setShown] = useState(!secret);
  return (
    <div className="min-w-0">
      <p className="mb-1 text-[0.8rem] font-medium text-ink">{label}</p>
      <div className="glass-input flex items-center gap-2 rounded-plate py-1 pl-3 pr-1">
        <code className="min-w-0 flex-1 truncate font-mono text-[0.78rem] text-ink-muted" title={shown ? value : undefined}>{shown ? value : '•'.repeat(Math.min(32, value.length))}</code>
        {secret && <button type="button" onClick={() => setShown((s) => !s)} className="rounded-md px-2 py-1 text-[0.75rem] font-medium text-ink-muted hover:bg-white hover:text-ink">{shown ? 'Hide' : 'Show'}</button>}
        <button
          type="button"
          onClick={() => navigator.clipboard.writeText(value).then(() => toast(`${label} Copied.`), () => toast('Copy Failed — Select The Text And Copy It.', 'error'))}
          className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[0.75rem] font-semibold text-brand-700 ring-1 ring-inset ring-brand-100 hover:bg-brand-50"
        >
          <Copy className="h-3.5 w-3.5" aria-hidden /> Copy
        </button>
      </div>
      {hint && <p className="mt-1 text-xs text-ink-soft">{hint}</p>}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[0.68rem] font-semibold tracking-[0.01em] text-ink-soft">{label}</dt>
      <dd className="mt-0.5 truncate text-[0.8rem] text-ink">{children}</dd>
    </div>
  );
}

// ------------------------------------------------------------------ page
type Tab = 'channels' | 'inbox' | 'import' | 'duplicates';

export default function IntegrationsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs = ([
    can('integrations.manage') && ['channels', 'Channels'],
    can('leads.view_all') && ['inbox', 'Lead Inbox'],
    can('integrations.manage') && ['import', 'Import Leads'],
    can('leads.merge') && ['duplicates', 'Duplicates'],
  ].filter(Boolean)) as [Tab, string][];
  const tab = (tabs.find(([k]) => k === params.get('tab'))?.[0] ?? tabs[0]?.[0]) as Tab;
  return (
    <>
      <PageHeader
        eyebrow="Lead Management"
        title="Lead Integrations"
        description="Facebook, Instagram, WhatsApp, Google Ads, LinkedIn, Your Website And Property Portals Deliver Enquiries Straight Into Your Pipeline. A Repeat Enquiry Joins The Existing Lead Instead Of Creating A Duplicate."
      />
      {tabs.length > 1 && <ModuleTabs label="Lead Integrations" tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />}
      {tab === 'channels' && <Channels focus={params.get('channel') as Channel | null} />}
      {tab === 'inbox' && <LeadInbox />}
      {tab === 'import' && <ImportLeads />}
      {tab === 'duplicates' && <DuplicatesPanel />}
    </>
  );
}

// ------------------------------------------------------------------ channels
function Channels({ focus }: { focus: Channel | null }) {
  const { data: local, error, loading, reload, setData } = useAdminQuery<IndexData>('/integrations');
  const [open, setOpen] = useState<Channel | null>(focus);
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  if (loading && !local) return <PageSkeleton />;
  if (!local) return null;
  const by = Object.fromEntries(local.items.map((i) => [i.channel, i])) as Record<Channel, Integration>;
  const totals = local.items.reduce((a, i) => ({ created: a.created + (i.stats.created ?? 0), duplicate: a.duplicate + (i.stats.duplicate ?? 0), failed: a.failed + (i.stats.failed ?? 0) }), { created: 0, duplicate: 0, failed: 0 });
  const live = local.items.filter((i) => i.channel !== 'meta' && (i.status === 'connected' || i.status === 'receiving')).length;
  const update = (d: IndexData) => setData(d);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-2 sm:gap-2.5 lg:gap-3 lg:grid-cols-4">
        <StatCard label="Live Channels" value={`${live} / ${local.items.length - 1}`} hint="Verified Or Receiving" icon={<PlugZap className="h-4 w-4" aria-hidden />} />
        <StatCard label="New Leads" value={totals.created} hint="Last 30 Days" icon={<Sparkles className="h-4 w-4" aria-hidden />} />
        <StatCard label="Repeats" value={totals.duplicate} hint="Last 30 Days" icon={<ArrowRightLeft className="h-4 w-4" aria-hidden />} />
        <StatCard label="Failed" value={totals.failed} tone={totals.failed ? 'alert' : undefined} hint="Last 30 Days" icon={<AlertTriangle className="h-4 w-4" aria-hidden />} to={totals.failed ? '/admin/integrations?tab=inbox&status=failed' : undefined} />
      </div>

      {!local.site_url_set && (
        <div className="glass flex items-start gap-3 rounded-card border-l-4 border-l-amber-400 px-4 py-3 text-[0.84rem]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
          <p className="text-ink-muted">
            Webhook Addresses Below Use <code className="rounded bg-white/70 px-1 font-mono text-[0.78rem] text-ink">{local.base_url}</code>, The Address You Are Using Now. Set <code className="font-mono text-ink">SITE_URL</code> On The Server To Your Public HTTPS Domain So They Never Change.
          </p>
        </div>
      )}

      <section aria-labelledby="meta-h">
        <div className="mb-2.5 flex items-end justify-between gap-3">
          <div>
            <h2 id="meta-h" className="font-display text-[1.02rem] font-semibold">Social Media</h2>
            <p className="text-[0.8rem] text-ink-soft">Facebook And Instagram Lead Ads And WhatsApp Business, Through Your Own Meta App.</p>
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-4">
          {(['meta', ...META] as Channel[]).map((c) => <ChannelCard key={c} i={by[c]} onOpen={() => setOpen(c)} />)}
        </div>
      </section>

      <section aria-labelledby="ads-h">
        <div className="mb-2.5">
          <h2 id="ads-h" className="font-display text-[1.02rem] font-semibold">Ads & Your Websites</h2>
          <p className="text-[0.8rem] text-ink-soft">Google Ads And LinkedIn Lead Forms, Plus Separate Connections For openplotsandvillas.com, opvairealtytech.com And aarnainfradevelopers.in — Each Lead Keeps The Campaign That Brought It In.</p>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
          {ADS_WEB.map((c) => by[c] && <ChannelCard key={c} i={by[c]} onOpen={() => setOpen(c)} />)}
        </div>
      </section>

      <section aria-labelledby="portal-h">
        <div className="mb-2.5">
          <h2 id="portal-h" className="font-display text-[1.02rem] font-semibold">Property Portals & Directories</h2>
          <p className="text-[0.8rem] text-ink-soft">Each Portal Or Directory Pushes Enquiries To Its Own Private Address. Ask Your Account Manager To Enable “Lead Push” / CRM Integration With It.</p>
        </div>
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {PORTALS.map((c) => by[c] && <ChannelCard key={c} i={by[c]} onOpen={() => setOpen(c)} />)}
        </div>
      </section>

      <Panel title="How Duplicates Are Prevented" subtitle="Applied To Every Channel, Webhook, Scheduled Sync And File Import">
        <ol className="grid gap-3 text-[0.82rem] text-ink-muted md:grid-cols-3">
          <li className="flex gap-3"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-100">1</span><span><span className="font-semibold text-ink">Same Enquiry Twice</span> — The Provider’s Lead ID Is Remembered, So A Re-Delivered Webhook Or Re-Imported File Is Ignored.</span></li>
          <li className="flex gap-3"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-100">2</span><span><span className="font-semibold text-ink">Same Person Again</span> — A Matching 10-Digit Mobile Number Or E-Mail Adds The Enquiry To The Existing Lead, Raises Its Enquiry Count And Alerts Its Owner.</span></li>
          <li className="flex gap-3"><span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-100">3</span><span><span className="font-semibold text-ink">Existing Customer</span> — A New Lead Is Linked To The Customer Record. Anything Entered By Hand Twice Shows Up Under Duplicates For Merging.</span></li>
        </ol>
      </Panel>

      {open && by[open] && <ChannelDrawer i={by[open]} all={local} onClose={() => setOpen(null)} onChange={update} />}
    </div>
  );
}

function ChannelCard({ i, onOpen }: { i: Integration; onOpen: () => void }) {
  const isMeta = i.channel === 'meta';
  return (
    <article className="glass group flex min-w-0 flex-col rounded-card p-4 transition-shadow hover:shadow-raise">
      <div className="flex items-start gap-3">
        <Mono channel={i.channel} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-display text-[0.95rem] font-semibold">{i.label}</h3>
          <div className="mt-1"><StatusPill status={i.status} /></div>
        </div>
      </div>
      <p className="mt-3 line-clamp-2 text-[0.78rem] text-ink-muted">{BLURB[i.channel]}</p>
      {i.status === 'error' && i.last_error && <p className="mt-2 line-clamp-2 rounded-lg bg-red-50/80 px-2.5 py-1.5 text-[0.75rem] text-red-800 ring-1 ring-inset ring-red-100">{i.last_error}</p>}
      {i.status !== 'error' && i.verified_detail && <p className="mt-2 truncate text-[0.75rem] font-medium text-emerald-800" title={i.verified_detail}>{i.verified_detail}</p>}
      <dl className="mt-auto grid grid-cols-3 gap-2 border-t border-stone-200/60 pt-3">
        {isMeta ? (
          <>
            <Fact label="Webhook">{i.settings.webhook_verified_at ? 'Verified' : '—'}</Fact>
            <Fact label="Last Call">{i.last_event_at ? timeAgo(i.last_event_at) : 'Never'}</Fact>
            <Fact label="App ID">{i.settings.app_id || '—'}</Fact>
          </>
        ) : (
          <>
            <Fact label="New">{i.stats.created ?? 0}</Fact>
            <Fact label="Repeat">{i.stats.duplicate ?? 0}</Fact>
            <Fact label="Last Lead">{i.last_success_at ? timeAgo(i.last_success_at) : 'None Yet'}</Fact>
          </>
        )}
      </dl>
      <Button variant={i.status === 'not_configured' ? 'primary' : 'quiet'} size="sm" className="mt-3 w-full" onClick={onOpen}>
        {i.status === 'not_configured' ? 'Set Up' : 'Manage'}
      </Button>
    </article>
  );
}

// ------------------------------------------------------------------ setup drawer
function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="space-y-2 text-[0.8rem] text-ink-muted">
      {items.map((s, n) => (
        <li key={n} className="flex gap-2.5">
          <span className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand-50 text-[0.68rem] font-semibold text-brand-700 ring-1 ring-brand-100">{n + 1}</span>
          <span className="min-w-0">{s}</span>
        </li>
      ))}
    </ol>
  );
}

function Section({ title, children, icon }: { title: string; children: ReactNode; icon?: ReactNode }) {
  return (
    <section className="rounded-2xl bg-white/60 p-4 ring-1 ring-inset ring-stone-200/70">
      <h3 className="mb-3 flex items-center gap-2 font-display text-[0.9rem] font-semibold">{icon}{title}</h3>
      {children}
    </section>
  );
}

function ChannelDrawer({ i, all, onClose, onChange }: { i: Integration; all: IndexData; onClose: () => void; onChange: (d: IndexData) => void }) {
  const toast = useToast();
  const opts = useOptions();
  const { errors, busy, save } = useSave();
  const act = useMutation();
  const initial = (x: Integration) => ({ ...x.settings, field_map: { ...(x.settings.field_map ?? {}) }, campaign_rows: Object.entries(x.settings.campaign_names ?? {}) as [string, string][] });
  const [v, setV] = useState<Record<string, any>>(() => initial(i));
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(i.enabled);
  const [confirmRotate, setConfirmRotate] = useState(false);
  // Filled from the saved settings on first render; refreshed before paint when the saved settings change.
  useLayoutEffect(() => {
    setV(initial(i));
    setSecrets({});
    setEnabled(i.enabled);
  }, [i]);
  const set = (k: string, val: unknown) => setV((s) => ({ ...s, [k]: val }));
  const meta = all.items.find((x) => x.channel === 'meta')!;
  const fb = all.items.find((x) => x.channel === 'facebook')!;
  const portal = PUSH.includes(i.channel);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const settings: Record<string, unknown> = {};
    const keys = i.channel === 'meta' ? ['app_id', 'graph_version'] : i.channel === 'facebook' ? ['page_id'] : i.channel === 'whatsapp' ? ['phone_number_id', 'waba_id'] : i.channel === 'linkedin' ? ['ad_account_id', 'api_version', 'client_id'] : [];
    for (const k of keys) settings[k] = v[k] ?? '';
    if (i.channel === 'google_ads' || i.channel === 'linkedin') settings.campaign_names = Object.fromEntries(((v.campaign_rows ?? []) as [string, string][]).filter(([id, n]) => id.trim() || n.trim()).map(([id, n]) => [id.trim(), n.trim()]));
    if (isWebChannel(i.channel)) Object.assign(settings, { publish_listings: !!v.publish_listings, feed_prices: !!v.feed_prices });
    if (i.channel !== 'meta') for (const k of ['assign_mode', 'assign_user_id', 'assign_team_id', 'default_project_id']) settings[k] = v[k] ?? '';
    if (portal) settings.field_map = v.field_map ?? {};
    let result: IndexData | undefined;
    const ok = await save(async () => {
      result = await adminApi.put<IndexData>(`/integrations/${i.channel}`, { enabled: i.channel === 'meta' ? undefined : enabled, settings, secrets });
    }, `${i.label} Saved.`);
    if (ok && result) {
      setSecrets({});
      onChange(result);
    }
  };
  const call = async (path: string, success: string, body?: unknown) => {
    const r = await act.run(() => adminApi.post<IndexData & { detail?: string; result?: { created: number; duplicates: number; failed: number; forms: number } }>(`/integrations/${i.channel}/${path}`, body ?? {}));
    if (r) {
      onChange(r);
      toast(r.result ? `${success}: ${r.result.created} New, ${r.result.duplicates} Repeat, ${r.result.failed} Failed (${r.result.forms} Forms Checked).` : r.detail ? `${success}: ${r.detail}` : success);
    } else {
      // a failed check is recorded on the integration — show it
      const fresh = await adminApi.get<IndexData>('/integrations').catch(() => null);
      if (fresh) onChange(fresh);
    }
  };

  const assignment = i.channel !== 'meta' && (
    <Section title="New Leads" icon={<Users2 className="h-4 w-4 text-brand-600" aria-hidden />}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label="Assign To" value={v.assign_mode ?? 'none'} onChange={(e) => set('assign_mode', e.target.value)} error={errors.assign_mode}
          options={[{ value: 'none', label: 'Nobody — Managers Assign' }, { value: 'user', label: 'One Person' }, { value: 'round_robin', label: 'Round Robin (Sales Users)' }]} />
        {v.assign_mode === 'user' && <Select label="Person" value={String(v.assign_user_id ?? '')} onChange={(e) => set('assign_user_id', e.target.value)} error={errors.assign_user_id} placeholder="Choose…" options={idOptions(opts.users)} />}
        {v.assign_mode === 'round_robin' && <Select label="Team" value={String(v.assign_team_id ?? '')} onChange={(e) => set('assign_team_id', e.target.value)} error={errors.assign_team_id} placeholder="Every Sales User" options={idOptions(opts.teams)} hint="Users Who Can Edit Leads Take Turns." />}
        <Select label="Default Project" value={String(v.default_project_id ?? '')} onChange={(e) => set('default_project_id', e.target.value)} error={errors.default_project_id} placeholder="Match From The Enquiry" options={idOptions(opts.projects)}
          hint="Used When The Enquiry Doesn’t Name One Of Your Projects." className={v.assign_mode === 'none' || !v.assign_mode ? '' : 'sm:col-span-2'} />
      </div>
    </Section>
  );

  return (
    <Modal open onClose={onClose} drawer title={i.label} description={BLURB[i.channel]}>
      <form onSubmit={submit} className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-gradient-to-br from-white/80 to-amber-50/60 p-3.5 ring-1 ring-inset ring-stone-200/70">
          <Mono channel={i.channel} size="lg" />
          <div className="min-w-0 flex-1">
            <StatusPill status={i.status} />
            <p className="mt-1 truncate text-[0.78rem] text-ink-muted">
              {i.status === 'not_configured' ? `Missing: ${i.missing.join(', ')}` : i.status === 'error' ? i.last_error : i.verified_detail ?? (i.last_success_at ? `Last Lead ${timeAgo(i.last_success_at)}` : i.channel === 'meta' ? 'Meta Has Not Verified The Webhook Yet.' : 'Not Checked Yet.')}
            </p>
          </div>
          {i.channel !== 'meta' && (
            <label className="flex cursor-pointer items-center gap-2 text-[0.82rem] font-medium">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="h-4 w-4 accent-brand-600" />
              Receive Leads
            </label>
          )}
        </div>

        {i.channel === 'meta' && (
          <>
            <Section title="Connect Your Meta App" icon={<ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />}>
              <Steps items={[
                <>In <span className="font-medium text-ink">developers.facebook.com › My Apps</span>, Create (Or Open) A <span className="font-medium text-ink">Business</span> App And Add The <span className="font-medium text-ink">Webhooks</span> Product (And <span className="font-medium text-ink">WhatsApp</span> If You Use It).</>,
                <>Copy The <span className="font-medium text-ink">App ID</span> And <span className="font-medium text-ink">App Secret</span> From App Settings › Basic Into The Fields Below And Save.</>,
                <>In Webhooks, Choose <span className="font-medium text-ink">Page</span>, Click Subscribe, Paste The Callback URL And Verify Token Below, Then Subscribe To The <code className="rounded bg-white/80 px-1 font-mono text-[0.76rem] text-ink">leadgen</code> Field. For WhatsApp, Do The Same Under WhatsApp › Configuration And Subscribe To <code className="rounded bg-white/80 px-1 font-mono text-[0.76rem] text-ink">messages</code>.</>,
                <>Meta Calls The CRM To Verify — This Card Turns <span className="font-medium text-emerald-700">Connected</span> Only When That Call Succeeds.</>,
              ]} />
            </Section>
            <Section title="Webhook" icon={<Webhook className="h-4 w-4 text-brand-600" aria-hidden />}>
              <div className="space-y-3">
                <CopyField label="Callback URL" value={i.webhook_url ?? ''} />
                {i.verify_token ? <CopyField label="Verify Token" value={i.verify_token} secret hint="Generated By The CRM. Paste It Into Meta Exactly As Shown." /> : <p className="text-[0.8rem] text-ink-soft">The Verify Token Is Created When You Save The App Secret.</p>}
                <p className="text-[0.78rem] text-ink-soft">
                  {i.settings.webhook_verified_at ? <>Verified By Meta {formatDateTime(i.settings.webhook_verified_at)}. Last Webhook Call {i.last_event_at ? timeAgo(i.last_event_at) : '—'}.</> : 'Meta Has Not Called This Address Yet.'}
                </p>
              </div>
            </Section>
            <Section title="App Credentials">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="App ID" value={v.app_id ?? ''} onChange={(e) => set('app_id', e.target.value.trim())} error={errors.app_id} inputMode="numeric" />
                <Input label="Graph API Version" value={v.graph_version ?? ''} onChange={(e) => set('graph_version', e.target.value.trim())} error={errors.graph_version} hint="Keep The Default Unless Meta Retires It." />
                <Input label="App Secret" type="password" autoComplete="off" className="sm:col-span-2" value={secrets.app_secret ?? ''} onChange={(e) => setSecrets((s) => ({ ...s, app_secret: e.target.value }))} error={errors.app_secret}
                  placeholder={i.secrets?.app_secret ? `Saved (${i.secrets.app_secret}) — Leave Blank To Keep` : 'Paste The App Secret'} hint="Used To Check That Every Webhook Really Comes From Meta. Never Shown Again After Saving." />
              </div>
            </Section>
          </>
        )}

        {i.channel === 'facebook' && (
          <>
            <Section title="Set Up Facebook Lead Ads" icon={<ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />}>
              <Steps items={[
                <>Finish The <span className="font-medium text-ink">Meta App</span> Card First{meta.status === 'connected' ? ' (Done).' : ' (Not Connected Yet).'}</>,
                <>Create A <span className="font-medium text-ink">Page Access Token</span> With <code className="font-mono text-[0.74rem]">pages_show_list, pages_read_engagement, pages_manage_metadata, pages_manage_ads, ads_management, leads_retrieval</code> — A System User Token From Meta Business Settings Doesn’t Expire.</>,
                <>Enter The Page ID And Token, Save, Then Click <span className="font-medium text-ink">Subscribe Page</span> And <span className="font-medium text-ink">Check Connection</span>.</>,
                <>In Meta Business Settings › Integrations › Leads Access, Allow Your App To Read The Page’s Leads.</>,
              ]} />
            </Section>
            <Section title="Facebook Page">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="Page ID" value={v.page_id ?? ''} onChange={(e) => set('page_id', e.target.value.trim())} error={errors.page_id} inputMode="numeric" />
                <Input label="Page Access Token" type="password" autoComplete="off" value={secrets.page_token ?? ''} onChange={(e) => setSecrets((s) => ({ ...s, page_token: e.target.value }))} error={errors.page_token}
                  placeholder={i.secrets?.page_token ? `Saved (${i.secrets.page_token})` : 'Paste The Token'} />
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="quiet" icon={<CheckCircle2 className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={!i.settings.page_id} onClick={() => call('verify', 'Connection Checked')}>Check Connection</Button>
                <Button size="sm" variant="quiet" icon={<Link2 className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={!i.settings.page_id} onClick={() => call('subscribe', 'Page Subscribed')}>Subscribe Page</Button>
                <Button size="sm" variant="quiet" icon={<RefreshCw className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={i.status !== 'connected'} onClick={() => call('sync', 'Sync Finished')}>Sync Now</Button>
                <Button size="sm" variant="quiet" icon={<RotateCw className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={i.status !== 'connected'} onClick={() => call('sync', 'Last 30 Days Fetched', { days: 30 })}>Fetch Last 30 Days</Button>
              </div>
              <p className="mt-2 text-xs text-ink-soft">Leads Arrive Instantly By Webhook; The CRM Also Checks Every 15 Minutes For Any It Missed.{i.last_sync_at ? ` Last Check ${timeAgo(i.last_sync_at)}.` : ''}</p>
            </Section>
          </>
        )}

        {i.channel === 'instagram' && (
          <Section title="Set Up Instagram Lead Ads" icon={<ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />}>
            <Steps items={[
              <>Instagram Lead Ads Are Delivered By Meta Through The <span className="font-medium text-ink">Facebook Page</span> Linked To Your Instagram Professional Account. Set Up Facebook Lead Ads First{fb.status === 'connected' ? ' (Done).' : ' (Not Connected Yet).'}</>,
              <>Turn On <span className="font-medium text-ink">Receive Leads</span> Here. Instagram Leads Are Then Filed Under The Instagram Source; With It Off They Are Not Imported.</>,
              <>Click <span className="font-medium text-ink">Check Connection</span> To Confirm Which Instagram Account Is Linked.</>,
            ]} />
            <div className="mt-3"><Button size="sm" variant="quiet" icon={<CheckCircle2 className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={fb.status === 'not_configured'} onClick={() => call('verify', 'Connection Checked')}>Check Connection</Button></div>
          </Section>
        )}

        {i.channel === 'whatsapp' && (
          <>
            <Section title="Set Up WhatsApp Business (Cloud API)" icon={<ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />}>
              <Steps items={[
                <>Add The <span className="font-medium text-ink">WhatsApp</span> Product To Your Meta App And Register Your Business Number.</>,
                <>From WhatsApp › API Setup, Copy The <span className="font-medium text-ink">Phone Number ID</span> And <span className="font-medium text-ink">WhatsApp Business Account ID</span>. Create A Permanent <span className="font-medium text-ink">System User Token</span> With <code className="font-mono text-[0.74rem]">whatsapp_business_messaging, whatsapp_business_management</code>.</>,
                <>Save, Then Click <span className="font-medium text-ink">Subscribe Account</span> And <span className="font-medium text-ink">Check Connection</span>.</>,
              ]} />
            </Section>
            <Section title="WhatsApp Number">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="Phone Number ID" value={v.phone_number_id ?? ''} onChange={(e) => set('phone_number_id', e.target.value.trim())} error={errors.phone_number_id} inputMode="numeric" />
                <Input label="WhatsApp Business Account ID" value={v.waba_id ?? ''} onChange={(e) => set('waba_id', e.target.value.trim())} error={errors.waba_id} inputMode="numeric" />
                <Input label="Access Token" type="password" autoComplete="off" className="sm:col-span-2" value={secrets.access_token ?? ''} onChange={(e) => setSecrets((s) => ({ ...s, access_token: e.target.value }))} error={errors.access_token}
                  placeholder={i.secrets?.access_token ? `Saved (${i.secrets.access_token})` : 'Paste The Token'} />
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="quiet" icon={<CheckCircle2 className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={!i.settings.phone_number_id} onClick={() => call('verify', 'Connection Checked')}>Check Connection</Button>
                <Button size="sm" variant="quiet" icon={<Link2 className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={!i.settings.waba_id} onClick={() => call('subscribe', 'Account Subscribed')}>Subscribe Account</Button>
              </div>
              <p className="mt-2 text-xs text-ink-soft">A New Number Becomes A Lead; Further Messages Are Added To That Lead’s Timeline (One Enquiry Per Day).</p>
            </Section>
          </>
        )}

        {i.channel === 'google_ads' && (
          <>
            <Section title="Set Up Google Ads Lead Forms" icon={<ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />}>
              <Steps items={[
                <>Turn On <span className="font-medium text-ink">Receive Leads</span> And Save — The CRM Creates A Private Webhook URL And Key.</>,
                <>In Google Ads, Open The Campaign’s <span className="font-medium text-ink">Lead Form Asset</span> › <span className="font-medium text-ink">Lead Delivery Option</span> › Webhook Integration. Paste The URL And Key Below.</>,
                <>Click <span className="font-medium text-ink">Send Test Data</span> In Google Ads. This Card Turns <span className="font-medium text-emerald-700">Connected</span> When It Arrives (Test Data Never Becomes A Lead). Repeat For Each Lead Form, Including YouTube And Demand Gen.</>,
              ]} />
            </Section>
            <Section title="Webhook" icon={<Webhook className="h-4 w-4 text-brand-600" aria-hidden />}>
              {i.webhook_url && i.google_key ? (
                <div className="space-y-3">
                  <CopyField label="Webhook URL" value={i.webhook_url} />
                  <CopyField label="Key" value={i.google_key} secret hint="Google Sends This Key With Every Lead; The CRM Rejects Leads Without It." />
                  <div className="flex flex-wrap gap-2"><Button size="sm" variant="quiet" icon={<RotateCw className="h-4 w-4" aria-hidden />} onClick={() => setConfirmRotate(true)}>Generate New URL And Key</Button></div>
                  <p className="text-[0.78rem] text-ink-soft">{i.last_event_at ? `Last Call From Google ${timeAgo(i.last_event_at)}.` : 'Google Has Not Called This Address Yet.'}</p>
                </div>
              ) : <p className="text-[0.8rem] text-ink-soft">Save Once To Create The Webhook URL And Key.</p>}
            </Section>
          </>
        )}

        {i.channel === 'linkedin' && (
          <>
            <Section title="Set Up LinkedIn Lead Gen Forms" icon={<ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />}>
              <Steps items={[
                <>In <span className="font-medium text-ink">linkedin.com/developers</span>, Create An App For Your Company Page And Request The <span className="font-medium text-ink">Lead Sync API</span> Product (LinkedIn Approves It).</>,
                <>Generate A Token With <code className="font-mono text-[0.74rem]">r_marketing_leadgen_automation</code> As A Member Who Has A Role On The Ad Account And The Company Page. Add The Refresh Token, Client ID And Client Secret So It Renews Itself.</>,
                <>Enter The <span className="font-medium text-ink">Ad Account ID</span> (Campaign Manager › Account), Save, Then <span className="font-medium text-ink">Check Connection</span>. New Leads Are Pulled Every 15 Minutes.</>,
              ]} />
            </Section>
            <Section title="Ad Account & Access">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="Ad Account ID" value={v.ad_account_id ?? ''} onChange={(e) => set('ad_account_id', e.target.value.trim())} error={errors.ad_account_id} inputMode="numeric" />
                <Input label="LinkedIn API Version" value={v.api_version ?? ''} onChange={(e) => set('api_version', e.target.value.trim())} error={errors.api_version} hint="Year And Month, Like 202610. LinkedIn Retires Versions After About A Year." />
                <Input label="Access Token" type="password" autoComplete="off" className="sm:col-span-2" value={secrets.access_token ?? ''} onChange={(e) => setSecrets((x) => ({ ...x, access_token: e.target.value }))} error={errors.access_token}
                  placeholder={i.secrets?.access_token ? `Saved (${i.secrets.access_token})` : 'Paste The Token'} hint={i.settings.token_expires_at ? `Current Token Expires ${formatDateTime(i.settings.token_expires_at)}.` : undefined} />
                <Input label="Client ID" value={v.client_id ?? ''} onChange={(e) => set('client_id', e.target.value.trim())} error={errors.client_id} hint="For Automatic Token Renewal." />
                <Input label="Client Secret" type="password" autoComplete="off" value={secrets.client_secret ?? ''} onChange={(e) => setSecrets((x) => ({ ...x, client_secret: e.target.value }))} error={errors.client_secret} placeholder={i.secrets?.client_secret ? `Saved (${i.secrets.client_secret})` : 'Optional'} />
                <Input label="Refresh Token" type="password" autoComplete="off" className="sm:col-span-2" value={secrets.refresh_token ?? ''} onChange={(e) => setSecrets((x) => ({ ...x, refresh_token: e.target.value }))} error={errors.refresh_token} placeholder={i.secrets?.refresh_token ? `Saved (${i.secrets.refresh_token})` : 'Optional — Keeps The Connection Alive For A Year'} />
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="quiet" icon={<CheckCircle2 className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={!i.settings.ad_account_id} onClick={() => call('verify', 'Connection Checked')}>Check Connection</Button>
                <Button size="sm" variant="quiet" icon={<RefreshCw className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={i.status !== 'connected' && i.status !== 'error'} onClick={() => call('sync', 'Sync Finished')}>Sync Now</Button>
                <Button size="sm" variant="quiet" icon={<RotateCw className="h-4 w-4" aria-hidden />} loading={act.busy} disabled={i.status !== 'connected'} onClick={() => call('sync', 'Last 30 Days Fetched', { days: 30 })}>Fetch Last 30 Days</Button>
              </div>
              <p className="mt-2 text-xs text-ink-soft">The CRM Asks LinkedIn For New Leads Every 15 Minutes.{i.last_sync_at ? ` Last Check ${timeAgo(i.last_sync_at)}.` : ''}</p>
            </Section>
          </>
        )}

        {(i.channel === 'google_ads' || i.channel === 'linkedin') && (
          <Section title="Campaign Names" icon={<Megaphone className="h-4 w-4 text-brand-600" aria-hidden />}>
            <p className="mb-2 text-[0.78rem] text-ink-muted">{i.channel === 'google_ads' ? 'Google Sends Only The Campaign ID With Each Lead. Name Your Campaigns Here So Leads And The Campaign Report Show Readable Names.' : 'Names Are Read From LinkedIn Automatically. Add One Here Only To Override It.'}</p>
            <div className="space-y-2">
              {((v.campaign_rows ?? []) as [string, string][]).map(([id, n], idx) => (
                <div key={idx} className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)_auto] items-end gap-2">
                  <Input label="Campaign ID" hideLabel={idx > 0} value={id} inputMode="numeric" onChange={(e) => set('campaign_rows', (v.campaign_rows as [string, string][]).map((r, j) => (j === idx ? [e.target.value, r[1]] : r)))} />
                  <Input label="Name" hideLabel={idx > 0} value={n} onChange={(e) => set('campaign_rows', (v.campaign_rows as [string, string][]).map((r, j) => (j === idx ? [r[0], e.target.value] : r)))} />
                  <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => set('campaign_rows', (v.campaign_rows as [string, string][]).filter((_, j) => j !== idx))}>Remove</Button>
                </div>
              ))}
              {errors.campaign_names && <p className="text-xs text-red-700">{errors.campaign_names}</p>}
              <Button size="sm" variant="quiet" onClick={() => set('campaign_rows', [...((v.campaign_rows ?? []) as [string, string][]), ['', '']])}>Add Campaign</Button>
            </div>
          </Section>
        )}

        {isWebChannel(i.channel) && (
          <>
            <Section title={`Connect ${WEB_DOMAIN[i.channel] ?? i.label}`} icon={<ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />}>
              <Steps items={[
                <>Turn On <span className="font-medium text-ink">Receive Leads</span> And Save — The CRM Creates A Private Push URL For {WEB_DOMAIN[i.channel] ?? i.label}.</>,
                <>Give The URL To Your Website Developer. The Website’s <span className="font-medium text-ink">Server</span> (A Next.js API Route Or Server Action) Posts Each Enquiry Form To It — Never The Visitor’s Browser, So The Address Stays Private.</>,
                <>Include The Page’s <code className="font-mono text-[0.74rem]">utm_source</code>, <code className="font-mono text-[0.74rem]">utm_medium</code>, <code className="font-mono text-[0.74rem]">utm_campaign</code> And <code className="font-mono text-[0.74rem]">gclid</code> So Each Lead Shows Which Campaign Brought It.</>,
              ]} />
            </Section>
            <Section title="Website Enquiries" icon={<Webhook className="h-4 w-4 text-brand-600" aria-hidden />}>
              {i.push_url ? (
                <div className="space-y-3">
                  <CopyField label="Push URL" value={i.push_url} secret hint="Keep It On The Website’s Server (For Example In An Environment Variable)." />
                  <CopyField label="Example (Website Server Code)" value={`await fetch(process.env.AARNA_CRM_PUSH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, phone, email, project, message, page_url, utm_source, utm_medium, utm_campaign, gclid }) })`} />
                  <div className="flex flex-wrap gap-2"><Button size="sm" variant="quiet" icon={<RotateCw className="h-4 w-4" aria-hidden />} onClick={() => setConfirmRotate(true)}>Generate New URL</Button></div>
                  <p className="text-[0.78rem] text-ink-soft">{i.last_event_at ? `Last Request ${timeAgo(i.last_event_at)}.` : 'No Request Received Yet.'} {i.last_success_at ? `Last Lead ${timeAgo(i.last_success_at)}.` : ''}</p>
                </div>
              ) : <p className="text-[0.8rem] text-ink-soft">Save Once To Create The Push URL.</p>}
            </Section>
            <Section title="Live Listings For The Website" icon={<Building2 className="h-4 w-4 text-brand-600" aria-hidden />}>
              <p className="mb-3 text-[0.78rem] text-ink-muted">The Website’s Server Can Read The Available Units Of Your Active And Upcoming Projects From A Private Feed (JSON), So It Never Shows A Unit That Is Already Booked.</p>
              <div className="flex flex-wrap gap-x-6 gap-y-2 text-[0.84rem]">
                <label className="flex cursor-pointer items-center gap-2 font-medium"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={!!v.publish_listings} onChange={(e) => set('publish_listings', e.target.checked)} /> Publish Available Units</label>
                <label className="flex cursor-pointer items-center gap-2 font-medium"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={!!v.feed_prices} disabled={!v.publish_listings} onChange={(e) => set('feed_prices', e.target.checked)} /> Include Prices</label>
              </div>
              {i.feed_url ? (
                <div className="mt-3 space-y-2">
                  <CopyField label="Listings Feed URL" value={i.feed_url} secret hint="Read It From The Website’s Server; Results Can Be Cached For 5 Minutes." />
                  <Button size="sm" variant="quiet" icon={<RotateCw className="h-4 w-4" aria-hidden />} loading={act.busy} onClick={async () => {
                    const r = await act.run(() => adminApi.post<IndexData>(`/integrations/${i.channel}/rotate`, { what: 'feed' }), 'New Feed URL Created.');
                    if (r) onChange(r);
                  }}>Generate New Feed URL</Button>
                </div>
              ) : <p className="mt-2 text-xs text-ink-soft">{v.publish_listings ? 'Save To Create The Feed URL.' : 'The Feed Is Off.'}</p>}
            </Section>
          </>
        )}

        {portal && !isWebChannel(i.channel) && (
          <>
            <Section title={`Connect ${i.label}`} icon={<ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden />}>
              <Steps items={[
                <>Turn On <span className="font-medium text-ink">Receive Leads</span> And Save — The CRM Creates A Private Push URL For {i.label}.</>,
                <>Send The URL To Your {i.label} Account Manager (Or Paste It In The Portal’s CRM / Lead Push Settings, Where Available). Enquiries Can Be Sent As JSON Or Form Data.</>,
                <>The Status Changes To <span className="font-medium text-emerald-700">Receiving Leads</span> When The First Real Enquiry Arrives. Use <span className="font-medium text-ink">Test Mapping</span> With A Sample From The Portal To Check The Fields First.</>,
              ]} />
            </Section>
            <Section title="Push URL" icon={<Webhook className="h-4 w-4 text-brand-600" aria-hidden />}>
              {i.push_url ? (
                <div className="space-y-3">
                  <CopyField label="Push URL" value={i.push_url} secret hint="Anyone With This Address Can Send Leads — Share It Only With The Portal." />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="quiet" icon={<RotateCw className="h-4 w-4" aria-hidden />} onClick={() => setConfirmRotate(true)}>Generate New URL</Button>
                  </div>
                  <p className="text-[0.78rem] text-ink-soft">{i.last_event_at ? `Last Request ${timeAgo(i.last_event_at)}.` : 'No Request Received Yet.'} {i.last_success_at ? `Last Lead ${timeAgo(i.last_success_at)}.` : ''}</p>
                </div>
              ) : <p className="text-[0.8rem] text-ink-soft">Save Once To Create The Push URL.</p>}
            </Section>
            <FieldMapping channel={i.channel} value={v.field_map ?? {}} onChange={(fm) => set('field_map', fm)} mappable={all.mappable} />
          </>
        )}

        {isWebChannel(i.channel) && <FieldMapping channel={i.channel} value={v.field_map ?? {}} onChange={(fm) => set('field_map', fm)} mappable={all.mappable} />}

        {assignment}

        <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t border-stone-200/70 bg-white px-1 pb-1 pt-3 lg:border-t-0 lg:bg-transparent lg:bg-gradient-to-t lg:from-white lg:via-white/95 lg:to-white/0 lg:pt-4">
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button type="submit" loading={busy}>Save</Button>
        </div>
      </form>
      <ConfirmDialog open={confirmRotate} title={i.channel === 'google_ads' ? 'Generate A New Webhook URL And Key?' : 'Generate A New Push URL?'} message={`The Current Address Stops Working Immediately. ${i.channel === 'google_ads' ? 'Update Every Lead Form In Google Ads' : isWebChannel(i.channel) ? `Update ${WEB_DOMAIN[i.channel] ?? 'The Website'}` : `Send The New One To ${i.label}`} Straight Away.`} confirmLabel="Generate New"
        onCancel={() => setConfirmRotate(false)} onConfirm={async () => {
          setConfirmRotate(false);
          const r = await act.run(() => adminApi.post<IndexData>(`/integrations/${i.channel}/rotate`), i.channel === 'google_ads' ? 'New Webhook URL And Key Created.' : 'New Push URL Created.');
          if (r) onChange(r);
        }} />
    </Modal>
  );
}

const MAP_LABEL: Record<string, string> = {
  name: 'Name', first_name: 'First Name', last_name: 'Last Name', phone: 'Phone', country_code: 'Country Code', email: 'E-Mail', city: 'City', project: 'Project / Listing',
  message: 'Message', budget: 'Budget', budget_min: 'Minimum Budget', budget_max: 'Maximum Budget', property_type: 'Property Type', external_id: 'Portal Lead ID',
};

interface ParseResult { records: { fields: string[]; mapped: Record<string, string | number | null>; used: Record<string, string>; outcome: string; matched_by: string | null; lead_id: number | null; error: string | null }[] }

function FieldMapping({ channel, value, onChange, mappable }: { channel: Channel; value: Record<string, string>; onChange: (v: Record<string, string>) => void; mappable: string[] }) {
  const [sample, setSample] = useState('');
  const [result, setResult] = useState<ParseResult | null>(null);
  const m = useMutation();
  const test = async () => {
    const r = await m.run(() => adminApi.post<ParseResult>('/integrations/parse-test', { channel, payload: sample, field_map: value }));
    if (r) setResult(r);
  };
  const [showMap, setShowMap] = useState(Object.keys(value).length > 0);
  return (
    <Section title="Fields & Test Mapping" icon={<ArrowRightLeft className="h-4 w-4 text-brand-600" aria-hidden />}>
      <p className="text-[0.8rem] text-ink-muted">Common Field Names (Name, Mobile, Phone, Email, project_name, Remarks, lead_id…) Are Recognised Automatically. Paste A Sample From The Portal To See How It Is Read — Nothing Is Saved.</p>
      <Textarea label="Sample Request Body" rows={4} className="mt-3" value={sample} onChange={(e) => setSample(e.target.value)} placeholder='{"Name": "…", "Mobile": "…", "Project": "…"}  Or  name=…&mobile=…' />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="quiet" loading={m.busy} disabled={!sample.trim()} onClick={test}>Test Mapping</Button>
        <Button size="sm" variant="ghost" onClick={() => setShowMap((s) => !s)}>{showMap ? 'Hide Custom Field Names' : 'Set Custom Field Names'}</Button>
      </div>
      {result && (
        <div className="mt-3 space-y-2">
          {result.records.map((r, n) => (
            <div key={n} className="rounded-xl bg-white/80 p-3 text-[0.78rem] ring-1 ring-inset ring-stone-200/70">
              <p className="mb-1.5 font-semibold">
                {r.outcome === 'created' ? 'Would Create A New Lead' : r.outcome === 'duplicate' ? `Would Be Added To An Existing Lead (Same ${r.matched_by === 'email' ? 'E-Mail' : 'Phone'})` : r.outcome === 'skipped' ? 'Already Received' : `Would Fail: ${r.error}`}
              </p>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                {Object.entries(r.mapped).filter(([, x]) => x !== null && x !== '').map(([k, x]) => (
                  <div key={k} className="min-w-0"><dt className="text-ink-soft">{MAP_LABEL[k] ?? k}{r.used[k === 'project' ? 'project' : k] ? <span className="text-ink-soft/70"> ← {r.used[k === 'project' ? 'project' : k]}</span> : null}</dt><dd className="truncate font-medium">{String(x)}</dd></div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      )}
      {showMap && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {mappable.filter((k) => ['name', 'phone', 'email', 'city', 'project', 'message', 'budget', 'external_id'].includes(k)).map((k) => (
            <Input key={k} label={`${MAP_LABEL[k]} Field`} value={value[k] ?? ''} placeholder="Automatic" onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
          ))}
        </div>
      )}
    </Section>
  );
}

// ------------------------------------------------------------------ lead inbox
interface InboxRow {
  id: number; channel: Channel; channel_label: string; via: string; status: 'created' | 'duplicate' | 'failed' | 'ignored'; lead_id: number | null; lead_name: string | null; assigned_name: string | null;
  matched_by: string | null; name: string | null; phone: string | null; email: string | null; project_hint: string | null; message: string | null; detail: string | null; error: string | null; received_at: string;
}
const OUTCOME: Record<InboxRow['status'], { label: string; cls: string }> = {
  created: { label: 'New Lead', cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  duplicate: { label: 'Added To Existing', cls: 'bg-sky-50 text-sky-800 ring-sky-200' },
  failed: { label: 'Failed', cls: 'bg-red-50 text-red-800 ring-red-200' },
  ignored: { label: 'Ignored', cls: 'bg-stone-100 text-stone-700 ring-stone-200' },
};
const CHANNEL_OPTS = [
  { value: 'facebook', label: 'Facebook Lead Ads' }, { value: 'instagram', label: 'Instagram Lead Ads' }, { value: 'whatsapp', label: 'WhatsApp Business' },
  { value: 'google_ads', label: 'Google Ads Lead Forms' }, { value: 'linkedin', label: 'LinkedIn Lead Gen Forms' }, { value: 'opv', label: 'OPV Website' }, { value: 'opvairealtytech', label: 'OPV AI Realty Tech' }, { value: 'aarnainfra', label: 'Aarna Infra Website' },
  { value: '99acres', label: '99acres' }, { value: 'magicbricks', label: 'MagicBricks' }, { value: 'housing', label: 'Housing.com' }, { value: 'nobroker', label: 'NoBroker' }, { value: 'squareyards', label: 'Square Yards' }, { value: 'justdial', label: 'Justdial' },
];
const VIA: Record<string, string> = { webhook: 'Live', pull: 'Scheduled Sync', import: 'File Import', test: 'Test Data' };

function LeadInbox() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const f = { channel: params.get('channel') ?? '', status: params.get('status') ?? '', q: params.get('q') ?? '' };
  const setF = (k: string, val: string) => {
    const p = new URLSearchParams(params);
    if (val) p.set(k, val);
    else p.delete(k);
    setParams(p, { replace: true });
    setPage(1);
  };
  const { data, error, loading, reload } = useAdminQuery<Paged<InboxRow> & { counts: Record<string, number> }>(`/lead-inbox${qs({ ...f, page, perPage: 25 })}`);
  const [view, setView] = useState<number | null>(null);
  const columns: Column<InboxRow>[] = [
    { key: 'when', header: 'Received', render: (r) => <span className="whitespace-nowrap" title={formatDateTime(r.received_at)}>{timeAgo(r.received_at)}</span> },
    { key: 'ch', header: 'Channel', render: (r) => <span className="flex items-center gap-2 whitespace-nowrap"><Mono channel={r.channel} size="md" /><span><span className="block font-medium">{r.channel_label}</span><span className="block text-[0.72rem] text-ink-soft">{VIA[r.via] ?? r.via}</span></span></span> },
    { key: 'who', header: 'Enquiry', render: (r) => <span className="block min-w-[11rem]"><span className="block font-medium">{r.name ?? '—'}</span><span className="block text-[0.75rem] text-ink-soft">{r.phone ? displayPhone(r.phone) : 'No Phone'}{r.email ? ` · ${r.email}` : ''}</span></span> },
    { key: 'what', header: 'Project / Form', render: (r) => <span className="block max-w-[16rem] truncate text-ink-muted" title={[r.project_hint, r.detail].filter(Boolean).join(' · ')}>{r.project_hint ?? r.detail ?? '—'}</span> },
    { key: 'out', header: 'Outcome', render: (r) => <span className="block"><span className={cn('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[0.72rem] font-semibold ring-1 ring-inset', OUTCOME[r.status].cls)}>{OUTCOME[r.status].label}</span>{r.error && <span className="mt-0.5 block max-w-[14rem] truncate text-[0.72rem] text-red-700" title={r.error}>{r.error}</span>}</span> },
    { key: 'lead', header: 'Lead', render: (r) => (r.lead_id && r.lead_name ? <Link to={`/admin/leads/${r.lead_id}`} className="font-medium text-brand-700 hover:underline">{r.lead_name}</Link> : <span className="text-ink-soft">—</span>) },
    { key: 'act', header: '', className: 'text-right', render: (r) => <Button size="sm" variant="ghost" onClick={() => setView(r.id)}>Details</Button> },
  ];
  const c = data?.counts ?? {};
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:gap-2.5 lg:gap-3 lg:grid-cols-4">
        <StatCard label="Received (30 Days)" value={(c.created ?? 0) + (c.duplicate ?? 0) + (c.failed ?? 0) + (c.ignored ?? 0)} icon={<Inbox className="h-4 w-4" aria-hidden />} />
        <StatCard label="New Leads" value={c.created ?? 0} icon={<Sparkles className="h-4 w-4" aria-hidden />} />
        <StatCard label="Added To Existing Leads" value={c.duplicate ?? 0} hint="Duplicates Prevented" icon={<ArrowRightLeft className="h-4 w-4" aria-hidden />} />
        <StatCard label="Failed" value={c.failed ?? 0} tone={c.failed ? 'alert' : undefined} icon={<AlertTriangle className="h-4 w-4" aria-hidden />} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={f.q} onChange={(x) => setF('q', x)} placeholder="Search Name, Phone, E-Mail…" />
        <FilterSelect label="Channel" value={f.channel} onChange={(x) => setF('channel', x)} options={CHANNEL_OPTS} allLabel="All Channels" />
        <FilterSelect label="Outcome" value={f.status} onChange={(x) => setF('status', x)} options={(Object.keys(OUTCOME) as InboxRow['status'][]).map((k) => ({ value: k, label: OUTCOME[k].label }))} allLabel="All Outcomes" />
        <Button size="sm" variant="ghost" icon={<RefreshCw className="h-4 w-4" aria-hidden />} onClick={reload}>Refresh</Button>
      </div>
      <DataTable caption="Enquiries Received From Integrations" columns={columns} rows={data?.items} loading={loading} error={error} onRetry={reload} rowKey={(r) => r.id}
        empty={<EmptyState title={f.channel || f.status || f.q ? 'No Enquiries Match These Filters' : 'No Enquiries Received Yet'} message={f.channel || f.status || f.q ? 'Clear The Filters To See Everything.' : 'Every Enquiry From A Connected Channel Or File Import Is Listed Here With Its Outcome.'} icon={<Inbox className="h-6 w-6" aria-hidden />} />} />
      {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={setPage} />}
      {view && <InboxDetail id={view} canRetry={can('integrations.manage')} onClose={() => setView(null)} onRetried={() => { setView(null); reload(); }} />}
    </div>
  );
}

function InboxDetail({ id, canRetry, onClose, onRetried }: { id: number; canRetry: boolean; onClose: () => void; onRetried: () => void }) {
  const { data, error } = useAdminQuery<InboxRow & { payload: unknown; external_id: string | null }>(`/lead-inbox/${id}`);
  const m = useMutation();
  return (
    <Modal open onClose={onClose} title={`Enquiry #${id}`} description={data ? `${data.channel_label} · ${formatDateTime(data.received_at)}` : undefined} size="lg">
      {error && <ErrorState message={error.message} />}
      {data && (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Fact label="Outcome">{OUTCOME[data.status].label}{data.matched_by ? ` (Same ${data.matched_by.includes('email') ? 'E-Mail' : 'Phone'})` : ''}</Fact>
            <Fact label="Name">{data.name ?? '—'}</Fact>
            <Fact label="Phone">{data.phone ? displayPhone(data.phone) : '—'}</Fact>
            <Fact label="E-Mail">{data.email ?? '—'}</Fact>
            <Fact label="Project">{data.project_hint ?? '—'}</Fact>
            <Fact label="Provider ID">{data.external_id ?? '—'}</Fact>
          </dl>
          {data.detail && <p className="text-[0.82rem] text-ink-muted">{data.detail}</p>}
          {data.message && <p className="whitespace-pre-wrap rounded-xl bg-white/70 p-3 text-[0.82rem] ring-1 ring-inset ring-stone-200/70">{data.message}</p>}
          {data.error && <p className="rounded-xl bg-red-50 p-3 text-[0.82rem] text-red-800 ring-1 ring-inset ring-red-100">{data.error}</p>}
          <div>
            <p className="mb-1 text-[0.8rem] font-medium">Data Received</p>
            <pre className="max-h-72 overflow-auto rounded-xl bg-stone-900 p-3 text-[0.74rem] leading-relaxed text-stone-100">{JSON.stringify(data.payload, null, 2)}</pre>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {data.lead_id && <Link to={`/admin/leads/${data.lead_id}`} className="inline-flex h-9 items-center rounded-plate px-3 text-sm font-medium text-brand-700 hover:bg-brand-50">Open Lead</Link>}
            {canRetry && data.status === 'failed' && <Button loading={m.busy} icon={<RotateCw className="h-4 w-4" aria-hidden />} onClick={async () => (await m.run(() => adminApi.post(`/lead-inbox/${id}/retry`), 'Enquiry Processed.')) && onRetried()}>Retry</Button>}
          </div>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ import
interface ImportResult { dry_run: boolean; header: string[]; used: Record<string, string>; summary: { total: number; created: number; duplicate: number; failed: number; skipped: number }; preview: { row: number; name: string | null; phone: string | null; email: string | null; project: string | null; outcome: string; error: string | null; lead_id: number | null }[] }

function ImportLeads() {
  const [channel, setChannel] = useState('99acres');
  const [csv, setCsv] = useState('');
  const [file, setFile] = useState('');
  const [map, setMap] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ImportResult | null>(null);
  const toast = useToast();
  const m = useMutation();
  const run = async (dry: boolean) => {
    const r = await m.run(() => adminApi.post<ImportResult>('/integrations/import', { channel, csv, field_map: map, dry_run: dry }));
    if (r) {
      setResult(r);
      if (!dry) toast(`Imported: ${r.summary.created} New, ${r.summary.duplicate} Added To Existing, ${r.summary.failed} Failed, ${r.summary.skipped} Already Imported.`);
    }
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 900_000) return toast('The File Is Too Large. Split It Into Files Under 900 KB (About 2,000 Leads).', 'error');
    if (!/\.(csv|txt)$/i.test(f.name)) return toast('Choose A CSV File. In Excel: File › Save As › CSV.', 'error');
    f.text().then((t) => {
      setCsv(t);
      setFile(f.name);
      setResult(null);
      setMap({});
    });
  };
  useEffect(() => {
    if (csv) void run(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [csv, channel]);
  const headerOpts = useMemo(() => (result?.header ?? []).map((h) => ({ value: h, label: h })), [result]);
  return (
    <div className="grid gap-4 xl:grid-cols-[22rem_1fr]">
      <Panel title="Import From A Portal Or Ad Export" subtitle="CSV Files Of Up To 2,000 Leads">
        <div className="space-y-3">
          <Select label="Leads Came From" value={channel} onChange={(e) => setChannel(e.target.value)} options={CHANNEL_OPTS} />
          <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-brand-200 bg-white/60 px-4 py-6 text-center transition-colors hover:border-brand-400 hover:bg-white">
            <FileUp className="h-6 w-6 text-brand-600" aria-hidden />
            <span className="text-[0.84rem] font-semibold">{file || 'Choose A CSV File'}</span>
            <span className="text-[0.75rem] text-ink-soft">Download Your Leads From The Portal Dashboard; Save Excel Files As CSV.</span>
            <input type="file" accept=".csv,text/csv,.txt" className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
          </label>
          {result && (
            <div className="space-y-2">
              <p className="text-[0.8rem] font-medium">Columns Used</p>
              {(['name', 'phone', 'email', 'project', 'message', 'external_id'] as const).map((k) => (
                <Select key={k} label={MAP_LABEL[k]} value={map[k] ?? result.used[k] ?? ''} placeholder="Not In This File"
                  options={headerOpts.length ? headerOpts : []} onChange={(e) => setMap((s) => ({ ...s, [k]: e.target.value }))} />
              ))}
              <Button size="sm" variant="ghost" onClick={() => run(true)} loading={m.busy}>Update Preview</Button>
            </div>
          )}
        </div>
      </Panel>
      <Panel title={result ? (result.dry_run ? 'Preview — Nothing Saved Yet' : 'Import Finished') : 'Preview'} subtitle={result ? `${result.summary.total} Rows In ${file}` : 'Choose A File To See What Will Happen'}>
        {!result ? (
          <EmptyState title="No File Chosen" message="Each Row Is Checked Against Existing Leads And Customers Before Anything Is Saved." icon={<FileUp className="h-6 w-6" aria-hidden />} />
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {([['New Leads', result.summary.created, 'text-emerald-700'], ['Added To Existing', result.summary.duplicate, 'text-sky-700'], ['Already Imported', result.summary.skipped, 'text-ink-muted'], ['Can’t Import', result.summary.failed, 'text-red-700']] as const).map(([k, n, cls]) => (
                <div key={k} className="rounded-xl bg-white/70 px-3 py-2 ring-1 ring-inset ring-stone-200/70"><p className="text-[0.72rem] text-ink-soft">{k}</p><p className={cn('font-display text-xl font-semibold tabular-nums', cls)}>{n}</p></div>
              ))}
            </div>
            <div className="overflow-x-auto rounded-xl ring-1 ring-inset ring-stone-200/70">
              <table className="w-full min-w-[560px] text-left text-[0.8rem]">
                <thead className="bg-white/60 text-[0.7rem] tracking-[0.01em] text-ink-soft"><tr><th className="px-3 py-2">Row</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Project</th><th className="px-3 py-2">Outcome</th></tr></thead>
                <tbody className="divide-y divide-stone-200/60">
                  {result.preview.map((p) => (
                    <tr key={p.row}>
                      <td className="px-3 py-1.5 tabular-nums text-ink-soft">{p.row}</td>
                      <td className="px-3 py-1.5">{p.name ?? '—'}</td>
                      <td className="px-3 py-1.5">{p.phone ?? '—'}</td>
                      <td className="max-w-[12rem] truncate px-3 py-1.5 text-ink-muted">{p.project ?? '—'}</td>
                      <td className="px-3 py-1.5">{p.outcome === 'failed' ? <span className="text-red-700">{p.error}</span> : p.outcome === 'created' ? 'New Lead' : p.outcome === 'duplicate' ? 'Added To Existing Lead' : 'Already Imported'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {result.dry_run && result.summary.created + result.summary.duplicate > 0 && (
              <div className="flex justify-end"><Button loading={m.busy} icon={<FileUp className="h-4 w-4" aria-hidden />} onClick={() => run(false)}>Import {result.summary.created + result.summary.duplicate} Leads</Button></div>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
