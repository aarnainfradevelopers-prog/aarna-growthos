import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Bell, CheckSquare, Clock3, GitBranch, Pencil, Plus, Send, Trash2, UserCheck, Workflow, Zap } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { DateCell, DateTimeCell, Main, Muted, Status } from '../crm/cells';
import { LookupSelect } from '../crm/fields';
import { useOptions } from '../crm/options';
import { label, opts, TASK_TYPES } from '../crm/labels';
import { DataTable, PageHeader, Panel, StatCard, type Column } from '../ui/kit';
import { DialogActions, useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { cn } from '@/lib/cn';
import { Link, useParams } from '@/lib/router';

// ------------------------------------------------------------------ definitions
type Trigger = 'lead_created' | 'stage_changed' | 'visit_scheduled' | 'visit_completed' | 'booking_created' | 'lead_inactive';
const TRIGGERS: Record<Trigger, { label: string; blurb: string }> = {
  lead_created: { label: 'New Lead Arrives', blurb: 'From A Portal, Ad, The Website, WhatsApp Or Added By Staff.' },
  stage_changed: { label: 'Lead Moves To A Stage', blurb: 'On The Pipeline Or From The Lead’s Page.' },
  visit_scheduled: { label: 'Site Visit Scheduled', blurb: 'When A Visit Is Booked For The Lead.' },
  visit_completed: { label: 'Site Visit Completed', blurb: 'When The Executive Marks The Visit Done.' },
  booking_created: { label: 'Booking Recorded', blurb: 'When A Unit Is Booked For The Lead.' },
  lead_inactive: { label: 'Lead Goes Quiet', blurb: 'No Activity On An Open Lead For Some Days (Checked Hourly).' },
};
type StepType = 'wait' | 'send' | 'task' | 'notify' | 'stage' | 'assign';
interface Step { type: StepType; minutes?: number; template_id?: number; title?: string; task_type?: string; due_hours?: number; to?: 'owner' | 'managers'; message?: string; stage_id?: number; user_id?: number }
const STEPS: Record<StepType, { label: string; icon: ReactNode }> = {
  wait: { label: 'Wait', icon: <Clock3 className="h-4 w-4" aria-hidden /> },
  send: { label: 'Send A Message', icon: <Send className="h-4 w-4" aria-hidden /> },
  task: { label: 'Create A Task', icon: <CheckSquare className="h-4 w-4" aria-hidden /> },
  notify: { label: 'Notify The Team', icon: <Bell className="h-4 w-4" aria-hidden /> },
  stage: { label: 'Move To Stage', icon: <GitBranch className="h-4 w-4" aria-hidden /> },
  assign: { label: 'Assign To', icon: <UserCheck className="h-4 w-4" aria-hidden /> },
};
const WAIT_UNITS = [['1', 'Minutes'], ['60', 'Hours'], ['1440', 'Days']] as const;
const LEAD_CHANNELS = [['manual', 'Added By Staff'], ['facebook', 'Facebook'], ['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['99acres', '99acres'], ['magicbricks', 'MagicBricks'], ['housing', 'Housing.com'], ['nobroker', 'NoBroker'], ['squareyards', 'Square Yards'], ['justdial', 'Justdial'], ['opv', 'OPV Website'], ['opvairealtytech', 'OPV AI Realty Tech'], ['aarnainfra', 'Aarna Infra Website'], ['google_ads', 'Google Ads'], ['linkedin', 'LinkedIn']];

interface TriggerConfig { source_ids?: number[]; channels?: string[]; project_ids?: number[]; stage_id?: number; days?: number; continue_when_closed?: boolean }
interface Automation { id: number; name: string; description: string | null; trigger_type: Trigger; trigger_config: TriggerConfig; steps: Step[]; enabled: number; runs: number; active_runs: number; failed_runs: number; created_by_name: string | null; created_at: string; updated_at: string }
interface Run { id: number; lead_id: number | null; lead_name: string | null; status: string; step_index: number; next_run_at: string | null; created_at: string; log: { at: string; entry: string }[] }

const asArr = <T,>(v: unknown): T[] => (Array.isArray(v) ? v : typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return []; } })() : []);
const asObj = (v: unknown): TriggerConfig => (v && typeof v === 'object' ? (v as TriggerConfig) : typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return {}; } })() : {});
const waitText = (m: number) => (m % 1440 === 0 ? `${m / 1440} Day${m === 1440 ? '' : 's'}` : m % 60 === 0 ? `${m / 60} Hour${m === 60 ? '' : 's'}` : `${m} Minute${m === 1 ? '' : 's'}`);

function ToggleChips({ title, options, value, onChange }: { title: string; options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <fieldset>
      <legend className="mb-1 text-[0.8rem] font-medium">{title}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = value.includes(o.value);
          return <button key={o.value} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])} className={cn('rounded-full px-2.5 py-1 text-[0.76rem] font-medium ring-1 ring-inset transition', on ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white/70 text-ink-muted ring-stone-200 hover:ring-brand-200')}>{o.label}</button>;
        })}
      </div>
      <p className="mt-1 text-xs text-ink-soft">Leave All Off For Any.</p>
    </fieldset>
  );
}

// ------------------------------------------------------------------ step summary (used in lists and detail)
function useStepText() {
  const o = useOptions();
  return (s: Step, templates: Record<number, string> = {}) => {
    switch (s.type) {
      case 'wait': return `Wait ${waitText(Number(s.minutes) || 0)}`;
      case 'send': return `Send “${templates[Number(s.template_id)] ?? `Template #${s.template_id}`}”`;
      case 'task': return `Task For The Owner: ${s.title} (Due In ${s.due_hours ?? 24}h)`;
      case 'notify': return `Notify ${s.to === 'managers' ? 'Managers' : 'The Owner'}: ${s.message}`;
      case 'stage': return `Move To ${o.stages.find((x) => x.id === Number(s.stage_id))?.name ?? 'Stage'}`;
      case 'assign': return `Assign To ${o.users.find((x) => x.id === Number(s.user_id))?.name ?? 'User'}`;
    }
  };
}

// ------------------------------------------------------------------ builder
function StepEditor({ s, onChange }: { s: Step; onChange: (s: Step) => void }) {
  const o = useOptions();
  const unit = s.type === 'wait' ? (Number(s.minutes) % 1440 === 0 ? '1440' : Number(s.minutes) % 60 === 0 ? '60' : '1') : '1';
  const [u, setU] = useState(unit);
  switch (s.type) {
    case 'wait':
      return (
        <div className="flex flex-wrap items-end gap-2">
          <Input label="For" type="number" min={1} className="w-24" value={String((Number(s.minutes) || 0) / Number(u) || '')} onChange={(e) => onChange({ ...s, minutes: Math.round(Number(e.target.value) * Number(u)) })} />
          <Select label="Unit" hideLabel className="w-32" options={WAIT_UNITS.map(([value, l]) => ({ value, label: l }))} value={u} onChange={(e) => { const n = (Number(s.minutes) || 0) / Number(u); setU(e.target.value); onChange({ ...s, minutes: Math.round(n * Number(e.target.value)) }); }} />
        </div>
      );
    case 'send':
      return <LookupSelect label="Template" resource="campaign-templates" params={{ active: '1' }} value={s.template_id ? String(s.template_id) : ''} onChange={(id) => onChange({ ...s, template_id: Number(id) || undefined })} hint="E-Mail, WhatsApp, SMS Or AI Voice Call. Opted-Out Leads Are Skipped." required />;
    case 'task':
      return (
        <div className="grid gap-2 sm:grid-cols-[1fr_9rem_7rem]">
          <Input label="Task" required value={s.title ?? ''} onChange={(e) => onChange({ ...s, title: e.target.value })} placeholder="Call The Lead Within The Hour" />
          <Select label="Type" options={opts(TASK_TYPES)} value={s.task_type ?? 'follow_up'} onChange={(e) => onChange({ ...s, task_type: e.target.value })} />
          <Input label="Due In (Hours)" type="number" min={0} value={String(s.due_hours ?? 24)} onChange={(e) => onChange({ ...s, due_hours: Number(e.target.value) })} />
        </div>
      );
    case 'notify':
      return (
        <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
          <Select label="Who" options={[{ value: 'owner', label: 'Lead Owner' }, { value: 'managers', label: 'Sales Managers' }]} value={s.to ?? 'owner'} onChange={(e) => onChange({ ...s, to: e.target.value as 'owner' | 'managers' })} />
          <Input label="Message" required value={s.message ?? ''} onChange={(e) => onChange({ ...s, message: e.target.value })} placeholder="Hot Lead: Visit Done, Follow Up Today" />
        </div>
      );
    case 'stage':
      return <Select label="Stage" placeholder="Choose…" options={o.stages.map((x) => ({ value: String(x.id), label: x.name }))} value={s.stage_id ? String(s.stage_id) : ''} onChange={(e) => onChange({ ...s, stage_id: Number(e.target.value) })} />;
    case 'assign':
      return <Select label="User" placeholder="Choose…" options={o.users.map((x) => ({ value: String(x.id), label: x.name }))} value={s.user_id ? String(s.user_id) : ''} onChange={(e) => onChange({ ...s, user_id: Number(e.target.value) })} />;
  }
  return null;
}

function AutomationDialog({ row, open, onClose, onSaved }: { row: Automation | null; open: boolean; onClose: () => void; onSaved: (id: number) => void }) {
  const o = useOptions();
  const [v, setV] = useState({ name: row?.name ?? '', description: row?.description ?? '', trigger_type: (row?.trigger_type ?? 'lead_created') as Trigger });
  const [cfg, setCfg] = useState<TriggerConfig>(() => asObj(row?.trigger_config));
  const [steps, setSteps] = useState<Step[]>(() => (row ? asArr<Step>(row.steps) : [{ type: 'send' }, { type: 'wait', minutes: 1440 }, { type: 'task', title: 'Call To Fix A Site Visit', task_type: 'call', due_hours: 4 }]));
  const [add, setAdd] = useState<StepType>('send');
  const { errors, busy, save } = useSave();
  const move = (i: number, d: -1 | 1) => setSteps((s) => { const n = [...s]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const ids = (k: 'source_ids' | 'project_ids') => (cfg[k] ?? []).map(String);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = { ...v, description: v.description || null, trigger_config: cfg, steps };
    let id = row?.id ?? 0;
    const ok = await save(async () => {
      const r = row ? await adminApi.put<{ item: { id: number } }>(`/automations/${row.id}`, body) : await adminApi.post<{ item: { id: number } }>('/automations', body);
      id = Number(r?.item?.id ?? id);
    }, row ? 'Workflow Saved.' : 'Workflow Created. Switch It On When Ready.');
    if (ok) onSaved(id);
  };
  return (
    <Modal open={open} onClose={onClose} title={row ? 'Edit Workflow' : 'New Workflow'} description="When Something Happens To A Lead, Run These Steps In Order. Each Lead Goes Through A Workflow Once Per Event." size="xl">
      <form onSubmit={submit} className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Workflow Name" required value={v.name} onChange={(e) => setV((s) => ({ ...s, name: e.target.value }))} error={errors.name} placeholder="e.g. New Portal Lead — Welcome & Call" />
          <Input label="Description" value={v.description} onChange={(e) => setV((s) => ({ ...s, description: e.target.value }))} />
        </div>
        <section className="rounded-plate bg-white/60 p-3.5 ring-1 ring-inset ring-stone-200/80">
          <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><Zap className="h-4 w-4 text-accent-600" aria-hidden /> Starts When</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select label="Event" hideLabel options={(Object.keys(TRIGGERS) as Trigger[]).map((k) => ({ value: k, label: TRIGGERS[k].label }))} value={v.trigger_type} onChange={(e) => setV((s) => ({ ...s, trigger_type: e.target.value as Trigger }))} error={errors.trigger_type} hint={TRIGGERS[v.trigger_type].blurb} />
            {v.trigger_type === 'stage_changed' && <Select label="Stage" hideLabel placeholder="Which Stage?" options={o.stages.map((x) => ({ value: String(x.id), label: x.name }))} value={cfg.stage_id ? String(cfg.stage_id) : ''} onChange={(e) => setCfg((c) => ({ ...c, stage_id: Number(e.target.value) || undefined }))} />}
            {v.trigger_type === 'lead_inactive' && <Input label="Days Without Activity" type="number" min={1} max={180} value={cfg.days ? String(cfg.days) : ''} onChange={(e) => setCfg((c) => ({ ...c, days: Number(e.target.value) || undefined }))} placeholder="7" />}
          </div>
          {errors.trigger_config && <p className="mt-2 text-sm text-red-700">{errors.trigger_config}</p>}
          <details className="mt-3">
            <summary className="cursor-pointer text-[0.82rem] font-medium text-brand-700">Only For Some Leads…</summary>
            <div className="mt-3 space-y-3">
              <ToggleChips title="Projects" options={o.projects.map((x) => ({ value: String(x.id), label: x.name }))} value={ids('project_ids')} onChange={(x) => setCfg((c) => ({ ...c, project_ids: x.map(Number) }))} />
              <ToggleChips title="Lead Sources" options={o.sources.map((x) => ({ value: String(x.id), label: x.name }))} value={ids('source_ids')} onChange={(x) => setCfg((c) => ({ ...c, source_ids: x.map(Number) }))} />
              <ToggleChips title="Received Via" options={LEAD_CHANNELS.map(([value, l]) => ({ value, label: l }))} value={cfg.channels ?? []} onChange={(x) => setCfg((c) => ({ ...c, channels: x }))} />
              <label className="flex cursor-pointer items-center gap-2 text-[0.84rem] font-medium"><input type="checkbox" className="h-4 w-4 accent-brand-600" checked={!!cfg.continue_when_closed} onChange={(e) => setCfg((c) => ({ ...c, continue_when_closed: e.target.checked || undefined }))} /> Keep Going After The Lead Is Won Or Lost</label>
            </div>
          </details>
        </section>
        <section>
          <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><Workflow className="h-4 w-4 text-brand-600" aria-hidden /> Then</p>
          <ol className="space-y-2.5">
            {steps.map((s, i) => (
              <li key={i} className="rounded-plate bg-white/70 p-3 ring-1 ring-inset ring-stone-200/80">
                <div className="mb-2 flex items-center gap-2">
                  <span className="grid h-6 w-6 place-items-center rounded-full bg-brand-50 text-[0.72rem] font-semibold text-brand-700">{i + 1}</span>
                  <span className="flex items-center gap-1.5 text-sm font-medium">{STEPS[s.type].icon}{STEPS[s.type].label}</span>
                  <span className="ml-auto flex gap-0.5">
                    <Button type="button" size="sm" variant="ghost" aria-label="Move Up" disabled={i === 0} icon={<ArrowUp className="h-4 w-4" aria-hidden />} onClick={() => move(i, -1)} />
                    <Button type="button" size="sm" variant="ghost" aria-label="Move Down" disabled={i === steps.length - 1} icon={<ArrowDown className="h-4 w-4" aria-hidden />} onClick={() => move(i, 1)} />
                    <Button type="button" size="sm" variant="ghost" aria-label="Remove Step" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setSteps((x) => x.filter((_, j) => j !== i))} />
                  </span>
                </div>
                <StepEditor s={s} onChange={(n) => setSteps((x) => x.map((y, j) => (j === i ? n : y)))} />
              </li>
            ))}
          </ol>
          {errors.steps && <p className="mt-2 text-sm text-red-700">{errors.steps}</p>}
          {steps.length < 20 && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <Select label="Add Step" hideLabel className="w-48" options={(Object.keys(STEPS) as StepType[]).map((k) => ({ value: k, label: STEPS[k].label }))} value={add} onChange={(e) => setAdd(e.target.value as StepType)} />
              <Button type="button" size="sm" variant="outline" icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setSteps((x) => [...x, add === 'wait' ? { type: 'wait', minutes: 60 } : add === 'task' ? { type: 'task', task_type: 'follow_up', due_hours: 24 } : add === 'notify' ? { type: 'notify', to: 'owner' } : { type: add }])}>Add Step</Button>
            </div>
          )}
        </section>
        <DialogActions onCancel={onClose} busy={busy} label={row ? 'Save Workflow' : 'Create Workflow'} />
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ list
export function AutomationsPage() {
  const { can } = useAuth();
  const [edit, setEdit] = useState<{ row: Automation | null } | null>(null);
  const [tick, setTick] = useState(0);
  const stepText = useStepText();
  const columns = useMemo<Column<Automation>[]>(() => [
    { key: 'name', header: 'Workflow', render: (a) => <Main title={a.name} sub={a.description} to={`/admin/automations/${a.id}`} /> },
    { key: 'trigger', header: 'Starts When', render: (a) => <Muted>{TRIGGERS[a.trigger_type]?.label ?? label(a.trigger_type)}</Muted> },
    { key: 'steps', header: 'Steps', render: (a) => <span className="line-clamp-2 max-w-[22rem] text-[0.8rem] text-ink-muted">{asArr<Step>(a.steps).map((s) => stepText(s)).join(' → ')}</span> },
    { key: 'on', header: 'Status', render: (a) => <Status value={Number(a.enabled) ? 'active' : 'paused'} /> },
    { key: 'runs', header: 'Leads', render: (a) => <span className="tabular-nums">{a.runs}{a.active_runs ? <span className="ml-1 text-xs text-ink-soft">({a.active_runs} In Progress)</span> : null}</span> },
  ], [stepText]);
  return (
    <>
      <ResourcePage<Automation>
        key={tick}
        resource="automations"
        title="Automation Workflows"
        singular="workflow"
        description="Follow Up Every Lead On Time Without Lifting A Finger: Welcome Messages, Reminders, Tasks For Executives And Nudges For Quiet Leads."
        perms={{ create: 'automations.manage', edit: 'automations.manage', delete: 'automations.manage', export: 'campaigns.view' }}
        columns={columns}
        fields={[]}
        onCreate={can('automations.manage') ? () => setEdit({ row: null }) : undefined}
        onEdit={(a) => setEdit({ row: a })}
        searchPlaceholder="Workflow Name"
        filters={[
          { key: 'trigger', label: 'Starts When', options: (Object.keys(TRIGGERS) as Trigger[]).map((k) => ({ value: k, label: TRIGGERS[k].label })), allLabel: 'Any Event' },
          { key: 'enabled', label: 'Status', options: [{ value: '1', label: 'On' }, { value: '0', label: 'Off' }], allLabel: 'On Or Off' },
        ]}
        sorts={[['newest', 'Newest First'], ['name', 'Name A–Z']]}
        rowActions={(a, reload) => can('automations.manage') ? <ToggleButton a={a} onDone={reload} /> : null}
        emptyText="workflows"
      />
      {edit && <AutomationDialog key={edit.row?.id ?? 'new'} row={edit.row} open onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setTick((t) => t + 1); }} />}
    </>
  );
}

function ToggleButton({ a, onDone }: { a: Automation; onDone: () => void }) {
  const { busy, save } = useSave();
  const on = !!Number(a.enabled);
  return <Button size="sm" variant={on ? 'ghost' : 'outline'} loading={busy} onClick={async () => { if (await save(() => adminApi.put(`/automations/${a.id}`, { enabled: !on }), on ? 'Workflow Switched Off. Waiting Steps Were Stopped.' : 'Workflow Switched On.')) onDone(); }}>{on ? 'Switch Off' : 'Switch On'}</Button>;
}

// ------------------------------------------------------------------ detail
export function AutomationDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data, error, loading, reload } = useAdminQuery<{ item: Automation; recent_runs: Run[] }>(`/automations/${id}`);
  const [editing, setEditing] = useState(false);
  const [log, setLog] = useState<Run | null>(null);
  const stepText = useStepText();
  const tpl = useAdminQuery<{ items: { id: number; name: string }[] }>('/campaign-templates?perPage=100');
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-64 w-full rounded-card" /> : null;
  const a = data.item;
  const names = Object.fromEntries((tpl.data?.items ?? []).map((t) => [t.id, t.name]));
  const steps = asArr<Step>(a.steps);
  const cfg = asObj(a.trigger_config);
  const runCols: Column<Run>[] = [
    { key: 'lead', header: 'Lead', render: (r) => <Main title={r.lead_name ?? '—'} to={r.lead_id ? `/admin/leads/${r.lead_id}` : undefined} /> },
    { key: 'status', header: 'Status', render: (r) => <Status value={r.status} /> },
    { key: 'step', header: 'Reached', render: (r) => <Muted>{r.status === 'completed' ? 'All Steps' : `Step ${Math.min(r.step_index + 1, steps.length)} Of ${steps.length}`}</Muted> },
    { key: 'next', header: 'Next Step', render: (r) => (r.status === 'waiting' ? <DateTimeCell v={r.next_run_at} /> : <Muted>—</Muted>) },
    { key: 'started', header: 'Started', render: (r) => <DateCell v={r.created_at} /> },
    { key: 'log', header: '', render: (r) => <Button size="sm" variant="ghost" onClick={() => setLog(r)}>History</Button> },
  ];
  return (
    <>
      <Link to="/admin/automations" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> Automation Workflows</Link>
      <PageHeader title={a.name} description={a.description ?? undefined} eyebrow="Workflow"
        actions={can('automations.manage') ? <><ToggleButton a={a} onDone={reload} /><Button size="sm" variant="outline" icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setEditing(true)}>Edit</Button></> : undefined} />
      <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-4 lg:gap-3">
        <StatCard label="Status" value={Number(a.enabled) ? 'On' : 'Off'} icon={<Zap />} hint={TRIGGERS[a.trigger_type]?.label} />
        <StatCard label="Leads Entered" value={a.runs} icon={<Workflow />} hint="All Time" />
        <StatCard label="In Progress" value={a.active_runs} icon={<Clock3 />} hint="Waiting For A Step" />
        <StatCard label="Failed" value={a.failed_runs} icon={<Bell />} tone={a.failed_runs ? 'alert' : undefined} hint="See History" />
      </div>
      <div className="mb-5 grid gap-5 lg:grid-cols-[1fr_2fr]">
        <Panel title="Starts When">
          <p className="text-sm font-medium">{TRIGGERS[a.trigger_type]?.label}{a.trigger_type === 'lead_inactive' && cfg.days ? ` For ${cfg.days} Days` : ''}</p>
          <p className="mt-1 text-xs text-ink-soft">{TRIGGERS[a.trigger_type]?.blurb}</p>
          {!!(cfg.project_ids?.length || cfg.source_ids?.length || cfg.channels?.length) && <p className="mt-2 text-xs text-ink-muted">Only For Leads Matching The Chosen Projects, Sources Or Channels.</p>}
          {cfg.continue_when_closed && <p className="mt-2 text-xs text-ink-muted">Continues After The Lead Is Won Or Lost.</p>}
        </Panel>
        <Panel title="Steps">
          <ol className="space-y-2">
            {steps.map((s, i) => (
              <li key={i} className="flex items-start gap-2.5 text-sm">
                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-50 text-[0.72rem] font-semibold text-brand-700">{i + 1}</span>
                <span className="mt-0.5 text-ink-soft">{STEPS[s.type]?.icon}</span>
                <span className="min-w-0">{stepText(s, names)}</span>
              </li>
            ))}
          </ol>
        </Panel>
      </div>
      <div className="mb-2 flex items-baseline gap-2"><h2 className="font-display text-[0.95rem] font-semibold">Recent Leads</h2><span className="text-xs text-ink-soft">The Last 50 To Enter This Workflow</span></div>
      <DataTable caption="Recent Workflow Runs" columns={runCols} rows={data.recent_runs} loading={false} error={null} onRetry={reload} rowKey={(r) => r.id} empty={Number(a.enabled) ? 'No Lead Has Entered Yet.' : 'Switch The Workflow On To Start.'} />
      {editing && <AutomationDialog row={a} open onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
      <Modal open={!!log} onClose={() => setLog(null)} title={log?.lead_name ?? 'History'} description="What The Workflow Did For This Lead.">
        <ol className="space-y-2 text-sm">
          {asArr<{ at: string; entry: string }>(log?.log).map((x, i) => <li key={i} className="flex gap-3"><span className="w-32 shrink-0 tabular-nums text-ink-soft">{x.at.slice(0, 16)}</span><span>{x.entry}</span></li>)}
          {!asArr(log?.log).length && <li className="text-ink-muted">Nothing Yet.</li>}
        </ol>
      </Modal>
    </>
  );
}

export default AutomationsPage;
