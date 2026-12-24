import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Copy, ExternalLink, Plus, RefreshCw, Trash2, Users } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { DateCell, Main, Muted, Status } from '../crm/cells';
import { useOptions } from '../crm/options';
import { label, opts } from '../crm/labels';
import { ModuleTabs, PageHeader, Panel, type Column } from '../ui/kit';
import { DialogActions, useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Skeleton';
import { cn } from '@/lib/cn';
import { Link, useSearchParams } from '@/lib/router';
import { useToast } from '@/context/ToastContext';
import { CHANNEL, type CampaignChannel } from './CampaignsPage';

// ------------------------------------------------------------------ shared bits
const FIELD_OPTS = [
  ['name', 'Full Name'], ['first_name', 'First Name'], ['phone', 'Phone'], ['email', 'E-Mail'], ['city', 'City'],
  ['project', 'Project'], ['stage', 'Stage'], ['owner', 'Assigned Executive'], ['company', 'Company Name'],
].map(([value, l]) => ({ value, label: l }));
const LEAD_CHANNELS = [['manual', 'Added By Staff'], ['facebook', 'Facebook Lead Ads'], ['instagram', 'Instagram Lead Ads'], ['whatsapp', 'WhatsApp Business'], ['99acres', '99acres'], ['magicbricks', 'MagicBricks'], ['housing', 'Housing.com'], ['nobroker', 'NoBroker'], ['squareyards', 'Square Yards'], ['justdial', 'Justdial'], ['opv', 'OPV Website'], ['opvairealtytech', 'OPV AI Realty Tech'], ['aarnainfra', 'Aarna Infra Website'], ['google_ads', 'Google Ads'], ['linkedin', 'LinkedIn Lead Gen']];
const CHANNEL_OPTS = (Object.keys(CHANNEL) as CampaignChannel[]).map((k) => ({ value: k, label: CHANNEL[k].label }));
const asArr = (v: unknown): any[] => (Array.isArray(v) ? v : typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return []; } })() : []);
const asObj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return {}; } })() : {});

/** Toggle chips for picking several values. */
function Chips({ label: text, options, value, onChange, hint }: { label: string; options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; hint?: string }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-[0.8rem] font-medium text-ink">{text}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = value.includes(o.value);
          return (
            <button key={o.value} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])}
              className={cn('rounded-full px-2.5 py-1 text-[0.76rem] font-medium ring-1 ring-inset transition', on ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white/70 text-ink-muted ring-stone-200 hover:ring-brand-200')}>
              {o.label}
            </button>
          );
        })}
        {!options.length && <span className="text-xs text-ink-soft">None Set Up Yet.</span>}
      </div>
      {hint && <p className="mt-1 text-xs text-ink-soft">{hint}</p>}
    </fieldset>
  );
}

function FieldButtons({ onInsert }: { onInsert: (token: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-ink-soft">Insert:</span>
      {FIELD_OPTS.map((f) => (
        <button key={f.value} type="button" onClick={() => onInsert(`{{${f.value}}}`)} className="rounded-full bg-white/70 px-2 py-0.5 text-[0.72rem] text-ink-muted ring-1 ring-inset ring-stone-200 hover:text-brand-700 hover:ring-brand-200">{f.label}</button>
      ))}
    </div>
  );
}

function CopyField({ label: text, value, hint }: { label: string; value: string; hint?: string }) {
  const toast = useToast();
  return (
    <div>
      <p className="mb-1 text-[0.8rem] font-medium">{text}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-plate bg-white/70 px-2.5 py-1.5 text-[0.78rem] ring-1 ring-inset ring-stone-200">{value}</code>
        <Button size="sm" variant="ghost" icon={<Copy className="h-4 w-4" aria-hidden />} onClick={() => { void navigator.clipboard?.writeText(value); toast('Copied.', 'success'); }}>Copy</Button>
      </div>
      {hint && <p className="mt-1 text-xs text-ink-soft">{hint}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ templates
interface Template { id: number; channel: CampaignChannel; name: string; subject: string | null; body: string | null; provider_ref: string | null; language: string | null; variables: unknown; dlt_template_id: string | null; voice_settings: unknown; is_active: number; campaigns: number; created_at: string }
interface WaTemplate { name: string; language: string; category: string; body: string; params: number }

function TemplateDialog({ row, open, onClose, onSaved }: { row: Template | null; open: boolean; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(() => ({
    channel: (row?.channel ?? 'email') as CampaignChannel, name: row?.name ?? '', subject: row?.subject ?? '', body: row?.body ?? '', provider_ref: row?.provider_ref ?? '',
    language: row?.language ?? 'en', dlt_template_id: row?.dlt_template_id ?? '', is_active: row ? !!Number(row.is_active) : true,
  }));
  const [vars, setVars] = useState<string[]>(() => (row && row.channel !== 'sms' ? asArr(row.variables).map(String) : []));
  const [smsVars, setSmsVars] = useState<{ var: string; field: string }[]>(() => (row?.channel === 'sms' ? asArr(row.variables) : []));
  const [voice, setVoice] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(asObj(row?.voice_settings)).map(([k, x]) => [k, String(x)])));
  const [wa, setWa] = useState<{ items: WaTemplate[] | null; error: string | null; busy: boolean }>({ items: null, error: null, busy: false });
  const { errors, busy, save } = useSave();
  const set = (k: keyof typeof v, x: unknown) => setV((s) => ({ ...s, [k]: x }));
  const ch = v.channel;
  const loadWa = async () => {
    setWa((s) => ({ ...s, busy: true, error: null }));
    try {
      const r = await adminApi.get<{ items: WaTemplate[] }>('/campaign-setup/whatsapp-templates');
      setWa({ items: r.items, error: null, busy: false });
    } catch (e) {
      setWa({ items: null, error: (e as Error).message, busy: false });
    }
  };
  const pickWa = (name: string) => {
    const t = wa.items?.find((x) => `${x.name}|${x.language}` === name);
    if (!t) return;
    setV((s) => ({ ...s, provider_ref: t.name, language: t.language, body: t.body, name: s.name || t.name.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) }));
    setVars((cur) => Array.from({ length: t.params }, (_, i) => cur[i] ?? (i === 0 ? 'first_name' : 'project')));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { channel: ch, name: v.name, is_active: v.is_active, body: v.body || null };
    if (ch === 'email') Object.assign(body, { subject: v.subject, variables: [] });
    if (ch === 'whatsapp') Object.assign(body, { provider_ref: v.provider_ref, language: v.language || 'en', variables: vars });
    if (ch === 'sms') Object.assign(body, { provider_ref: v.provider_ref, dlt_template_id: v.dlt_template_id || null, variables: smsVars.filter((x) => x.var) });
    if (ch === 'voice') Object.assign(body, { provider_ref: v.provider_ref || null, variables: [], voice_settings: { first_sentence: voice.first_sentence || undefined, voice: voice.voice || undefined, language: voice.language || undefined, max_minutes: voice.max_minutes || undefined } });
    const ok = await save(() => (row ? adminApi.put(`/campaign-templates/${row.id}`, body) : adminApi.post('/campaign-templates', body)), row ? 'Template Saved.' : 'Template Created.');
    if (ok) onSaved();
  };
  const insert = (token: string) => set('body', `${v.body}${v.body && !v.body.endsWith(' ') ? ' ' : ''}${token}`);
  return (
    <Modal open={open} onClose={onClose} title={row ? 'Edit Template' : 'New Template'} description="Personalise With Lead Details: {{first_name}}, {{project}}, {{owner}} And More." size="xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
          <Select label="Channel" options={CHANNEL_OPTS} value={ch} onChange={(e) => set('channel', e.target.value)} disabled={!!row && Number(row.campaigns) > 0} error={errors.channel} />
          <Input label="Template Name" required value={v.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder="e.g. Site Visit Invite" />
        </div>
        {ch === 'email' && (
          <>
            <Input label="Subject" required value={v.subject} onChange={(e) => set('subject', e.target.value)} error={errors.subject} placeholder="e.g. {{first_name}}, Plots At {{project}} Are Now Open" />
            <Textarea label="Message" required rows={10} value={v.body} onChange={(e) => set('body', e.target.value)} error={errors.body} hint="Plain Text. Leave A Blank Line Between Paragraphs. Links Are Tracked, And An Unsubscribe Link Is Added Automatically." />
            <FieldButtons onInsert={insert} />
          </>
        )}
        {ch === 'whatsapp' && (
          <>
            <p className="rounded-plate bg-white/70 px-3 py-2 text-[0.8rem] text-ink-muted ring-1 ring-inset ring-stone-200">
              WhatsApp Only Allows Templates Approved By Meta For Messages You Start. Create Them In WhatsApp Manager, Then Pick One Here.
            </p>
            <div className="flex flex-wrap items-end gap-2">
              {wa.items ? (
                <Select className="min-w-[16rem] flex-1" label="Approved Templates" placeholder={wa.items.length ? 'Choose…' : 'No Approved Templates'} options={wa.items.map((t) => ({ value: `${t.name}|${t.language}`, label: `${t.name} (${t.language}, ${label(t.category.toLowerCase())})` }))} value={v.provider_ref ? `${v.provider_ref}|${v.language}` : ''} onChange={(e) => pickWa(e.target.value)} />
              ) : (
                <Button type="button" variant="outline" size="sm" icon={<RefreshCw className="h-4 w-4" aria-hidden />} loading={wa.busy} onClick={loadWa}>Load Approved Templates</Button>
              )}
              {wa.error && <p className="text-sm text-red-700">{wa.error}</p>}
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
              <Input label="Template Name (As In WhatsApp Manager)" required value={v.provider_ref} onChange={(e) => set('provider_ref', e.target.value.trim())} error={errors.provider_ref} placeholder="site_visit_invite" />
              <Input label="Language" value={v.language} onChange={(e) => set('language', e.target.value.trim())} placeholder="en" hint="e.g. en, en_US, hi" />
            </div>
            {v.body && <div><p className="mb-1 text-[0.8rem] font-medium">Approved Text</p><p className="whitespace-pre-wrap rounded-plate bg-emerald-50/60 p-3 text-sm ring-1 ring-inset ring-emerald-100">{v.body}</p></div>}
            <div>
              <p className="mb-1 text-[0.8rem] font-medium">Fill The Placeholders With</p>
              <div className="space-y-2">
                {vars.map((x, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-12 shrink-0 text-sm tabular-nums text-ink-soft">{`{{${i + 1}}}`}</span>
                    <Select hideLabel label={`Placeholder ${i + 1}`} className="flex-1" options={FIELD_OPTS} value={x} onChange={(e) => setVars((s) => s.map((y, j) => (j === i ? e.target.value : y)))} />
                    <Button type="button" size="sm" variant="ghost" aria-label="Remove" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setVars((s) => s.filter((_, j) => j !== i))} />
                  </div>
                ))}
                {vars.length < 10 && <Button type="button" size="sm" variant="ghost" icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setVars((s) => [...s, 'first_name'])}>Add Placeholder</Button>}
                {errors.variables && <p className="text-sm text-red-700">{errors.variables}</p>}
              </div>
            </div>
          </>
        )}
        {ch === 'sms' && (
          <>
            <p className="rounded-plate bg-white/70 px-3 py-2 text-[0.8rem] text-ink-muted ring-1 ring-inset ring-stone-200">
              In India Every Bulk SMS Must Use A DLT-Approved Template. Add It In MSG91 › SMS › Templates (With Its DLT Template ID), Then Copy MSG91’s Template ID Here.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input label="MSG91 Template ID" required value={v.provider_ref} onChange={(e) => set('provider_ref', e.target.value.trim())} error={errors.provider_ref} placeholder="64f1c2…" />
              <Input label="DLT Template ID" value={v.dlt_template_id} onChange={(e) => set('dlt_template_id', e.target.value.trim())} error={errors.dlt_template_id} hint="Optional, For Your Reference." inputMode="numeric" />
            </div>
            <Textarea label="Approved Text (For Reference)" rows={3} value={v.body} onChange={(e) => set('body', e.target.value)} hint="Paste The Approved Wording So Your Team Knows What Goes Out. MSG91 Sends Its Own Copy." />
            <div>
              <p className="mb-1 text-[0.8rem] font-medium">Variables</p>
              <div className="space-y-2">
                {smsVars.map((x, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input hideLabel label="MSG91 Variable" className="w-32" value={x.var} placeholder={`var${i + 1}`} onChange={(e) => setSmsVars((s) => s.map((y, j) => (j === i ? { ...y, var: e.target.value.trim() } : y)))} />
                    <span className="text-ink-soft">=</span>
                    <Select hideLabel label="CRM Field" className="flex-1" options={FIELD_OPTS} value={x.field} onChange={(e) => setSmsVars((s) => s.map((y, j) => (j === i ? { ...y, field: e.target.value } : y)))} />
                    <Button type="button" size="sm" variant="ghost" aria-label="Remove" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setSmsVars((s) => s.filter((_, j) => j !== i))} />
                  </div>
                ))}
                {smsVars.length < 10 && <Button type="button" size="sm" variant="ghost" icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setSmsVars((s) => [...s, { var: `var${s.length + 1}`, field: 'first_name' }])}>Add Variable</Button>}
                <p className="text-xs text-ink-soft">Each Value Is Cut To 30 Characters, As DLT Requires.</p>
                {errors.variables && <p className="text-sm text-red-700">{errors.variables}</p>}
              </div>
            </div>
          </>
        )}
        {ch === 'voice' && (
          <>
            <Textarea label="Instructions For The AI Caller" rows={9} value={v.body} onChange={(e) => set('body', e.target.value)} error={errors.body}
              hint="Who It Is, Why It Is Calling And What To Find Out. e.g. “You Are Priya From {{company}}. {{first_name}} Enquired About {{project}}. Ask If They Would Like A Site Visit This Weekend And Which Day Suits Them…”" />
            <FieldButtons onInsert={insert} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Input label="Opening Line" value={voice.first_sentence ?? ''} onChange={(e) => setVoice((s) => ({ ...s, first_sentence: e.target.value }))} placeholder="Hello {{first_name}}, This Is Priya From {{company}}." />
              <Input label="Bland Pathway ID" value={v.provider_ref} onChange={(e) => set('provider_ref', e.target.value.trim())} hint="Optional. Uses A Conversational Pathway Built In Bland Instead Of The Instructions." />
              <Input label="Voice" value={voice.voice ?? ''} onChange={(e) => setVoice((s) => ({ ...s, voice: e.target.value }))} hint="Optional. A Bland Voice Name; Blank Uses Your Default." />
              <div className="grid grid-cols-2 gap-3">
                <Input label="Language" value={voice.language ?? ''} onChange={(e) => setVoice((s) => ({ ...s, language: e.target.value }))} placeholder="en-IN" />
                <Input label="Longest Call (Min)" type="number" min={1} max={30} value={voice.max_minutes ?? ''} onChange={(e) => setVoice((s) => ({ ...s, max_minutes: e.target.value }))} placeholder="5" />
              </div>
            </div>
          </>
        )}
        <label className="flex cursor-pointer items-center gap-2 text-[0.84rem] font-medium"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={v.is_active} onChange={(e) => set('is_active', e.target.checked)} /> Active (Available For New Campaigns)</label>
        <DialogActions onCancel={onClose} busy={busy} label={row ? 'Save Template' : 'Create Template'} />
      </form>
    </Modal>
  );
}

function TemplatesTab() {
  const { can } = useAuth();
  const [edit, setEdit] = useState<{ row: Template | null } | null>(null);
  const [tick, setTick] = useState(0);
  const columns = useMemo<Column<Template>[]>(() => [
    { key: 'name', header: 'Template', render: (t) => <Main title={t.name} sub={t.channel === 'email' ? t.subject : t.provider_ref} /> },
    { key: 'channel', header: 'Channel', render: (t) => <span className="inline-flex items-center gap-1.5 text-sm">{CHANNEL[t.channel].icon}{CHANNEL[t.channel].label}</span> },
    { key: 'used', header: 'Campaigns', render: (t) => <span className="tabular-nums">{t.campaigns}</span> },
    { key: 'active', header: 'Status', render: (t) => <Status value={Number(t.is_active) ? 'active' : 'on_hold'} /> },
    { key: 'created', header: 'Created', render: (t) => <DateCell v={t.created_at} /> },
  ], []);
  return (
    <>
      <ResourcePage<Template>
        key={tick}
        embedded
        resource="campaign-templates"
        title="Templates"
        singular="template"
        perms={{ create: 'campaigns.manage', edit: 'campaigns.manage', delete: 'campaigns.manage', export: 'campaigns.view' }}
        columns={columns}
        fields={[]}
        onCreate={can('campaigns.manage') ? () => setEdit({ row: null }) : undefined}
        onEdit={(t) => setEdit({ row: t })}
        searchPlaceholder="Template Name, Subject Or Provider Name"
        filters={[{ key: 'channel', label: 'Channel', options: CHANNEL_OPTS, allLabel: 'Every Channel' }]}
        sorts={[['newest', 'Newest First'], ['name', 'Name A–Z']]}
        emptyText="templates"
      />
      {edit && <TemplateDialog key={edit.row?.id ?? 'new'} row={edit.row} open onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setTick((t) => t + 1); }} />}
    </>
  );
}

// ------------------------------------------------------------------ audiences
interface Audience { id: number; name: string; description: string | null; base: 'leads' | 'customers'; filters: unknown; campaigns: number; created_at: string }
interface Preview { total: number; with_phone: number; with_email: number; opted_out: number; sample: { id: number; name: string; phone: string | null; email: string | null; city: string | null; stage: string | null; project: string | null }[] }
type F = Record<string, any>;

function AudienceDialog({ row, open, onClose, onSaved }: { row: Audience | null; open: boolean; onClose: () => void; onSaved: () => void }) {
  const o = useOptions();
  const [v, setV] = useState({ name: row?.name ?? '', description: row?.description ?? '', base: row?.base ?? 'leads' });
  const [f, setF] = useState<F>(() => asObj(row?.filters));
  const [cities, setCities] = useState(() => (asArr(asObj(row?.filters).cities) as string[]).join(', '));
  const [utm, setUtm] = useState(() => (asArr(asObj(row?.filters).utm_campaigns) as string[]).join(', '));
  const [preview, setPreview] = useState<Preview | null>(null);
  const { errors, busy, save } = useSave();
  const ids = (k: string) => asArr(f[k]).map(String);
  const setIds = (k: string) => (x: string[]) => setF((s) => ({ ...s, [k]: x.map(Number) }));
  const filters = useMemo(() => {
    const out: F = { ...f, cities: cities.split(',').map((c) => c.trim()).filter(Boolean), utm_campaigns: utm.split(',').map((c) => c.trim()).filter(Boolean) };
    if (v.base === 'customers') for (const k of ['stage_ids', 'outcome', 'source_ids', 'owner_ids', 'channels', 'utm_campaigns', 'partner', 'not_contacted_days']) delete out[k];
    else delete out.booking_status;
    return out;
  }, [f, cities, utm, v.base]);
  const key = JSON.stringify([v.base, filters]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      adminApi.post<Preview>('/campaign-audiences/preview', { base: v.base, filters }).then(setPreview, () => setPreview(null));
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = { ...v, description: v.description || null, filters };
    if (await save(() => (row ? adminApi.put(`/campaign-audiences/${row.id}`, body) : adminApi.post('/campaign-audiences', body)), row ? 'Audience Saved.' : 'Audience Created.')) onSaved();
  };
  const idOpts = (list: { id: number; name: string }[]) => list.map((x) => ({ value: String(x.id), label: x.name }));
  return (
    <Modal open={open} onClose={onClose} title={row ? 'Edit Audience' : 'New Audience'} description="A Saved Filter. It Is Re-Checked Each Time A Campaign Starts, So New Leads Who Match Are Included." size="xl">
      <form onSubmit={submit} className="grid gap-5 lg:grid-cols-[1fr_18rem]">
        <div className="min-w-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
            <Input label="Audience Name" required value={v.name} onChange={(e) => setV((s) => ({ ...s, name: e.target.value }))} error={errors.name} placeholder="e.g. Hot Leads — Shamshabad" />
            <Select label="People" options={[{ value: 'leads', label: 'Leads' }, { value: 'customers', label: 'Customers' }]} value={v.base} onChange={(e) => setV((s) => ({ ...s, base: e.target.value as 'leads' | 'customers' }))} />
          </div>
          <Input label="Description" value={v.description} onChange={(e) => setV((s) => ({ ...s, description: e.target.value }))} />
          {v.base === 'leads' ? (
            <>
              <Chips label="Outcome" options={[{ value: 'open', label: 'Open' }, { value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }]} value={asArr(f.outcome)} onChange={(x) => setF((s) => ({ ...s, outcome: x }))} />
              <Chips label="Stages" options={idOpts(o.stages)} value={ids('stage_ids')} onChange={setIds('stage_ids')} />
              <Chips label="Projects" options={idOpts(o.projects)} value={ids('project_ids')} onChange={setIds('project_ids')} />
              <Chips label="Lead Sources" options={idOpts(o.sources)} value={ids('source_ids')} onChange={setIds('source_ids')} />
              <Chips label="Received Via" options={LEAD_CHANNELS.map(([value, l]) => ({ value, label: l }))} value={asArr(f.channels)} onChange={(x) => setF((s) => ({ ...s, channels: x }))} />
              <Chips label="Assigned To" options={idOpts(o.users)} value={ids('owner_ids')} onChange={setIds('owner_ids')} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="Ad Campaigns (UTM)" value={utm} onChange={(e) => setUtm(e.target.value)} hint="Comma-Separated, Exactly As In Lead Details." />
                <Input label="No Activity For (Days)" type="number" min={1} max={365} value={f.not_contacted_days ?? ''} onChange={(e) => setF((s) => ({ ...s, not_contacted_days: e.target.value ? Number(e.target.value) : undefined }))} />
                <Select label="Channel Partner" options={[{ value: '', label: 'Any Lead' }, { value: 'any', label: 'Only Partner Leads' }, { value: 'none', label: 'Only Direct Leads' }]} value={f.partner ?? ''} onChange={(e) => setF((s) => ({ ...s, partner: e.target.value || undefined }))} />
              </div>
            </>
          ) : (
            <>
              <Chips label="Bought In Project" options={idOpts(o.projects)} value={ids('project_ids')} onChange={setIds('project_ids')} />
              <Chips label="Booking Stage" options={opts(['booked', 'agreement_signed', 'registered'])} value={asArr(f.booking_status)} onChange={(x) => setF((s) => ({ ...s, booking_status: x }))} />
            </>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <Input label="Cities" value={cities} onChange={(e) => setCities(e.target.value)} hint="Comma-Separated." />
            <Input label="Added From" type="date" value={f.created_from ?? ''} onChange={(e) => setF((s) => ({ ...s, created_from: e.target.value || undefined }))} />
            <Input label="Added To" type="date" value={f.created_to ?? ''} onChange={(e) => setF((s) => ({ ...s, created_to: e.target.value || undefined }))} />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-[0.84rem] font-medium"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={!!f.has_email} onChange={(e) => setF((s) => ({ ...s, has_email: e.target.checked || undefined }))} /> Only People With An E-Mail Address</label>
          {errors.filters && <p className="text-sm text-red-700">{errors.filters}</p>}
        </div>
        <aside className="rounded-plate bg-white/60 p-3.5 ring-1 ring-inset ring-stone-200/80">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-soft"><Users className="h-3.5 w-3.5" aria-hidden /> Matching Now</p>
          {preview ? (
            <>
              <p className="mt-1 font-display text-3xl font-semibold tabular-nums">{preview.total}</p>
              <dl className="mt-2 space-y-1 text-[0.8rem]">
                <div className="flex justify-between"><dt className="text-ink-muted">With Mobile</dt><dd className="tabular-nums">{preview.with_phone}</dd></div>
                <div className="flex justify-between"><dt className="text-ink-muted">With E-Mail</dt><dd className="tabular-nums">{preview.with_email}</dd></div>
                <div className="flex justify-between"><dt className="text-ink-muted">Opted Out Of Everything</dt><dd className="tabular-nums">{preview.opted_out}</dd></div>
              </dl>
              <ul className="mt-3 space-y-1.5 border-t border-stone-200/70 pt-3 text-[0.8rem]">
                {preview.sample.map((p) => <li key={p.id} className="truncate"><span className="font-medium">{p.name}</span> <span className="text-ink-soft">{[p.stage, p.project, p.city].filter(Boolean).join(' · ')}</span></li>)}
                {!preview.sample.length && <li className="text-ink-soft">Nobody Matches These Filters.</li>}
              </ul>
            </>
          ) : <Skeleton className="mt-2 h-24 w-full" />}
        </aside>
        <div className="lg:col-span-2"><DialogActions onCancel={onClose} busy={busy} label={row ? 'Save Audience' : 'Create Audience'} /></div>
      </form>
    </Modal>
  );
}

function AudiencesTab() {
  const { can } = useAuth();
  const [edit, setEdit] = useState<{ row: Audience | null } | null>(null);
  const [tick, setTick] = useState(0);
  const columns = useMemo<Column<Audience>[]>(() => [
    { key: 'name', header: 'Audience', render: (a) => <Main title={a.name} sub={a.description} /> },
    { key: 'base', header: 'People', render: (a) => <Muted>{a.base === 'customers' ? 'Customers' : 'Leads'}</Muted> },
    { key: 'filters', header: 'Filters', render: (a) => <Muted>{Object.keys(asObj(a.filters)).map((k) => label(k.replace(/_ids$/, 's'))).join(', ') || 'Everyone'}</Muted> },
    { key: 'used', header: 'Campaigns', render: (a) => <span className="tabular-nums">{a.campaigns}</span> },
    { key: 'created', header: 'Created', render: (a) => <DateCell v={a.created_at} /> },
  ], []);
  return (
    <>
      <ResourcePage<Audience>
        key={tick}
        embedded
        resource="campaign-audiences"
        title="Audiences"
        singular="audience"
        perms={{ create: 'campaigns.manage', edit: 'campaigns.manage', delete: 'campaigns.manage', export: 'campaigns.view' }}
        columns={columns}
        fields={[]}
        onCreate={can('campaigns.manage') ? () => setEdit({ row: null }) : undefined}
        onEdit={(a) => setEdit({ row: a })}
        searchPlaceholder="Audience Name"
        sorts={[['newest', 'Newest First'], ['name', 'Name A–Z']]}
        emptyText="audiences"
      />
      {edit && <AudienceDialog key={edit.row?.id ?? 'new'} row={edit.row} open onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setTick((t) => t + 1); }} />}
    </>
  );
}

// ------------------------------------------------------------------ opt-outs
interface OptOut { id: number; channel: string; contact: string; reason: string | null; source: string; created_by_name: string | null; created_at: string }

function OptOutsTab() {
  const columns = useMemo<Column<OptOut>[]>(() => [
    { key: 'contact', header: 'Contact', render: (x) => <Main title={x.channel === 'email' || x.contact.includes('@') ? x.contact : `+${x.contact}`} sub={x.reason} /> },
    { key: 'channel', header: 'Opted Out Of', render: (x) => <Muted>{x.channel === 'all' ? 'Everything' : CHANNEL[x.channel as CampaignChannel]?.label ?? x.channel}</Muted> },
    { key: 'source', header: 'How', render: (x) => <Muted>{({ staff: `Added By ${x.created_by_name ?? 'Staff'}`, unsubscribe: 'Unsubscribe Link', reply: 'Replied STOP', provider: 'Provider Report' } as Record<string, string>)[x.source] ?? label(x.source)}</Muted> },
    { key: 'created', header: 'Since', render: (x) => <DateCell v={x.created_at} /> },
  ], []);
  return (
    <ResourcePage<OptOut>
      embedded
      resource="contact-optouts"
      title="Opt-Outs"
      singular="opt-out"
      description="People Here Are Never Sent Campaigns Or Workflow Messages On That Channel. Remove An Entry Only If The Person Asks To Hear From You Again."
      perms={{ create: 'campaigns.manage', edit: undefined, delete: 'campaigns.manage', export: 'campaigns.view' }}
      columns={columns}
      fields={[
        { name: 'channel', label: 'Opt Out Of', type: 'select', required: true, options: [...CHANNEL_OPTS, { value: 'all', label: 'Everything' }], initial: 'all' },
        { name: 'contact', label: 'Mobile Or E-Mail', required: true, placeholder: '98480 12345 Or name@example.com' },
        { name: 'reason', label: 'Reason', wide: true },
      ]}
      searchPlaceholder="Mobile Or E-Mail"
      filters={[
        { key: 'channel', label: 'Channel', options: [...CHANNEL_OPTS, { value: 'all', label: 'Everything' }], allLabel: 'Every Channel' },
        { key: 'source', label: 'How', options: [{ value: 'staff', label: 'Added By Staff' }, { value: 'unsubscribe', label: 'Unsubscribe Link' }, { value: 'reply', label: 'Replied STOP' }, { value: 'provider', label: 'Provider Report' }], allLabel: 'Any Way' },
      ]}
      emptyText="opt-outs"
    />
  );
}

// ------------------------------------------------------------------ setup
interface Setup {
  email: { ready: boolean; from: string | null; host: string | null; note: string | null };
  whatsapp: { ready: boolean; verified: boolean; detail: string | null; waba: boolean };
  sms: { ready: boolean; authkey: string | null; sender_id: string; report_url: string | null; last_report_at: string | null };
  voice: { ready: boolean; api_key: string | null; from_number: string; voice: string; verified: boolean; detail: string | null; error: string | null; last_result_at: string | null };
}

function ProviderCard({ title, ready, children, badge }: { title: string; ready: boolean; children: ReactNode; badge?: ReactNode }) {
  return (
    <Panel title={title} actions={badge ?? <Status value={ready ? 'active' : 'draft'} />}>
      <div className="space-y-3 text-sm">{children}</div>
    </Panel>
  );
}

function SetupTab() {
  const { can } = useAuth();
  const { data, reload } = useAdminQuery<Setup>('/campaign-setup');
  const manage = can('campaigns.manage');
  const [sms, setSms] = useState({ authkey: '', sender_id: '' });
  const [voice, setVoice] = useState({ api_key: '', from_number: '', voice: '' });
  const smsSave = useSave();
  const voiceSave = useSave();
  useEffect(() => {
    if (!data) return;
    setSms((s) => ({ ...s, sender_id: data.sms.sender_id }));
    setVoice((s) => ({ ...s, from_number: data.voice.from_number, voice: data.voice.voice }));
  }, [data]);
  if (!data) return <Skeleton className="h-72 w-full rounded-card" />;
  const tag = (ok: boolean, yes: string, no: string) => <span className={cn('rounded-full px-2 py-0.5 text-[0.72rem] font-medium ring-1 ring-inset', ok ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-stone-50 text-ink-muted ring-stone-200')}>{ok ? yes : no}</span>;
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <ProviderCard title="E-Mail (SMTP)" ready={data.email.ready} badge={tag(data.email.ready, 'Ready', 'Not Set Up')}>
        {data.email.ready ? <p>Sending As <strong>{data.email.from}</strong> Through {data.email.host}.</p> : <p className="text-ink-muted">{data.email.note}</p>}
        <p className="text-xs text-ink-soft">SMTP Is Set In The Server’s Environment By Your Host, So The Password Never Passes Through The Browser. Use A Provider Meant For Bulk Mail (Amazon SES, Zoho ZeptoMail, Brevo) And Add Its SPF And DKIM Records.</p>
      </ProviderCard>
      <ProviderCard title="WhatsApp Business" ready={data.whatsapp.ready} badge={tag(data.whatsapp.ready, data.whatsapp.verified ? 'Connected' : 'Saved, Not Verified', 'Not Connected')}>
        <p className="text-ink-muted">Uses The Same WhatsApp Cloud API Connection As Lead Integrations. Delivery And Read Receipts Arrive Through Its Webhook.</p>
        {!data.whatsapp.waba && data.whatsapp.ready && <p className="text-amber-800">Add The WhatsApp Business Account ID There To Pick Approved Templates From A List.</p>}
        <Link to="/admin/integrations?channel=whatsapp" className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline">Open WhatsApp Settings <ExternalLink className="h-3.5 w-3.5" aria-hidden /></Link>
      </ProviderCard>
      <ProviderCard title="Bulk SMS — MSG91" ready={data.sms.ready} badge={tag(data.sms.ready, 'Key Saved', 'Not Set Up')}>
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await smsSave.save(() => adminApi.put('/campaign-setup/sms', { authkey: sms.authkey || undefined, sender_id: sms.sender_id }), 'MSG91 Settings Saved.')) { setSms((s) => ({ ...s, authkey: '' })); reload(); } }}>
          <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
            <Input label="Auth Key" type="password" autoComplete="off" value={sms.authkey} onChange={(e) => setSms((s) => ({ ...s, authkey: e.target.value.trim() }))} placeholder={data.sms.authkey ?? 'From MSG91 › Authkey'} error={smsSave.errors.authkey} disabled={!manage} hint={data.sms.authkey ? 'Leave Blank To Keep The Saved Key.' : undefined} />
            <Input label="Sender ID" value={sms.sender_id} maxLength={6} onChange={(e) => setSms((s) => ({ ...s, sender_id: e.target.value.toUpperCase() }))} placeholder="AARNAI" error={smsSave.errors.sender_id} disabled={!manage} hint="DLT Header." />
          </div>
          {manage && <div className="flex justify-end"><Button type="submit" size="sm" loading={smsSave.busy}>Save</Button></div>}
        </form>
        {data.sms.report_url && <CopyField label="Delivery Report Webhook" value={data.sms.report_url} hint={`Paste In MSG91 › Settings › Webhook (Delivery Report). ${data.sms.last_report_at ? `Last Report ${String(data.sms.last_report_at).slice(0, 16)}.` : 'No Report Received Yet.'}`} />}
      </ProviderCard>
      <ProviderCard title="AI Voice Calls — Bland AI" ready={data.voice.ready} badge={tag(data.voice.verified, 'Connected', data.voice.ready ? 'Key Not Verified' : 'Not Set Up')}>
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await voiceSave.save(() => adminApi.put('/campaign-setup/voice', { api_key: voice.api_key || undefined, from_number: voice.from_number, voice: voice.voice }), 'Bland AI Settings Saved.')) { setVoice((s) => ({ ...s, api_key: '' })); reload(); } }}>
          <Input label="API Key" type="password" autoComplete="off" value={voice.api_key} onChange={(e) => setVoice((s) => ({ ...s, api_key: e.target.value.trim() }))} placeholder={data.voice.api_key ?? 'From Bland AI › Settings › API Key'} error={voiceSave.errors.api_key} disabled={!manage} hint={data.voice.api_key ? 'Leave Blank To Keep The Saved Key.' : 'Checked With Bland When You Save.'} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Caller Number" value={voice.from_number} onChange={(e) => setVoice((s) => ({ ...s, from_number: e.target.value.trim() }))} placeholder="+91…" error={voiceSave.errors.from_number} disabled={!manage} hint="Optional. A Number You Own In Bland." />
            <Input label="Default Voice" value={voice.voice} onChange={(e) => setVoice((s) => ({ ...s, voice: e.target.value }))} disabled={!manage} hint="Optional. A Bland Voice Name." />
          </div>
          {manage && <div className="flex justify-end"><Button type="submit" size="sm" loading={voiceSave.busy}>Save</Button></div>}
        </form>
        {data.voice.error && <p className="rounded-plate bg-red-50/80 px-3 py-2 text-[0.8rem] text-red-800 ring-1 ring-inset ring-red-100">{data.voice.error}</p>}
        {data.voice.detail && !data.voice.error && <p className="text-xs text-ink-soft">{data.voice.detail}</p>}
        <p className="text-xs text-ink-soft">Call Results Come Back Automatically To A Private Webhook Address Included With Each Call. Check Calling Rules (TRAI / DND) For Your Numbers Before Large Campaigns.</p>
      </ProviderCard>
      {!manage && <p className="text-sm text-ink-muted lg:col-span-2">Only Staff Who Manage Campaigns Can Change Provider Settings.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ page
const TABS = [['templates', 'Templates'], ['audiences', 'Audiences'], ['optouts', 'Opt-Outs'], ['setup', 'Setup']] as [string, string][];

export default function CampaignLibraryPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([k]) => k === params.get('tab')) ? (params.get('tab') as string) : 'templates';
  return (
    <>
      <PageHeader title="Templates & Audiences" description="Reusable Messages And Saved Groups Of Leads Or Customers For Every Campaign And Workflow, Plus Opt-Outs And Provider Setup." />
      <ModuleTabs label="Library" tabs={TABS} value={tab} onChange={(t) => setParams(() => new URLSearchParams(t === 'templates' ? {} : { tab: t }), { replace: true })} />
      {tab === 'templates' && <TemplatesTab />}
      {tab === 'audiences' && <AudiencesTab />}
      {tab === 'optouts' && <OptOutsTab />}
      {tab === 'setup' && <SetupTab />}
    </>
  );
}
