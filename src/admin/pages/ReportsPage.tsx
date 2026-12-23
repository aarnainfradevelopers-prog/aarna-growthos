import { BarChart3, Boxes, CalendarCheck2, Filter, IndianRupee, ListChecks, Megaphone, Trophy, Users } from 'lucide-react';
import { qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { label as fmt } from '../crm/labels';
import { ExportButtons, PageHeader, Panel, RangePicker, rangeParams, type RangeValue } from '../ui/kit';
import { BarList, GroupedBars, SERIES } from '../ui/Charts';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { useSearchParams } from '@/lib/router';
import { cn } from '@/lib/cn';
import { inr } from '@/lib/format';

interface Col { key: string; label: string; kind?: 'number' | 'money' | 'percent' }
interface Report { title: string; columns: Col[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> }

const REPORTS = [
  { key: 'lead-sources', title: 'Leads By Source', blurb: 'Volume And Conversion Per Source.', icon: Filter, ranged: true },
  { key: 'lead-campaigns', title: 'Leads By Campaign', blurb: 'Google Ads, LinkedIn And Website Campaigns To Bookings.', icon: Megaphone, ranged: true },
  { key: 'pipeline', title: 'Pipeline By Stage', blurb: 'Current Leads And Weighted Value.', icon: BarChart3, ranged: false },
  { key: 'sales-by-project', title: 'Sales By Project', blurb: 'Bookings, Value And Collections.', icon: IndianRupee, ranged: true },
  { key: 'sales-by-rep', title: 'Sales By Salesperson', blurb: 'Leads, Visits, Bookings Per Person.', icon: Trophy, ranged: true },
  { key: 'collections', title: 'Income & Expenses', blurb: 'Last 12 Months, Month By Month.', icon: IndianRupee, ranged: false },
  { key: 'inventory', title: 'Inventory Status', blurb: 'Available, Held, Booked And Sold.', icon: Boxes, ranged: false },
  { key: 'visits', title: 'Site Visits', blurb: 'Completion And Visit → Booking.', icon: CalendarCheck2, ranged: true },
  { key: 'tasks', title: 'Tasks & Follow-Ups', blurb: 'Open, Overdue And On-Time By Person.', icon: ListChecks, ranged: true },
] as const;

function cell(v: unknown, kind?: Col['kind']) {
  if (v === null || v === undefined || v === '') return '—';
  if (kind === 'money') return inr(Number(v));
  if (kind === 'percent') return `${Number(v).toLocaleString('en-IN')}%`;
  if (kind === 'number') return Number(v).toLocaleString('en-IN');
  return String(v);
}

export default function ReportsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const type = params.get('type') || 'lead-sources';
  const range: RangeValue = { range: params.get('range') || '90d', from: params.get('from') ?? undefined, to: params.get('to') ?? undefined };
  const meta = REPORTS.find((r) => r.key === type) ?? REPORTS[0];
  const query = qs(rangeParams(range));
  const { data, error, loading, reload } = useAdminQuery<Report>(`/reports/${meta.key}${query}`);
  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };

  const labelCol = data?.columns[0];
  const firstMoney = data?.columns.find((c) => c.kind === 'money');
  const firstNum = data?.columns.find((c) => c.kind === 'number');
  const chartCol = firstMoney ?? firstNum;
  const isMonthly = meta.key === 'collections';

  return (
    <>
      <PageHeader title="Reports & Analytics" description="Pick A Report, Set The Period And Export It As CSV Or Excel." actions={can('reports.export') && <ExportButtons href={`/api/admin/reports/${meta.key}/export${query}`} label={`Export ${meta.title}`} />} />
      <div className="mb-5 grid grid-cols-2 gap-2 md:grid-cols-4">
        {REPORTS.map((r) => (
          <button key={r.key} type="button" onClick={() => set({ type: r.key })} aria-pressed={r.key === meta.key}
            className={cn('glass flex items-start gap-3 rounded-card p-3 text-left transition-shadow hover:shadow-raise', r.key === meta.key && 'ring-2 ring-brand-400')}>
            <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-xl', r.key === meta.key ? 'bg-gradient-to-br from-brand-500 to-brand-600 text-white' : 'bg-brand-50 text-brand-600')}><r.icon className="h-4 w-4" aria-hidden /></span>
            <span className="min-w-0"><span className="block text-sm font-semibold text-ink">{r.title}</span><span className="block text-xs text-ink-soft">{r.blurb}</span></span>
          </button>
        ))}
      </div>
      <Panel
        title={data?.title ?? meta.title}
        subtitle={meta.ranged ? undefined : 'This Report Is Not Filtered By Date.'}
        actions={meta.ranged && <RangePicker value={range} onChange={(r) => set({ range: r.range, from: r.from, to: r.to })} allowAll />}
      >
        {error && <ErrorState message={error.message} onRetry={reload} />}
        {!data && loading && <Skeleton className="h-64 w-full rounded-card" />}
        {data && (
          <>
            {data.rows.length > 0 && chartCol && labelCol && (
              <div className="mb-5">
                {isMonthly ? (
                  <GroupedBars label={data.title} data={data.rows.map((r) => ({ label: String(r.month), values: [Number(r.income), Number(r.expense)] }))} series={[{ name: 'Income', color: SERIES[0] }, { name: 'Expenses', color: SERIES[1] }]} format={(v) => inr(v, true)} />
                ) : (
                  <BarList data={data.rows.slice(0, 10).map((r) => ({ label: String(r[labelCol.key]), value: Number(r[chartCol.key]) }))} format={(s) => s} valueFormat={(v) => cell(v, chartCol.kind)} />
                )}
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <caption className="sr-only">{data.title}</caption>
                <thead><tr className="border-b border-stone-200/70 text-[0.7rem] tracking-[0.01em] text-ink-soft">{data.columns.map((c) => <th key={c.key} scope="col" className={cn('px-3 py-2 font-semibold', c.kind ? 'text-right' : 'text-left')}>{c.label}</th>)}</tr></thead>
                <tbody className="divide-y divide-stone-200/60">
                  {data.rows.length === 0 && <tr><td colSpan={data.columns.length} className="px-3 py-8 text-center text-ink-muted">No Data For This Period.</td></tr>}
                  {data.rows.map((r, i) => (
                    <tr key={i} className="hover:bg-white/60">
                      {data.columns.map((c) => <td key={c.key} className={cn('px-3 py-2', c.kind ? 'text-right tabular-nums' : 'text-ink')}>{c.key === 'kind' ? fmt(String(r[c.key])) : cell(r[c.key], c.kind)}</td>)}
                    </tr>
                  ))}
                </tbody>
                {data.totals && data.rows.length > 0 && (
                  <tfoot><tr className="border-t-2 border-stone-300/70 font-semibold">{data.columns.map((c) => <td key={c.key} className={cn('px-3 py-2', c.kind ? 'text-right tabular-nums' : '')}>{c.key in data.totals! ? cell(data.totals![c.key], c.kind) : ''}</td>)}</tr></tfoot>
                )}
              </table>
            </div>
          </>
        )}
      </Panel>
      <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-soft"><Users className="h-3.5 w-3.5" aria-hidden /> Lead Reports Cover Only Your Own Leads Unless Your Role Can See All Leads.</p>
    </>
  );
}
