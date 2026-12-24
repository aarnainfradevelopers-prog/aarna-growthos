import { useMemo, useState, type FormEvent } from 'react';
import { ArrowLeft, CalendarDays, CheckSquare, FileText, MessageSquare, Pencil, Phone, Trash2, UserCheck } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation } from '../useAdmin';
import { RecordDialog } from '../crm/ResourcePage';
import { formatDate } from '@/lib/format';
import { budget, DateCell, DateTimeCell, Facts, Money, PhoneCell, StageBadge, Status } from '../crm/cells';
import { ACTIVITY_TYPES, label, opts } from '../crm/labels';
import { useOptions, type Stage } from '../crm/options';
import { Panel } from '../ui/kit';
import { leadFields, type Lead } from './LeadsPage';
import { DoneButton, taskFields } from './TasksPage';
import { visitFields } from './VisitsPage';
import { Button, ButtonLink } from '@/components/ui/Button';
import { ConfirmDialog, Modal } from '@/components/ui/Modal';
import { Select, Textarea, Input } from '@/components/ui/Field';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useNavigate, useParams } from '@/lib/router';
import { cn } from '@/lib/cn';
import { formatDateTime, telHref, timeAgo } from '@/lib/format';
import { useToast } from '@/context/ToastContext';
import type { ApiError } from '@/lib/api';

interface Detail {
  item: Lead;
  activities: { id: number; type: string; body: string; created_at: string; user_name: string | null }[];
  tasks: { id: number; title: string; task_type: string; status: string; priority: string; due_at: string; assigned_name: string | null }[];
  visits: { id: number; scheduled_at: string; status: string; outcome: string | null; project_name: string; assigned_name: string | null }[];
  quotations: { id: number; quote_no: string; status: string; total: number; quote_date: string }[];
  bookings: { id: number; booking_no: string; status: string; agreement_value: number }[];
}

const ACT_ICON: Record<string, typeof Phone> = { call: Phone, meeting: CalendarDays, note: MessageSquare, email: FileText, whatsapp: MessageSquare };

const CHANNEL_NAME: Record<string, string> = { facebook: 'Facebook Lead Ads', instagram: 'Instagram Lead Ads', whatsapp: 'WhatsApp Business', '99acres': '99acres', magicbricks: 'MagicBricks', housing: 'Housing.com', nobroker: 'NoBroker', squareyards: 'Square Yards', justdial: 'Justdial', opv: 'OPV Website', opvairealtytech: 'OPV AI Realty Tech', aarnainfra: 'Aarna Infra Website', google_ads: 'Google Ads', linkedin: 'LinkedIn Lead Gen' };

export default function LeadDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const o = useOptions();
  const { data, error, loading, reload } = useAdminQuery<Detail>(`/leads/${id}`);
  const [dialog, setDialog] = useState<'edit' | 'task' | 'visit' | null>(null);
  const [lostStage, setLostStage] = useState<Stage | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { busy, run } = useMutation();
  const editFields = useMemo(() => leadFields(can('leads.assign'), can('partners.create') || can('partners.edit')), [can]);
  const tFields = useMemo(() => taskFields(can('tasks.view_all'), can('bookings.view')).filter((f) => f.name !== 'lead_id'), [can]);
  const vFields = useMemo(() => visitFields(can('visits.view_all')).filter((f) => f.name !== 'lead_id'), [can]);

  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return <div className="space-y-4">{loading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full rounded-card" />)}</div>;
  const l = data.item;

  const move = async (s: Stage, lost_reason?: string) => {
    if (s.id === l.stage_id) return;
    if (s.kind === 'lost' && !lost_reason && !l.lost_reason) {
      setLostStage(s);
      return;
    }
    const ok = await run(() => adminApi.post(`/leads/${l.id}/stage`, { stage_id: s.id, lost_reason }), `Moved To ${s.name}.`);
    if (ok !== undefined) {
      setLostStage(null);
      reload();
    }
  };
  const convert = async () => {
    const r = await run(() => adminApi.post<{ customer_id: number; existing: boolean }>(`/leads/${l.id}/convert`), undefined);
    if (r) {
      toast(r.existing ? 'Linked To The Existing Customer.' : 'Customer Created.');
      navigate(`/admin/customers/${r.customer_id}`);
    }
  };
  const remove = async () => {
    try {
      await adminApi.del(`/leads/${l.id}`);
      toast('Lead Deleted.');
      navigate('/admin/leads');
    } catch (e) {
      toast((e as ApiError).message, 'error');
      setConfirmDelete(false);
    }
  };

  const openStages = o.stages.filter((s) => s.kind === 'open');
  const currentIdx = openStages.findIndex((s) => s.id === l.stage_id);
  const canEdit = can('leads.edit');

  return (
    <>
      <Link to="/admin/leads" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Leads
      </Link>
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-[1.45rem] font-semibold tracking-tight">{l.name}</h1>
            <StageBadge name={l.stage_name} color={l.stage_color} kind={l.stage_kind} />
            <Status value={l.priority} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-muted">
            <PhoneCell phone={l.phone} />
            {l.email && <a href={`mailto:${l.email}`} className="hover:text-brand-700">{l.email}</a>}
            <span>Added {timeAgo(l.created_at)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to={telHref(l.phone)} variant="outline" size="sm" icon={<Phone className="h-4 w-4" aria-hidden />}>Call</ButtonLink>
          {can('tasks.create') && <Button variant="outline" size="sm" icon={<CheckSquare className="h-4 w-4" aria-hidden />} onClick={() => setDialog('task')}>Add Task</Button>}
          {can('visits.create') && <Button variant="outline" size="sm" icon={<CalendarDays className="h-4 w-4" aria-hidden />} onClick={() => setDialog('visit')}>Schedule Visit</Button>}
          {can('quotations.create') && <ButtonLink to={`/admin/quotations/new?lead=${l.id}${l.customer_id ? `&customer=${l.customer_id}` : ''}`} variant="outline" size="sm" icon={<FileText className="h-4 w-4" aria-hidden />}>Quotation</ButtonLink>}
          {!l.customer_id && can('customers.create') && <Button variant="accent" size="sm" loading={busy} icon={<UserCheck className="h-4 w-4" aria-hidden />} onClick={convert}>Convert To Customer</Button>}
          {canEdit && <Button size="sm" icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setDialog('edit')}>Edit</Button>}
          {can('leads.delete') && <Button variant="ghost" size="sm" aria-label="Delete Lead" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setConfirmDelete(true)} />}
        </div>
      </div>

      {/* Stage stepper */}
      <div className="glass mb-5 rounded-card p-2">
        <ol className="flex gap-1 overflow-x-auto" aria-label="Pipeline Stage">
          {openStages.map((s, i) => {
            const done = l.stage_kind === 'won' || (currentIdx >= 0 && i < currentIdx);
            const current = s.id === l.stage_id;
            return (
              <li key={s.id} className="min-w-[8.5rem] flex-1">
                <button type="button" disabled={!canEdit || busy} onClick={() => move(s)} aria-current={current ? 'step' : undefined}
                  className={cn('w-full rounded-xl px-3 py-2 text-left text-[0.8rem] transition-colors', current ? 'bg-gradient-to-b from-brand-500 to-brand-600 font-semibold text-white shadow-cta' : done ? 'bg-brand-50 text-brand-700 hover:bg-brand-100' : 'text-ink-muted hover:bg-white/70')}>
                  <span className="block truncate">{s.name}</span>
                  <span className={cn('text-[0.68rem]', current ? 'text-white/80' : 'text-ink-soft')}>{s.probability}%</span>
                </button>
              </li>
            );
          })}
          {o.stages.filter((s) => s.kind !== 'open').map((s) => (
            <li key={s.id} className="min-w-[6.5rem]">
              <button type="button" disabled={!canEdit || busy} onClick={() => move(s)} aria-current={s.id === l.stage_id ? 'step' : undefined}
                className={cn('w-full rounded-xl px-3 py-2 text-left text-[0.8rem] ring-1 ring-inset transition-colors', s.id === l.stage_id ? (s.kind === 'won' ? 'bg-emerald-600 font-semibold text-white ring-emerald-600' : 'bg-zinc-600 font-semibold text-white ring-zinc-600') : s.kind === 'won' ? 'text-emerald-700 ring-emerald-200 hover:bg-emerald-50' : 'text-ink-muted ring-stone-200 hover:bg-white/70')}>
                <span className="block truncate">{s.name}</span>
                <span className="text-[0.68rem] opacity-80">{s.kind === 'won' ? 'Closed Won' : 'Closed Lost'}</span>
              </button>
            </li>
          ))}
        </ol>
        {l.stage_kind === 'lost' && l.lost_reason && <p className="px-3 pb-1 pt-2 text-sm text-ink-muted">Lost Reason: {l.lost_reason}</p>}
      </div>

      <div className="grid gap-5 xl:grid-cols-[1.6fr_1fr]">
        <div className="min-w-0 space-y-5">
          <Panel title="Activity" subtitle="Calls, Notes, Stage Changes And Updates">
            {canEdit && <AddActivity leadId={l.id} onAdded={reload} />}
            <ol className="mt-4 space-y-0">
              {data.activities.length === 0 && <li className="py-6 text-center text-sm text-ink-muted">No Activity Yet.</li>}
              {data.activities.map((a, i) => {
                const Icon = ACT_ICON[a.type] ?? MessageSquare;
                return (
                  <li key={a.id} className="relative flex gap-3 pb-4">
                    {i < data.activities.length - 1 && <span className="absolute left-[0.95rem] top-8 h-[calc(100%-1.75rem)] w-px bg-stone-200" aria-hidden />}
                    <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-full ring-1 ring-inset', a.type === 'system' || a.type === 'stage_change' || a.type === 'assignment' ? 'bg-stone-50 text-ink-soft ring-stone-200' : 'bg-brand-50 text-brand-600 ring-brand-100')}>
                      <Icon className="h-4 w-4" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1 pt-0.5">
                      <p className="whitespace-pre-wrap break-words text-sm text-ink">{a.body}</p>
                      <p className="mt-0.5 text-xs text-ink-soft">{label(a.type)} · {a.user_name ?? 'System'} · {formatDateTime(a.created_at)}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </Panel>
        </div>
        <div className="min-w-0 space-y-5">
          <Panel title="Details">
            <Facts items={[
              ['Project', l.project_name], ['Property Type', label(l.property_type)], ['Budget', budget(l.budget_min, l.budget_max)], ['Source', l.source_name], ['Campaign', l.utm_campaign ? `${l.utm_campaign}${l.utm_source ? ` · ${[l.utm_source, l.utm_medium].filter(Boolean).join(' / ')}` : ''}` : null], ['Channel Partner', l.partner_id ? <Link key="cp" to={`/admin/partners/${l.partner_id}`} className="text-brand-700 hover:underline">{l.partner_name} · {l.partner_code}</Link> : null],
              ['Assigned To', l.assigned_name ?? 'Unassigned'], ['City', l.city], ['Expected Closing', l.expected_close_date ? <DateCell v={l.expected_close_date} /> : null],
              ['Customer', l.customer_id ? <Link to={`/admin/customers/${l.customer_id}`} className="text-brand-700 hover:underline">Open Customer</Link> : 'Not Converted'],
              ['Enquiries', `${l.enquiry_count ?? 1}${l.last_enquiry_at ? ` · Last ${formatDate(l.last_enquiry_at)}` : ''}`],
              ...(l.origin_channel ? [['Received Via', [CHANNEL_NAME[l.origin_channel] ?? l.origin_channel, l.origin_detail].filter(Boolean).join(' · ')] as [string, string]] : []),
            ]} />
            {l.notes && <p className="mt-4 whitespace-pre-wrap rounded-plate bg-white/60 p-3 text-sm text-ink-muted ring-1 ring-inset ring-stone-200/70">{l.notes}</p>}
          </Panel>
          <Panel title="Tasks & Follow-Ups" bodyClass="px-2 pb-3 pt-1">
            {data.tasks.length === 0 ? <p className="px-3 py-3 text-sm text-ink-muted">No Tasks.</p> : (
              <ul className="divide-y divide-stone-200/60">
                {data.tasks.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className={cn('truncate text-sm', t.status === 'done' && 'text-ink-soft line-through')}>{t.title}</p>
                      <p className="text-xs text-ink-soft">{label(t.task_type)} · <DateTimeCell v={t.due_at} overdue={['open', 'in_progress'].includes(t.status) && new Date(t.due_at.replace(' ', 'T')).getTime() < Date.now()} /> · {t.assigned_name}</p>
                    </div>
                    {can('tasks.edit') && <DoneButton task={t} onDone={reload} />}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Site Visits" bodyClass="px-2 pb-3 pt-1">
            {data.visits.length === 0 ? <p className="px-3 py-3 text-sm text-ink-muted">No Visits.</p> : (
              <ul className="divide-y divide-stone-200/60">
                {data.visits.map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <Link to={`/admin/visits?highlight=${v.id}`} className="min-w-0 hover:text-brand-700"><span className="block truncate">{v.project_name}</span><span className="text-xs text-ink-soft">{formatDateTime(v.scheduled_at)} · {v.assigned_name}</span></Link>
                    <Status value={v.outcome ?? v.status} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {(data.quotations.length > 0 || data.bookings.length > 0) && (
            <Panel title="Quotations & Bookings" bodyClass="px-2 pb-3 pt-1">
              <ul className="divide-y divide-stone-200/60 text-sm">
                {data.quotations.map((q) => (
                  <li key={`q${q.id}`} className="flex items-center justify-between gap-3 px-3 py-2">
                    <Link to={`/admin/quotations/${q.id}`} className="text-brand-700 hover:underline">{q.quote_no}</Link>
                    <span className="flex items-center gap-2"><Money v={q.total} compact /><Status value={q.status} /></span>
                  </li>
                ))}
                {data.bookings.map((b) => (
                  <li key={`b${b.id}`} className="flex items-center justify-between gap-3 px-3 py-2">
                    <Link to={`/admin/bookings/${b.id}`} className="text-brand-700 hover:underline">{b.booking_no}</Link>
                    <span className="flex items-center gap-2"><Money v={b.agreement_value} compact /><Status value={b.status} /></span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>

      <RecordDialog open={dialog === 'edit'} title="Edit Lead" resource="leads" fields={editFields} row={l} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reload(); }} />
      <RecordDialog open={dialog === 'task'} title={`New Task For ${l.name}`} resource="tasks" fields={tFields} row={null} newValues={{ lead_id: String(l.id) }}
        onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reload(); }} />
      <RecordDialog open={dialog === 'visit'} title={`Schedule A Site Visit For ${l.name}`} resource="visits" fields={vFields} row={null} newValues={{ lead_id: String(l.id), project_id: l.project_id ? String(l.project_id) : '' }}
        onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reload(); }} />
      <LostDialog stage={lostStage} busy={busy} onCancel={() => setLostStage(null)} onConfirm={(reason) => lostStage && move(lostStage, reason)} />
      <ConfirmDialog open={confirmDelete} title="Delete This Lead?" message="The Lead And Its History Will Be Removed From Lists And Reports." confirmLabel="Delete Lead" onConfirm={remove} onCancel={() => setConfirmDelete(false)} />
    </>
  );
}

function AddActivity({ leadId, onAdded }: { leadId: number; onAdded: () => void }) {
  const [type, setType] = useState('call');
  const [body, setBody] = useState('');
  const { busy, run } = useMutation();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    const ok = await run(() => adminApi.post(`/leads/${leadId}/activities`, { type, body }), 'Activity Logged.');
    if (ok !== undefined) {
      setBody('');
      onAdded();
    }
  };
  return (
    <form onSubmit={submit} className="grid gap-2 sm:grid-cols-[9rem_1fr_auto] sm:items-start">
      <Select label="Activity Type" hideLabel value={type} onChange={(e) => setType(e.target.value)} options={opts(ACTIVITY_TYPES)} />
      <Textarea label="What Happened?" hideLabel rows={1} value={body} onChange={(e) => setBody(e.target.value)} placeholder="E.g. Called — Wants East-Facing Plots Under ₹45 L" />
      <Button type="submit" loading={busy} disabled={!body.trim()}>Log</Button>
    </form>
  );
}

export function LostDialog({ stage, busy, onCancel, onConfirm }: { stage: Stage | null; busy: boolean; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  return (
    <Modal open={!!stage} onClose={onCancel} title={`Move To ${stage?.name ?? 'Lost'}`} description="Recording Why Helps The Team Improve.">
      <form onSubmit={(e) => { e.preventDefault(); if (reason.trim()) onConfirm(reason.trim()); }} className="space-y-4">
        <Input label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="E.g. Bought Elsewhere, Budget Too Low" />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!reason.trim()}>Mark As Lost</Button>
        </div>
      </form>
    </Modal>
  );
}


