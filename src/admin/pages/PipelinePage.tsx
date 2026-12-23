import { useState, type DragEvent } from 'react';
import { CalendarClock, GripVertical } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation } from '../useAdmin';
import { budget } from '../crm/cells';
import { useUserFilterOptions } from '../crm/fields';
import { idOptions, useOptions, type Stage } from '../crm/options';
import { FilterSelect, PageHeader, SearchBox } from '../ui/kit';
import { LostDialog } from './LeadDetailPage';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link } from '@/lib/router';
import { cn } from '@/lib/cn';
import { formatDateTime, inr, parseDate, timeAgo } from '@/lib/format';

interface Card {
  id: number; name: string; phone: string; priority: string; budget_min: number | null; budget_max: number | null; stage_id: number;
  assigned_name: string | null; project_name: string | null; next_task_at: string | null; last_activity_at: string | null;
}
interface Column extends Stage { count: number; value: number; weighted: number; leads: Card[] }

const PRIORITY_DOT: Record<string, string> = { high: 'bg-red-500', medium: 'bg-amber-400', low: 'bg-stone-300' };

export default function PipelinePage() {
  const { can } = useAuth();
  const o = useOptions();
  const users = useUserFilterOptions(false);
  const [f, setF] = useState({ q: '', project: '', source: '', assigned: '' });
  const { data, error, loading, reload, setData } = useAdminQuery<{ stages: Column[] }>(`/pipeline${qs(f)}`);
  const [dragId, setDragId] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [lost, setLost] = useState<{ stage: Stage; lead: number } | null>(null);
  const { busy, run } = useMutation();
  const canMove = can('leads.edit');

  const move = async (leadId: number, stage: Stage, reason?: string) => {
    const from = data?.stages.find((s) => s.leads.some((l) => l.id === leadId));
    if (!from || from.id === stage.id) return;
    if (stage.kind === 'lost' && !reason) {
      setLost({ stage, lead: leadId });
      return;
    }
    // Optimistic move, then refresh totals from the server.
    setData((d) => {
      if (!d) return d as unknown as { stages: Column[] };
      const card = from.leads.find((l) => l.id === leadId)!;
      return { stages: d.stages.map((s) => (s.id === from.id ? { ...s, leads: s.leads.filter((l) => l.id !== leadId), count: s.count - 1 } : s.id === stage.id ? { ...s, leads: [{ ...card, stage_id: stage.id }, ...s.leads], count: s.count + 1 } : s)) };
    });
    const ok = await run(() => adminApi.post(`/leads/${leadId}/stage`, { stage_id: stage.id, lost_reason: reason }), `Moved To ${stage.name}.`);
    setLost(null);
    reload();
    void ok;
  };

  const onDrop = (e: DragEvent, stage: Stage) => {
    e.preventDefault();
    setOver(null);
    const id = Number(e.dataTransfer.getData('text/plain') || dragId);
    setDragId(null);
    if (id) move(id, stage);
  };

  const openValue = data?.stages.filter((s) => s.kind === 'open').reduce((a, s) => a + s.value, 0) ?? 0;
  const weighted = data?.stages.filter((s) => s.kind === 'open').reduce((a, s) => a + s.weighted, 0) ?? 0;

  return (
    <>
      <PageHeader
        title="Lead Pipeline"
        description={data ? `${data.stages.filter((s) => s.kind === 'open').reduce((a, s) => a + s.count, 0)} Open Leads · ${inr(openValue, true)} In Budgets · ${inr(weighted, true)} Weighted By Stage Probability` : 'Drag Leads Between Stages As They Progress.'}
      />
      <div className="filter-bar mb-4" style={{ ['--fb-cols' as string]: 4 }}>
        <SearchBox value={f.q} onChange={(q) => setF((s) => ({ ...s, q }))} placeholder="Name, Phone Or Email" label="Search Pipeline" />
        <FilterSelect label="Project" value={f.project} onChange={(project) => setF((s) => ({ ...s, project }))} options={idOptions(o.projects)} allLabel="All Projects" />
        <FilterSelect label="Source" value={f.source} onChange={(source) => setF((s) => ({ ...s, source }))} options={idOptions(o.sources)} allLabel="All Sources" />
        {can('leads.view_all') && <FilterSelect label="Assigned" value={f.assigned} onChange={(assigned) => setF((s) => ({ ...s, assigned }))} options={users} allLabel="Everyone" />}
      </div>
      {error && <ErrorState message={error.message} onRetry={reload} />}
      {!data && loading && <div className="flex gap-3 overflow-hidden">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-96 w-72 shrink-0 rounded-card" />)}</div>}
      {data && (
        <div className="-mx-3 overflow-x-auto px-3 pb-3 sm:-mx-5 sm:px-5 md:ml-0 md:pl-0">
          <div className="flex min-w-max gap-3">
            {data.stages.map((s) => (
              <section
                key={s.id}
                aria-label={`${s.name}: ${s.count} Leads`}
                onDragOver={(e) => { if (canMove) { e.preventDefault(); setOver(s.id); } }}
                onDragLeave={() => setOver((x) => (x === s.id ? null : x))}
                onDrop={(e) => onDrop(e, s)}
                className={cn('glass flex w-[17.5rem] shrink-0 flex-col rounded-card transition-shadow', over === s.id && 'ring-2 ring-brand-400')}
              >
                <header className="px-3.5 pb-2 pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden />
                      <span className="truncate">{s.name}</span>
                    </h2>
                    <span className="rounded-full bg-white/80 px-2 py-0.5 text-xs font-semibold tabular-nums ring-1 ring-inset ring-stone-200">{s.count}</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-soft">{s.kind === 'open' ? `${inr(s.value, true)} · ${s.probability}% Likely` : s.kind === 'won' ? `${inr(s.value, true)} · Last 90 Days` : 'Last 90 Days'}</p>
                </header>
                <ol className="flex max-h-[calc(100dvh-17rem)] min-h-[8rem] flex-col gap-2 overflow-y-auto px-2.5 pb-3">
                  {s.leads.length === 0 && <li className="rounded-xl border border-dashed border-stone-300/80 px-3 py-6 text-center text-xs text-ink-soft">{canMove ? 'Drop A Lead Here' : 'No Leads'}</li>}
                  {s.leads.map((l) => {
                    const due = parseDate(l.next_task_at);
                    return (
                      <li
                        key={l.id}
                        draggable={canMove}
                        onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(l.id)); e.dataTransfer.effectAllowed = 'move'; setDragId(l.id); }}
                        onDragEnd={() => setDragId(null)}
                        className={cn('group rounded-xl bg-white/85 p-3 shadow-sm ring-1 ring-inset ring-stone-200/80 transition-all hover:shadow-raise', dragId === l.id && 'opacity-50', canMove && 'cursor-grab active:cursor-grabbing')}
                      >
                        <div className="flex items-start gap-2">
                          <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', PRIORITY_DOT[l.priority])} title={`${l.priority} Priority`} aria-label={`${l.priority} Priority`} />
                          <div className="min-w-0 flex-1">
                            <Link to={`/admin/leads/${l.id}`} className="block truncate text-sm font-semibold text-ink hover:text-brand-700">{l.name}</Link>
                            <p className="truncate text-xs text-ink-muted">{[l.project_name, budget(l.budget_min, l.budget_max)].filter(Boolean).join(' · ') || 'No Preference Yet'}</p>
                          </div>
                          {canMove && <GripVertical className="h-4 w-4 shrink-0 text-ink-soft/60 opacity-0 group-hover:opacity-100" aria-hidden />}
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-2 text-[0.7rem] text-ink-soft">
                          <span className="truncate">{l.assigned_name ?? 'Unassigned'}</span>
                          {due ? (
                            <span className={cn('inline-flex shrink-0 items-center gap-1', due.getTime() < Date.now() && 'font-semibold text-red-700')}>
                              <CalendarClock className="h-3 w-3" aria-hidden />{formatDateTime(l.next_task_at)}
                            </span>
                          ) : (
                            <span className="shrink-0">{timeAgo(l.last_activity_at)}</span>
                          )}
                        </div>
                        {canMove && (
                          <label className="mt-2 block">
                            <span className="sr-only">Move {l.name} To Stage</span>
                            <select value={s.id} disabled={busy} onChange={(e) => { const st = data.stages.find((x) => x.id === Number(e.target.value)); if (st) move(l.id, st); }} className="w-full rounded-lg border border-stone-200 bg-white/70 px-2 py-1 text-[0.72rem] text-ink-muted focus:border-brand-400 focus:outline-none">
                              {data.stages.map((x) => <option key={x.id} value={x.id}>{x.id === s.id ? `Stage: ${x.name}` : `Move To ${x.name}`}</option>)}
                            </select>
                          </label>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        </div>
      )}
      <LostDialog stage={lost?.stage ?? null} busy={busy} onCancel={() => setLost(null)} onConfirm={(reason) => lost && move(lost.lead, lost.stage, reason)} />
    </>
  );
}
