import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, BarChart3, CalendarClock, CheckCircle2, Clock3, Eye, Mail, MessageCircle, MousePointerClick, Pause, Phone, Play, Reply, Send, Smartphone, XCircle } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { DateTimeCell, Facts, Main, Muted, Status } from '../crm/cells';
import type { FieldDef } from '../crm/fields';
import { opts } from '../crm/labels';
import { DataTable, ModuleTabs, PageHeader, Panel, StatCard, type Column } from '../ui/kit';
import { AreaChart, BarList, Funnel, SERIES } from '../ui/Charts';
import { DialogActions, useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { inr } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Link, useParams, useSearchParams } from '@/lib/router';

// ------------------------------------------------------------------ shared
export type CampaignChannel = 'email' | 'whatsapp' | 'sms' | 'voice';
export const CHANNEL: Record<CampaignChannel, { label: string; title: string; icon: ReactNode; blurb: string; sent: string; read: string; replied: string }> = {
  email: { label: 'E-Mail', title: 'Email Campaigns', icon: <Mail className="h-4 w-4" aria-hidden />, blurb: 'Newsletters, Offers And Launch Announcements By E-Mail, With Open And Click Tracking And A One-Click Unsubscribe.', sent: 'Sent', read: 'Opened', replied: 'Replied' },
  whatsapp: { label: 'WhatsApp', title: 'WhatsApp Campaigns', icon: <MessageCircle className="h-4 w-4" aria-hidden />, blurb: 'Approved WhatsApp Template Messages From Your Business Number, With Delivery And Read Receipts. A “STOP” Reply Opts The Person Out.', sent: 'Sent', read: 'Read', replied: 'Replied' },
  sms: { label: 'SMS', title: 'Bulk SMS Campaigns', icon: <Smartphone className="h-4 w-4" aria-hidden />, blurb: 'DLT-Approved SMS Through MSG91, With Delivery Reports.', sent: 'Sent', read: 'Read', replied: 'Replied' },
  voice: { label: 'AI Voice', title: 'AI Voice Call Campaigns', icon: <Phone className="h-4 w-4" aria-hidden />, blurb: 'An AI Caller (Bland AI) Phones Each Person With Your Script. Answers, Call Length, Summary And Transcript Come Back To The Lead.', sent: 'Called', read: 'Reached', replied: 'Answered' },
};
const STATUS_OPTS = opts(['draft', 'scheduled', 'sending', 'paused', 'completed', 'cancelled']);

export interface Campaign {
  id: number; name: string; channel: CampaignChannel; status: string; template_id: number; template_name: string; audience_id: number; audience_name: string; audience_base: string;
  scheduled_at: string | null; repeat_every: string; repeat_until: string | null; per_minute: number; started_at: string | null; completed_at: string | null; notes: string | null;
  created_by_name: string | null; started_by_name: string | null; recipients: number; sent: number; delivered: number; read: number; replied: number; failed: number; created_at: string;
}
interface Stats { total: number; sent: number; delivered: number; read: number; clicked: number; replied: number; failed: number; skipped: number; queued: number; answered: number; call_seconds: number; visits?: number; bookings?: number; booked_value?: number }
interface Setup { email: { ready: boolean; note: string | null }; whatsapp: { ready: boolean; verified: boolean }; sms: { ready: boolean }; voice: { ready: boolean; verified: boolean; error: string | null } }

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const minutes = (s: number) => (s >= 60 ? `${Math.round(s / 6) / 10} Min` : `${s} Sec`);

/** Warns when the channel's provider isn't set up, with a link to fix it. */
export function SetupNotice({ channel }: { channel: CampaignChannel }) {
  const { data } = useAdminQuery<Setup>('/campaign-setup');
  if (!data) return null;
  const ready = channel === 'email' ? data.email.ready : channel === 'whatsapp' ? data.whatsapp.ready : channel === 'sms' ? data.sms.ready : data.voice.ready;
  if (ready) return null;
  const fix = channel === 'whatsapp' ? <Link to="/admin/integrations?channel=whatsapp" className="font-medium text-brand-700 hover:underline">Connect WhatsApp Business</Link>
    : channel === 'email' ? <span>Your Host Adds SMTP_HOST, SMTP_USER, SMTP_PASSWORD And MAIL_FROM To The Server Settings.</span>
    : <Link to="/admin/campaign-library?tab=setup" className="font-medium text-brand-700 hover:underline">Open Campaign Setup</Link>;
  return (
    <p className="mb-4 rounded-plate bg-amber-50/90 px-3.5 py-2.5 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
      {CHANNEL[channel].label} Is Not Set Up Yet, So Campaigns Can Be Prepared But Not Sent. {fix}
    </p>
  );
}

function campaignFields(channel: CampaignChannel): FieldDef[] {
  return [
    { name: 'name', label: 'Campaign Name', required: true, wide: true, placeholder: channel === 'voice' ? 'e.g. Weekend Site Visit Calls' : 'e.g. Diwali Plot Offer' },
    { name: 'channel', label: 'Channel', type: 'select', options: [{ value: channel, label: CHANNEL[channel].label }], initial: channel, show: () => false },
    { name: 'template_id', label: 'Template', type: 'lookup', lookup: 'campaign-templates', lookupParams: () => ({ channel, active: '1' }), required: true, hint: 'Create Templates Under Templates & Audiences.' },
    { name: 'audience_id', label: 'Audience', type: 'lookup', lookup: 'campaign-audiences', required: true, hint: 'Who Receives It. Opted-Out People And Missing Addresses Are Skipped.' },
    { name: 'per_minute', label: channel === 'voice' ? 'Calls Per Minute' : 'Messages Per Minute', type: 'number', initial: channel === 'voice' ? '5' : '60', hint: channel === 'voice' ? 'Up To 30. Keep It Low So Your Team Can Follow Up.' : 'Up To 600. Lower Rates Protect Your Sender Reputation.' },
    { name: 'notes', label: 'Notes', wide: true },
  ];
}

function useCampaignColumns(withChannel = false): Column<Campaign>[] {
  return useMemo(() => [
    { key: 'name', header: 'Campaign', render: (c) => <Main title={c.name} sub={[withChannel ? CHANNEL[c.channel].label : null, c.template_name, c.audience_name].filter(Boolean).join(' · ')} to={`/admin/campaign/${c.id}`} /> },
    { key: 'status', header: 'Status', render: (c) => <div className="flex flex-col items-start gap-0.5"><Status value={c.status} />{c.repeat_every !== 'none' && <span className="text-[0.7rem] text-ink-soft">Repeats {c.repeat_every}</span>}</div> },
    { key: 'when', header: 'When', render: (c) => <DateTimeCell v={c.started_at ?? c.scheduled_at ?? c.created_at} /> },
    { key: 'reach', header: 'Recipients', render: (c) => <span className="tabular-nums">{c.recipients}</span> },
    { key: 'sent', header: 'Sent', render: (c) => <span className="tabular-nums">{c.sent}</span> },
    { key: 'read', header: 'Opened / Read', render: (c) => <span className="tabular-nums">{c.read} <span className="text-xs text-ink-soft">{pct(c.read, c.sent)}</span></span> },
    { key: 'replied', header: 'Replied / Answered', render: (c) => <span className="tabular-nums">{c.replied}</span> },
    { key: 'failed', header: 'Failed', render: (c) => <span className={cn('tabular-nums', c.failed ? 'text-red-700' : 'text-ink-soft')}>{c.failed}</span> },
  ], [withChannel]);
}

// ------------------------------------------------------------------ channel screens
export function ChannelCampaignsPage({ channel }: { channel: CampaignChannel }) {
  const columns = useCampaignColumns();
  return (
    <ResourcePage<Campaign>
      resource="campaigns"
      title={CHANNEL[channel].title}
      singular="campaign"
      description={CHANNEL[channel].blurb}
      perms={{ create: 'campaigns.manage', edit: 'campaigns.manage', delete: 'campaigns.manage', export: 'campaigns.view' }}
      columns={columns}
      fields={campaignFields(channel)}
      fixed={{ channel }}
      searchPlaceholder="Campaign, Template Or Audience"
      filters={[{ key: 'status', label: 'Status', options: STATUS_OPTS, allLabel: 'Any Status' }]}
      range={{ label: 'Created' }}
      sorts={[['newest', 'Newest First'], ['scheduled', 'Next Scheduled'], ['name', 'Name A–Z']]}
      canEdit={(c) => ['draft', 'scheduled', 'paused'].includes(c.status)}
      canDelete={(c) => c.status !== 'sending'}
      above={() => <SetupNotice channel={channel} />}
      emptyText={`${CHANNEL[channel].label.toLowerCase()} campaigns`}
    />
  );
}
export const EmailCampaignsPage = () => <ChannelCampaignsPage channel="email" />;
export const WhatsAppCampaignsPage = () => <ChannelCampaignsPage channel="whatsapp" />;
export const SmsCampaignsPage = () => <ChannelCampaignsPage channel="sms" />;
export const VoiceCampaignsPage = () => <ChannelCampaignsPage channel="voice" />;

// ------------------------------------------------------------------ campaign detail
interface Recipient { id: number; name: string | null; phone: string | null; email: string | null; status: string; error: string | null; sent_at: string | null; delivered_at: string | null; read_at: string | null; clicked_at: string | null; replied_at: string | null; call_status: string | null; call_seconds: number | null; call_summary: string | null; call_transcript: string | null; recording_url: string | null; lead_id: number | null; customer_id: number | null }

function ScheduleDialog({ c, open, onClose, onDone }: { c: Campaign; open: boolean; onClose: () => void; onDone: () => void }) {
  const tomorrow = new Date(Date.now() + 5.5 * 3600e3 + 86_400_000).toISOString().slice(0, 10);
  const [v, setV] = useState({ date: c.scheduled_at?.slice(0, 10) ?? tomorrow, time: c.scheduled_at?.slice(11, 16) ?? '10:00', repeat_every: c.repeat_every || 'none', repeat_until: c.repeat_until ?? '' });
  const { errors, busy, save } = useSave();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save(() => adminApi.post(`/campaigns/${c.id}/schedule`, { scheduled_at: `${v.date} ${v.time}`, repeat_every: v.repeat_every, repeat_until: v.repeat_every === 'none' ? null : v.repeat_until || null }), 'Campaign Scheduled.')) onDone();
  };
  return (
    <Modal open={open} onClose={onClose} title="Schedule Campaign" description="It Starts By Itself At This Time (India Time). A Repeating Campaign Is Sent Again To Whoever Is In The Audience Then.">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Date" type="date" required value={v.date} onChange={(e) => setV((s) => ({ ...s, date: e.target.value }))} error={errors.scheduled_at} />
          <Input label="Time" type="time" required value={v.time} onChange={(e) => setV((s) => ({ ...s, time: e.target.value }))} />
          <Select label="Repeat" options={[{ value: 'none', label: 'Do Not Repeat' }, { value: 'daily', label: 'Every Day' }, { value: 'weekly', label: 'Every Week' }, { value: 'monthly', label: 'Every Month' }]} value={v.repeat_every} onChange={(e) => setV((s) => ({ ...s, repeat_every: e.target.value }))} />
          {v.repeat_every !== 'none' && <Input label="Repeat Until" type="date" value={v.repeat_until} onChange={(e) => setV((s) => ({ ...s, repeat_until: e.target.value }))} error={errors.repeat_until} hint="Optional." />}
        </div>
        {errors.channel && <p className="text-sm text-red-700">{errors.channel}</p>}
        <DialogActions onCancel={onClose} busy={busy} label="Schedule" />
      </form>
    </Modal>
  );
}

function TestDialog({ c, open, onClose }: { c: Campaign; open: boolean; onClose: () => void }) {
  const [to, setTo] = useState('');
  const { errors, busy, save } = useSave();
  return (
    <Modal open={open} onClose={onClose} title="Send A Test" description={`Sends “${c.template_name}” Once, With Sample Details. Nothing Is Counted In The Campaign.`}>
      <form onSubmit={async (e) => { e.preventDefault(); if (await save(() => adminApi.post('/campaigns/test', { template_id: c.template_id, to }), 'Test Sent.')) onClose(); }} className="space-y-4">
        <Input label={c.channel === 'email' ? 'E-Mail Address' : 'Mobile Number'} required value={to} onChange={(e) => setTo(e.target.value)} error={errors.to} inputMode={c.channel === 'email' ? 'email' : 'tel'} />
        <DialogActions onCancel={onClose} busy={busy} label={c.channel === 'voice' ? 'Place Test Call' : 'Send Test'} />
      </form>
    </Modal>
  );
}

function CallDetail({ r, onClose }: { r: Recipient | null; onClose: () => void }) {
  return (
    <Modal open={!!r} onClose={onClose} title={r?.name ?? 'Call'} description={r ? `${r.call_status ?? r.status}${r.call_seconds ? ` · ${minutes(r.call_seconds)}` : ''}` : ''} size="lg">
      {r && (
        <div className="space-y-4 text-sm">
          {r.call_summary && <div><p className="mb-1 text-xs font-semibold text-ink-soft">Summary</p><p className="whitespace-pre-wrap">{r.call_summary}</p></div>}
          {r.recording_url && <audio controls preload="none" src={r.recording_url} className="w-full" />}
          {r.call_transcript && <div><p className="mb-1 text-xs font-semibold text-ink-soft">Transcript</p><pre className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded-plate bg-white/70 p-3 font-ui text-[0.8rem] ring-1 ring-inset ring-stone-200">{r.call_transcript}</pre></div>}
          {!r.call_summary && !r.call_transcript && <p className="text-ink-muted">No Call Result Yet.</p>}
        </div>
      )}
    </Modal>
  );
}

export function CampaignDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data, error, loading, reload } = useAdminQuery<{ item: Campaign; stats: Stats }>(`/campaigns/${id}`);
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<'schedule' | 'test' | 'cancel' | null>(null);
  const [call, setCall] = useState<Recipient | null>(null);
  const status = params.get('status') ?? '';
  const recips = useAdminQuery<{ items: Recipient[]; total: number }>(`/campaign-recipients?campaign=${id}&perPage=100${status ? `&status=${status}` : ''}`);
  const act = useSave();
  const live = data?.item.status === 'sending' || (data?.item.channel === 'voice' && data.item.status === 'completed' && !!data.item.completed_at && Date.now() + 5.5 * 3600e3 - new Date(`${data.item.completed_at.replace(' ', 'T')}Z`).getTime() < 3600e3);
  useEffect(() => {
    // While a campaign is sending (or AI calls are still reporting back), refresh the numbers every 15 seconds.
    if (!live) return;
    const t = setInterval(() => { reload(); recips.reload(); }, 15_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-64 w-full rounded-card" /> : null;
  const c = data.item;
  const s = data.stats;
  const ch = CHANNEL[c.channel];
  const sender = can('campaigns.send');
  const doAction = async (a: string, msg: string) => {
    if (await act.save(() => adminApi.post(`/campaigns/${c.id}/${a}`), msg)) {
      reload();
      recips.reload();
    }
  };
  const columns: Column<Recipient>[] = [
    { key: 'who', header: 'Recipient', render: (r) => <Main title={r.name ?? '—'} sub={c.channel === 'email' ? r.email ?? '' : r.phone ? `+${r.phone}` : ''} to={r.lead_id ? `/admin/leads/${r.lead_id}` : r.customer_id ? `/admin/customers/${r.customer_id}` : undefined} /> },
    { key: 'status', header: 'Status', render: (r) => <div className="flex flex-col items-start gap-0.5"><Status value={r.status} />{r.error && r.status !== 'sent' && <span className="max-w-[16rem] truncate text-[0.7rem] text-ink-soft" title={r.error}>{r.error}</span>}</div> },
    { key: 'sent', header: ch.sent, render: (r) => <DateTimeCell v={r.sent_at} /> },
    ...(c.channel === 'voice'
      ? [{ key: 'call', header: 'Call', render: (r: Recipient) => (r.call_status ? <button type="button" className="text-left text-brand-700 hover:underline" onClick={() => setCall(r)}>{r.call_status}{r.call_seconds ? ` · ${minutes(r.call_seconds)}` : ''}</button> : <Muted>—</Muted>) }]
      : [{ key: 'delivered', header: 'Delivered', render: (r: Recipient) => <DateTimeCell v={r.delivered_at} /> }, { key: 'read', header: ch.read, render: (r: Recipient) => <DateTimeCell v={r.read_at} /> }]),
    ...(c.channel === 'email' ? [{ key: 'clicked', header: 'Clicked', render: (r: Recipient) => <DateTimeCell v={r.clicked_at} /> }] : []),
  ];
  return (
    <>
      <Link to={`/admin/campaigns/${c.channel}`} className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> {ch.title}</Link>
      <PageHeader
        eyebrow={ch.label}
        title={c.name}
        description={`${c.template_name} · ${c.audience_name}`}
        actions={
          <>
            {can('campaigns.manage') && <Button size="sm" variant="ghost" onClick={() => setDialog('test')}>Send Test</Button>}
            {sender && ['draft', 'scheduled'].includes(c.status) && <Button size="sm" variant="outline" icon={<CalendarClock className="h-4 w-4" aria-hidden />} onClick={() => setDialog('schedule')}>{c.status === 'scheduled' ? 'Reschedule' : 'Schedule'}</Button>}
            {sender && c.status === 'scheduled' && <Button size="sm" variant="ghost" loading={act.busy} onClick={() => doAction('unschedule', 'Back To Draft.')}>Unschedule</Button>}
            {sender && ['draft', 'scheduled'].includes(c.status) && <Button size="sm" variant="accent" icon={<Send className="h-4 w-4" aria-hidden />} loading={act.busy} onClick={() => doAction('send', 'Campaign Started.')}>Send Now</Button>}
            {sender && c.status === 'sending' && <Button size="sm" variant="outline" icon={<Pause className="h-4 w-4" aria-hidden />} loading={act.busy} onClick={() => doAction('pause', 'Campaign Paused.')}>Pause</Button>}
            {sender && c.status === 'paused' && <Button size="sm" variant="accent" icon={<Play className="h-4 w-4" aria-hidden />} loading={act.busy} onClick={() => doAction('resume', 'Campaign Resumed.')}>Resume</Button>}
            {sender && ['draft', 'scheduled', 'sending', 'paused'].includes(c.status) && <Button size="sm" variant="ghost" icon={<XCircle className="h-4 w-4" aria-hidden />} onClick={() => setDialog('cancel')}>Cancel</Button>}
          </>
        }
      />
      {act.errors.channel || act.errors.template_id || act.errors.audience_id || act.errors.status ? (
        <p className="mb-4 rounded-plate bg-red-50/80 px-3.5 py-2.5 text-sm text-red-800 ring-1 ring-inset ring-red-100">{act.errors.channel ?? act.errors.template_id ?? act.errors.audience_id ?? act.errors.status}</p>
      ) : null}
      {c.notes && c.status === 'paused' && <p className="mb-4 rounded-plate bg-amber-50/90 px-3.5 py-2.5 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">{c.notes}</p>}
      <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6 lg:gap-3">
        <StatCard label="Recipients" value={s.total} icon={<Send />} hint={s.skipped ? `${s.skipped} Skipped` : s.queued ? `${s.queued} Waiting` : 'In This Campaign'} />
        <StatCard label={ch.sent} value={s.sent} icon={<CheckCircle2 />} hint={pct(s.sent, s.total)} />
        {c.channel === 'voice' ? (
          <>
            <StatCard label="Answered" value={s.answered} icon={<Phone />} hint={pct(s.answered, s.sent)} />
            <StatCard label="Talk Time" value={minutes(s.call_seconds)} icon={<Clock3 />} hint={s.answered ? `${minutes(Math.round(s.call_seconds / s.answered))} Average` : '—'} />
          </>
        ) : (
          <>
            <StatCard label="Delivered" value={s.delivered} icon={<CheckCircle2 />} hint={pct(s.delivered, s.sent)} />
            <StatCard label={ch.read} value={s.read} icon={<Eye />} hint={c.channel === 'sms' ? 'SMS Has No Read Receipts' : pct(s.read, s.delivered || s.sent)} />
          </>
        )}
        <StatCard label={c.channel === 'email' ? 'Clicked' : ch.replied} value={c.channel === 'email' ? s.clicked : s.replied} icon={c.channel === 'email' ? <MousePointerClick /> : <Reply />} hint={pct(c.channel === 'email' ? s.clicked : s.replied, s.sent)} />
        <StatCard label="Failed" value={s.failed} icon={<XCircle />} tone={s.failed ? 'alert' : undefined} hint="Not Delivered" />
      </div>
      <div className="mb-5 grid gap-5 xl:grid-cols-[1fr_2fr]">
        <Panel title="Details">
          <Facts items={[
            ['Status', <Status key="s" value={c.status} />], ['Template', c.template_name], ['Audience', `${c.audience_name} (${c.audience_base === 'customers' ? 'Customers' : 'Leads'})`],
            ['Scheduled', c.scheduled_at ? <DateTimeCell key="sc" v={c.scheduled_at} /> : null], ['Repeats', c.repeat_every !== 'none' ? `${c.repeat_every}${c.repeat_until ? ` Until ${c.repeat_until}` : ''}` : null],
            ['Started', c.started_at ? <DateTimeCell key="st" v={c.started_at} /> : null], ['Finished', c.completed_at ? <DateTimeCell key="f" v={c.completed_at} /> : null], ['Speed', `${c.per_minute} Per Minute`],
            ['Created By', c.created_by_name], ['Started By', c.started_by_name],
          ]} />
        </Panel>
        <div className="grid gap-5">
        {s.sent > 0 && (
          <Panel title="Funnel">
            <Funnel label="Campaign Funnel" stages={c.channel === 'voice'
              ? [{ label: 'Called', value: s.sent }, { label: 'Answered', value: s.answered }, { label: 'Site Visits', value: s.visits ?? 0 }, { label: 'Bookings', value: s.bookings ?? 0 }]
              : [{ label: ch.sent, value: s.sent }, { label: 'Delivered', value: s.delivered }, ...(c.channel === 'sms' ? [] : [{ label: ch.read, value: s.read }]), { label: c.channel === 'email' ? 'Clicked' : 'Replied', value: c.channel === 'email' ? s.clicked : s.replied }, { label: 'Site Visits', value: s.visits ?? 0 }, { label: 'Bookings', value: s.bookings ?? 0 }]} />
          </Panel>
        )}
        <Panel title="Results" subtitle="Leads Who Received This Campaign, Within 60 Days Of It">
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-plate bg-white/70 p-3 ring-1 ring-inset ring-stone-200/70"><p className="text-xs text-ink-soft">Site Visits</p><p className="font-display text-xl font-semibold">{s.visits ?? 0}</p></div>
            <div className="rounded-plate bg-white/70 p-3 ring-1 ring-inset ring-stone-200/70"><p className="text-xs text-ink-soft">Bookings</p><p className="font-display text-xl font-semibold">{s.bookings ?? 0}</p></div>
            <div className="rounded-plate bg-white/70 p-3 ring-1 ring-inset ring-stone-200/70"><p className="text-xs text-ink-soft">Booking Value</p><p className="font-display text-xl font-semibold">{inr(s.booked_value ?? 0, true)}</p></div>
          </div>
        </Panel>
        </div>
      </div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-[0.95rem] font-semibold">Recipients</h2>
        <Select label="Status" hideLabel value={status} onChange={(e) => setParams((p) => { const n = new URLSearchParams(p); if (e.target.value) n.set('status', e.target.value); else n.delete('status'); return n; }, { replace: true })}
          options={[{ value: '', label: 'Everyone' }, ...opts(['queued', 'sent', 'delivered', 'read', 'clicked', 'replied', 'failed', 'skipped'])]} />
      </div>
      <DataTable caption="Campaign Recipients" columns={columns} rows={recips.data?.items} loading={recips.loading && !recips.data} error={recips.error} onRetry={recips.reload} rowKey={(r) => r.id} empty={c.status === 'draft' || c.status === 'scheduled' ? 'Recipients Are Added When The Campaign Starts.' : 'Nobody Here.'} />
      {(recips.data?.total ?? 0) > 100 && <p className="pt-2 text-xs text-ink-soft">Showing 100 Of {recips.data?.total}. Use Export On The Campaign List For Everyone.</p>}
      <ScheduleDialog key={`s${dialog}`} c={c} open={dialog === 'schedule'} onClose={() => setDialog(null)} onDone={() => { setDialog(null); reload(); }} />
      <TestDialog c={c} open={dialog === 'test'} onClose={() => setDialog(null)} />
      <Modal open={dialog === 'cancel'} onClose={() => setDialog(null)} title="Cancel Campaign?" description="Messages Not Yet Sent Are Dropped. This Cannot Be Undone.">
        <form onSubmit={async (e) => { e.preventDefault(); setDialog(null); await doAction('cancel', 'Campaign Cancelled.'); }}>
          <DialogActions onCancel={() => setDialog(null)} busy={act.busy} label="Cancel Campaign" />
        </form>
      </Modal>
      <CallDetail r={call} onClose={() => setCall(null)} />
    </>
  );
}

// ------------------------------------------------------------------ scheduled campaigns
export function ScheduledCampaignsPage() {
  const columns = useCampaignColumns(true);
  const [params] = useSearchParams();
  return (
    <ResourcePage<Campaign>
      resource="campaigns"
      title="Scheduled Campaigns"
      singular="campaign"
      description="Every Campaign Waiting To Go Out, In Time Order — Including Repeating Ones. Open A Campaign To Reschedule, Unschedule Or Send It Now."
      perms={{ create: undefined, edit: undefined, delete: undefined, export: 'campaigns.view' }}
      columns={columns}
      fields={[]}
      fixed={params.get('when') ? {} : { when: 'upcoming' }}
      searchPlaceholder="Campaign, Template Or Audience"
      filters={[
        { key: 'channel', label: 'Channel', options: (Object.keys(CHANNEL) as CampaignChannel[]).map((k) => ({ value: k, label: CHANNEL[k].label })), allLabel: 'Every Channel' },
        { key: 'when', label: 'Show', options: [{ value: 'upcoming', label: 'Scheduled' }, { value: 'repeating', label: 'Repeating' }, { value: 'active', label: 'Sending Or Paused' }], allLabel: 'Scheduled' },
      ]}
      sorts={[['scheduled', 'Next First'], ['newest', 'Newest First']]}
      emptyText="scheduled campaigns"
    />
  );
}

// ------------------------------------------------------------------ analytics
interface Overview {
  days: number;
  channels: (Stats & { channel: CampaignChannel })[];
  daily: { day: string; channel: CampaignChannel; n: number }[];
  campaigns: (Stats & { id: number; name: string; channel: CampaignChannel; status: string; started_at: string })[];
  automations: (Stats & { id: number; name: string })[];
  optouts: number;
}

function dailySeries(daily: Overview['daily'], days: number) {
  const monthly = days > 90;
  const keys: string[] = [];
  const now = Date.now() + 5.5 * 3600e3;
  for (let i = days - 1; i >= 0; i--) {
    const k = new Date(now - i * 86_400_000).toISOString().slice(0, monthly ? 7 : 10);
    if (!keys.includes(k)) keys.push(k);
  }
  const fmt = (k: string) => (monthly ? new Date(`${k}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : new Date(`${k}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }));
  const series = (Object.keys(CHANNEL) as CampaignChannel[]).map((ch, i) => ({
    name: CHANNEL[ch].label, color: SERIES[i], values: keys.map((k) => daily.filter((d) => d.channel === ch && d.day.slice(0, monthly ? 7 : 10) === k).reduce((a, d) => a + d.n, 0)),
  })).filter((x) => x.values.some(Boolean));
  return { labels: keys.map(fmt), series };
}

export function CampaignAnalyticsPage() {
  const [days, setDays] = useState('30');
  const [tab, setTab] = useState('campaigns');
  const { data, error, loading, reload } = useAdminQuery<Overview>(`/campaigns/analytics?days=${days}`);
  const total = data?.channels.reduce((a, c) => ({ sent: a.sent + c.sent, delivered: a.delivered + c.delivered, read: a.read + c.read, replied: a.replied + c.replied + c.clicked, failed: a.failed + c.failed }), { sent: 0, delivered: 0, read: 0, replied: 0, failed: 0 });
  const rows: Column<Overview['campaigns'][number]>[] = [
    { key: 'name', header: 'Campaign', render: (c) => <Main title={c.name} sub={CHANNEL[c.channel].label} to={`/admin/campaign/${c.id}`} /> },
    { key: 'status', header: 'Status', render: (c) => <Status value={c.status} /> },
    { key: 'sent', header: 'Sent', render: (c) => <span className="tabular-nums">{c.sent}</span> },
    { key: 'delivered', header: 'Delivered', render: (c) => <span className="tabular-nums">{c.delivered} <span className="text-xs text-ink-soft">{pct(c.delivered, c.sent)}</span></span> },
    { key: 'engaged', header: 'Opened / Read', render: (c) => <span className="tabular-nums">{c.read} <span className="text-xs text-ink-soft">{pct(c.read, c.sent)}</span></span> },
    { key: 'response', header: 'Clicked / Replied / Answered', render: (c) => <span className="tabular-nums">{c.channel === 'email' ? c.clicked : c.replied} <span className="text-xs text-ink-soft">{pct(c.channel === 'email' ? c.clicked : c.replied, c.sent)}</span></span> },
    { key: 'visits', header: 'Visits', render: (c) => <span className="tabular-nums">{c.visits ?? 0}</span> },
    { key: 'bookings', header: 'Bookings', render: (c) => <span className="tabular-nums">{c.bookings ?? 0}{c.booked_value ? <span className="ml-1 text-xs text-ink-soft">{inr(c.booked_value, true)}</span> : null}</span> },
  ];
  const autoRows: Column<Overview['automations'][number]>[] = [
    { key: 'name', header: 'Workflow', render: (a) => <Main title={a.name} to={`/admin/automations/${a.id}`} /> },
    { key: 'sent', header: 'Messages Sent', render: (a) => <span className="tabular-nums">{a.sent}</span> },
    { key: 'delivered', header: 'Delivered', render: (a) => <span className="tabular-nums">{a.delivered}</span> },
    { key: 'read', header: 'Opened / Read', render: (a) => <span className="tabular-nums">{a.read}</span> },
    { key: 'replied', header: 'Replied / Clicked', render: (a) => <span className="tabular-nums">{a.replied + a.clicked}</span> },
    { key: 'failed', header: 'Failed', render: (a) => <span className="tabular-nums">{a.failed}</span> },
  ];
  return (
    <>
      <PageHeader title="Campaign Analytics" description="Delivery, Engagement And Results Across E-Mail, WhatsApp, SMS And AI Voice — Counted From What The Providers Actually Report."
        actions={<Select label="Period" hideLabel value={days} onChange={(e) => setDays(e.target.value)} options={[{ value: '7', label: 'Last 7 Days' }, { value: '30', label: 'Last 30 Days' }, { value: '90', label: 'Last 90 Days' }, { value: '365', label: 'Last 12 Months' }]} />} />
      {error ? <ErrorState message={error.message} onRetry={reload} /> : !data || !total ? <Skeleton className="h-64 w-full rounded-card" /> : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-5 lg:gap-3">
            <StatCard label="Messages & Calls" value={total.sent} icon={<Send />} hint={`${data.campaigns.length} Campaigns`} />
            <StatCard label="Delivered" value={total.delivered} icon={<CheckCircle2 />} hint={pct(total.delivered, total.sent)} />
            <StatCard label="Opened / Read" value={total.read} icon={<Eye />} hint={pct(total.read, total.sent)} />
            <StatCard label="Responses" value={total.replied} icon={<Reply />} hint="Clicks, Replies And Answered Calls" />
            <StatCard label="Opt-Outs" value={data.optouts} icon={<XCircle />} hint="Unsubscribed Or Replied STOP" tone={data.optouts ? 'alert' : undefined} />
          </div>
          <div className="mb-5 grid gap-5 lg:grid-cols-2">
            <Panel title="By Channel" subtitle={`Last ${data.days} Days`}>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {data.channels.map((c) => (
                  <Link key={c.channel} to={`/admin/campaigns/${c.channel}`} className="rounded-plate bg-white/70 p-3 ring-1 ring-inset ring-stone-200/70 hover:ring-brand-200">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-ink-soft">{CHANNEL[c.channel].icon}{CHANNEL[c.channel].label}</p>
                    <p className="mt-1 font-display text-xl font-semibold tabular-nums">{c.sent}</p>
                    <p className="text-[0.72rem] text-ink-soft">{c.channel === 'voice' ? `${c.answered} Answered` : `${pct(c.delivered, c.sent)} Delivered`}</p>
                  </Link>
                ))}
              </div>
            </Panel>
            <Panel title="Best Response" subtitle="Clicks, Replies Or Answered Calls Per Message">
              {data.campaigns.filter((c) => c.sent).length ? (
                <BarList data={data.campaigns.filter((c) => c.sent).map((c) => ({ label: c.name, value: Math.round(((c.channel === 'email' ? c.clicked : c.replied) / c.sent) * 100) })).sort((a, b) => b.value - a.value).slice(0, 8)} format={(x) => x} valueFormat={(v) => `${v}%`} />
              ) : <p className="py-6 text-center text-sm text-ink-muted">No Campaign Sent In This Period.</p>}
            </Panel>
          </div>
          <Panel title={data.days > 90 ? 'Sent Per Month' : 'Sent Per Day'} subtitle="Messages And Calls, By Channel" className="mb-5">
            {(() => { const d = dailySeries(data.daily, data.days); return d.series.length ? <AreaChart label="Messages Sent Over Time" labels={d.labels} series={d.series} height={200} /> : <p className="py-6 text-center text-sm text-ink-muted">Nothing Sent In This Period.</p>; })()}
          </Panel>
          <ModuleTabs label="Analytics" tabs={[['campaigns', 'Campaigns'], ['automations', 'Automation Workflows']]} value={tab} onChange={setTab} />
          {tab === 'campaigns'
            ? <DataTable caption="Campaign Results" columns={rows} rows={data.campaigns} loading={loading} error={null} onRetry={reload} rowKey={(r) => r.id} empty="No Campaign Started In This Period." />
            : <DataTable caption="Workflow Results" columns={autoRows} rows={data.automations} loading={loading} error={null} onRetry={reload} rowKey={(r) => r.id} empty="No Workflow Sent Messages In This Period." />}
          <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-soft"><BarChart3 className="h-3.5 w-3.5" aria-hidden /> E-Mail Opens Rely On Images Loading, So They Undercount. SMS Has No Read Receipts.</p>
        </>
      )}
    </>
  );
}
