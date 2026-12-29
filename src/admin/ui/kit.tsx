import { useEffect, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight, Download, Search } from 'lucide-react';
import { Link } from '@/lib/router';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { cn } from '@/lib/cn';
import { humanize } from '@/lib/format';
import type { ApiError } from '@/lib/api';

export function PageHeader({ title, description, actions, eyebrow }: { title: string; description?: string; actions?: ReactNode; eyebrow?: string }) {
  return (
    <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:items-end sm:justify-between lg:mb-5 lg:gap-3">
      <div className="min-w-0">
        {eyebrow && <p className="mb-1 text-[0.7rem] font-semibold tracking-[0.01em] text-brand-600">{eyebrow}</p>}
        <h1 className="font-display text-[1.45rem] font-semibold leading-tight tracking-tight">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-[0.84rem] text-ink-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 sm:max-w-[65%] sm:shrink-0 sm:justify-end">{actions}</div>}
    </div>
  );
}

export function Panel({ title, subtitle, children, actions, className, bodyClass }: { title?: string; subtitle?: string; children: ReactNode; actions?: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={cn('glass min-w-0 rounded-card', className)} aria-label={title}>
      {(title || actions) && (
        <div className="flex min-h-[3.25rem] items-center justify-between gap-3 px-5 pb-1 pt-4">
          <div className="min-w-0">
            {title && <h2 className="truncate font-display text-[0.95rem] font-semibold">{title}</h2>}
            {subtitle && <p className="truncate text-[0.75rem] text-ink-soft">{subtitle}</p>}
          </div>
          {actions}
        </div>
      )}
      <div className={bodyClass ?? 'px-5 pb-5 pt-3'}>{children}</div>
    </section>
  );
}

const GREEN = 'bg-emerald-50 text-emerald-800 ring-emerald-200';
const AMBER = 'bg-amber-50 text-amber-800 ring-amber-200';
const ORANGE = 'bg-orange-50 text-orange-800 ring-orange-200';
const BRAND = 'bg-brand-50 text-brand-700 ring-brand-200';
const GREY = 'bg-zinc-100 text-zinc-700 ring-zinc-200';
const RED = 'bg-red-50 text-red-800 ring-red-200';
const PILL: Record<string, string> = {
  // inventory
  available: GREEN, reserved: AMBER, on_hold: GREY, booked: 'bg-rose-50 text-rose-800 ring-rose-200', sold: BRAND, upcoming: BRAND, active: GREEN, completed: GREEN,
  // tasks, visits
  open: BRAND, in_progress: ORANGE, done: GREEN, cancelled: GREY, scheduled: BRAND, rescheduled: ORANGE, no_show: RED, overdue: RED,
  interested: GREEN, thinking: AMBER, not_interested: GREY,
  // quotations, bookings, payments
  draft: GREY, sent: BRAND, accepted: GREEN, rejected: RED, expired: GREY, agreement_signed: ORANGE, registered: GREEN, pending: AMBER, paid: GREEN,
  // pipeline & priority
  won: GREEN, lost: GREY, high: RED, medium: AMBER, low: GREY,
  // accounts
  income: GREEN, expense: RED,
  // channel partners & commissions
  approved: GREEN, suspended: RED,
  // campaigns & automations
  sending: ORANGE, paused: AMBER, queued: GREY, delivered: GREEN, read: GREEN, clicked: GREEN, replied: GREEN, failed: RED, skipped: GREY, waiting: AMBER,
};

export function Pill({ value, label }: { value: string | null | undefined; label?: string }) {
  if (!value) return <span className="text-ink-soft">—</span>;
  return <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[0.72rem] font-medium ring-1 ring-inset', PILL[value] ?? 'bg-stone-50 text-ink-muted ring-stone-200')}><span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" aria-hidden />{label ?? humanize(value)}</span>;
}

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  className?: string;
}

/** Responsive table: scrolls inside its own container on small screens, never the page. */
export function DataTable<T>({
  columns, rows, loading, error, onRetry, empty, rowKey, caption, highlight,
}: {
  columns: Column<T>[];
  rows: T[] | undefined;
  loading: boolean;
  error: ApiError | null;
  onRetry: () => void;
  empty: ReactNode;
  rowKey: (row: T) => string | number;
  caption: string;
  highlight?: string | number | null;
}) {
  if (error) return <ErrorState message={error.message} onRetry={onRetry} className="my-4" />;
  return (
    <div className="glass overflow-x-auto rounded-card">
      <table className="w-full min-w-[680px] border-collapse text-left text-[0.8125rem] lg:min-w-0">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="hairline border-b bg-white/40">
            {columns.map((c) => (
              <th key={c.key} scope="col" className={cn('whitespace-nowrap px-2.5 py-2.5 text-[0.7rem] font-semibold tracking-[0.01em] text-ink-soft first:pl-4 last:pr-4', c.className)}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-200/60">
          {loading && !rows?.length
            ? Array.from({ length: 6 }, (_, i) => (
                <tr key={i}>
                  {columns.map((c) => (
                    <td key={c.key} className="px-2.5 py-3 first:pl-4 last:pr-4">
                      <Skeleton className="h-4 w-full max-w-[10rem]" />
                    </td>
                  ))}
                </tr>
              ))
            : rows?.map((row) => (
                <tr key={rowKey(row)} className={cn('align-middle transition-colors hover:bg-white/60', highlight != null && String(rowKey(row)) === String(highlight) && 'bg-brand-50/70')}>
                  {columns.map((c) => (
                    <td key={c.key} className={cn('px-2.5 py-2.5 first:pl-4 last:pr-4', c.className)}>
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
      {!loading && rows?.length === 0 && <div className="hairline border-t">{empty}</div>}
      {loading && rows && rows.length > 0 && <p className="sr-only" role="status">Refreshing…</p>}
    </div>
  );
}

export function Pagination({ page, perPage, total, onPage }: { page: number; perPage: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (total === 0) return null;
  const from = (page - 1) * perPage + 1;
  const to = Math.min(total, page * perPage);
  return (
    <nav aria-label="Pagination" className="mt-3 flex items-center justify-between gap-3 text-[0.8rem]">
      <p className="text-ink-muted">
        Showing <span className="font-medium text-ink">{from}–{to}</span> Of <span className="font-medium text-ink">{total}</span>
      </p>
      <div className="flex gap-1">
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className="glass-input grid h-8 w-8 place-items-center rounded-plate hover:bg-white disabled:opacity-40" aria-label="Previous Page">
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </button>
        <span className="grid h-8 min-w-[4rem] place-items-center tabular-nums">
          {page} / {pages}
        </span>
        <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className="glass-input grid h-8 w-8 place-items-center rounded-plate hover:bg-white disabled:opacity-40" aria-label="Next Page">
          <ChevronRight className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </nav>
  );
}

/** Debounced search input. */
export function SearchBox({ value, onChange, placeholder = 'Search', label = 'Search' }: { value: string; onChange: (v: string) => void; placeholder?: string; label?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  useEffect(() => {
    if (v === value) return;
    const t = setTimeout(() => onChange(v), 300);
    return () => clearTimeout(t);
  }, [v, value, onChange]);
  return (
    <label className="relative col-span-2 block w-full sm:col-span-1 sm:w-64">
      <span className="sr-only">{label}</span>
      <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-ink-soft" aria-hidden />
      <input type="search" value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} className="glass-input h-9 w-full rounded-plate pl-9 pr-3 text-sm placeholder:text-ink-soft/80 focus:border-brand-500 focus:outline-none focus:ring-[3px] focus:ring-brand-500/15" />
    </label>
  );
}

export function FilterSelect({ label, value, onChange, options, allLabel = 'All' }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; allLabel?: string }) {
  return (
    <label className="block">
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="glass-input h-9 rounded-plate px-2.5 text-sm text-ink focus:border-brand-500 focus:outline-none focus:ring-[3px] focus:ring-brand-500/15 w-full sm:w-auto" aria-label={label}>
        <option value="">{allLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export const RANGES = [
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' },
  { value: 'month', label: 'This Month' },
  { value: '90d', label: 'Last 90 Days' },
  { value: '365d', label: 'Last 12 Months' },
  { value: 'year', label: 'This Year' },
  { value: 'custom', label: 'Custom Range' },
];

export interface RangeValue { range: string; from?: string; to?: string }

export function RangePicker({ value, onChange, allowAll }: { value: RangeValue; onChange: (v: RangeValue) => void; allowAll?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label>
        <span className="sr-only">Date Range</span>
        <select value={value.range} onChange={(e) => onChange({ ...value, range: e.target.value })} className="glass-input h-9 rounded-plate px-2.5 text-sm text-ink focus:border-brand-500 focus:outline-none focus:ring-[3px] focus:ring-brand-500/15" aria-label="Date Range">
          {allowAll && <option value="all">All Time</option>}
          {RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      {value.range === 'custom' && (
        <>
          <label className="text-sm">
            <span className="sr-only">From</span>
            <input type="date" value={value.from ?? ''} max={value.to} onChange={(e) => onChange({ ...value, from: e.target.value })} className="glass-input h-9 rounded-plate px-2.5 text-sm text-ink focus:border-brand-500 focus:outline-none focus:ring-[3px] focus:ring-brand-500/15" aria-label="From Date" />
          </label>
          <span className="text-ink-soft" aria-hidden>
            –
          </span>
          <label className="text-sm">
            <span className="sr-only">To</span>
            <input type="date" value={value.to ?? ''} min={value.from} onChange={(e) => onChange({ ...value, to: e.target.value })} className="glass-input h-9 rounded-plate px-2.5 text-sm text-ink focus:border-brand-500 focus:outline-none focus:ring-[3px] focus:ring-brand-500/15" aria-label="To Date" />
          </label>
        </>
      )}
    </div>
  );
}

/** Range params for the API; custom ranges only apply once both dates are set. */
export function rangeParams(v: RangeValue): Record<string, string | undefined> {
  if (v.range === 'custom') return v.from && v.to ? { range: 'custom', from: v.from, to: v.to } : { range: '30d' };
  return { range: v.range };
}

export function ExportButtons({ href, label = 'Export' }: { href: string; label?: string }) {
  const sep = href.includes('?') ? '&' : '?';
  return (
    <div className="flex gap-2">
      <a href={`${href}${sep}format=csv`} className="glass-input inline-flex h-9 items-center gap-1.5 rounded-plate px-3 text-sm font-medium text-ink-muted hover:bg-white hover:text-ink" aria-label={`${label} As CSV`}>
        <Download className="h-4 w-4" aria-hidden /> CSV
      </a>
      <a href={`${href}${sep}format=xlsx`} className="glass-input inline-flex h-9 items-center gap-1.5 rounded-plate px-3 text-sm font-medium text-ink-muted hover:bg-white hover:text-ink" aria-label={`${label} As Excel`}>
        <Download className="h-4 w-4" aria-hidden /> Excel
      </a>
    </div>
  );
}

/** Delta vs the previous period: signed, coloured by whether the direction is good, never colour alone (arrow + text). */
export function Delta({ now, before, goodWhenUp = true, suffix = 'Vs Previous Period' }: { now: number; before: number; goodWhenUp?: boolean; suffix?: string }) {
  if (!before && !now) return <span className="text-[0.72rem] text-ink-soft">No Change {suffix}</span>;
  const pct = before ? ((now - before) / Math.abs(before)) * 100 : 100;
  const up = pct >= 0;
  const good = up === goodWhenUp;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex max-w-full items-center gap-1 whitespace-nowrap text-[0.72rem] text-ink-soft lg:gap-1.5">
      <span className={cn('inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-px font-semibold ring-1 ring-inset lg:py-0.5', Math.abs(pct) < 0.5 ? 'bg-stone-50 text-ink-muted ring-stone-200' : good ? 'bg-emerald-50 text-emerald-700 ring-emerald-200/70' : 'bg-red-50 text-red-700 ring-red-200/70')}>
        <Icon className="h-3 w-3" aria-hidden />
        {up ? '+' : '−'}{Math.abs(pct) >= 1000 ? '999+' : Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}%
      </span>
      <span className="min-w-0 truncate">{suffix}</span>
    </span>
  );
}

/** Tiny trend line for stat tiles: de-emphasised history, the latest point marked. */
export function Sparkline({ data, className }: { data: number[]; className?: string }) {
  if (data.length < 2) return null;
  const W = 120;
  const H = 36;
  const max = Math.max(1, ...data);
  const min = Math.min(0, ...data);
  const x = (i: number) => (i / (data.length - 1)) * (W - 4) + 2;
  const y = (v: number) => H - 3 - ((v - min) / (max - min || 1)) * (H - 8);
  const d = data.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={cn('h-9 w-28', className)} aria-hidden preserveAspectRatio="none">
      <path d={`${d} L${x(data.length - 1)},${H} L${x(0)},${H} Z`} fill="#800000" fillOpacity="0.07" />
      <path d={d} fill="none" stroke="#C77A7A" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <circle cx={x(data.length - 1)} cy={y(data[data.length - 1])} r="2.5" fill="#800000" stroke="#fff" strokeWidth="1.5" />
    </svg>
  );
}

/**
 * KPI tile. Compact below 1024px (phones and tablets): tighter padding, smaller icon and number, one-line label and
 * hint — so two tiles sit side by side without empty space; full size from lg up.
 */
export function StatCard({ label, value, hint, tone, icon, delta, trend, to }: {
  label: string; value: ReactNode; hint?: ReactNode; tone?: 'alert'; icon?: ReactNode; delta?: ReactNode; trend?: number[]; to?: string;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2 lg:gap-3">
        <p className="min-w-0 truncate pt-0.5 text-[0.72rem] font-medium leading-tight text-ink-muted lg:pt-0 lg:text-[0.78rem]" title={label}>{label}</p>
        {icon && (
          <span className={cn('grid h-6 w-6 shrink-0 place-items-center rounded-lg ring-1 ring-inset [&_svg]:h-3.5 [&_svg]:w-3.5 lg:h-8 lg:w-8 lg:rounded-xl lg:[&_svg]:h-4 lg:[&_svg]:w-4', tone === 'alert' ? 'bg-red-50 text-red-600 ring-red-100' : 'bg-brand-50/80 text-brand-600 ring-brand-100')}>
            {icon}
          </span>
        )}
      </div>
      <div className="mt-1 flex items-end justify-between gap-2 lg:mt-2">
        <p className={cn('min-w-0 shrink-0 truncate whitespace-nowrap font-display text-[1.2rem] font-semibold leading-none tracking-tight tabular-nums sm:text-[1.3rem] lg:text-[1.6rem] [&_svg]:h-5 [&_svg]:w-5 lg:[&_svg]:h-6 lg:[&_svg]:w-6', tone === 'alert' ? 'text-red-700' : 'text-ink')}>{value}</p>
        {trend && <Sparkline data={trend} className="hidden h-7 min-w-0 max-w-[5rem] flex-1 sm:block lg:h-9 lg:max-w-[7rem]" />}
      </div>
      {(delta || hint) && <div className="mt-1.5 truncate text-[0.68rem] leading-tight text-ink-soft lg:mt-2.5 lg:text-[0.72rem] [&_span]:text-[0.66rem] lg:[&_span]:text-[0.72rem]">{delta ?? hint}</div>}
    </>
  );
  const cls = 'glass block min-w-0 rounded-2xl px-3 py-2.5 transition-shadow sm:px-3.5 lg:rounded-card lg:px-4 lg:py-3.5';
  return to ? <Link to={to} className={cn(cls, 'hover:shadow-raise focus-visible:outline-offset-2')}>{body}</Link> : <div className={cls}>{body}</div>;
}

export function NoResults({ filtered, what }: { filtered: boolean; what: string }) {
  return <EmptyState title={filtered ? `No ${what} Match These Filters` : `No ${what} Yet`} message={filtered ? 'Clear The Search Or Widen The Date Range.' : `New ${what} Will Appear Here As They Arrive.`} />;
}

/** Tabs for modules that group related screens; the active tab lives in the URL (?tab=) so it can be linked. */
export function ModuleTabs<T extends string>({ label, tabs, value, onChange }: { label: string; tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return (
    <div role="tablist" aria-label={label} className="glass mb-5 flex w-full max-w-full gap-1 overflow-x-auto rounded-full p-1 sm:w-fit">
      {tabs.map(([k, text]) => (
        <button
          key={k}
          type="button"
          role="tab"
          aria-selected={value === k}
          onClick={() => onChange(k)}
          className={cn('whitespace-nowrap rounded-full px-3.5 py-1.5 text-[0.82rem] font-medium transition-colors', value === k ? 'bg-white text-brand-700 shadow-sm ring-1 ring-brand-100' : 'text-ink-muted hover:bg-white/60 hover:text-ink')}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

