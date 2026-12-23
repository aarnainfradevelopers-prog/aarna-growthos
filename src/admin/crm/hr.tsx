import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** Shared vocabulary for the employee & payroll screens. */
export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'contract', 'intern'] as const;
export const EMPLOYEE_STATUS = ['active', 'on_notice', 'exited'] as const;

export interface DayCell { date: string; code: string; check_in?: string | null; check_out?: string | null; late_minutes?: number; work_minutes?: number | null; leave?: string | null; leave_days?: number; holiday?: string | null }
export interface MonthSummary {
  employee_id: number; employed_days: number; present: number; half_days: number; absent: number; incomplete: number; paid_leave: number; unpaid_leave: number;
  off: number; future: number; late_count: number; late_minutes: number; work_minutes: number; days: DayCell[];
}

/** One style per day code; every cell also carries a letter, so colour is never the only cue. */
export const DAY_STYLE: Record<string, { label: string; short: string; cls: string }> = {
  present: { label: 'Present', short: 'P', cls: 'bg-emerald-100 text-emerald-900 ring-emerald-300' },
  in: { label: 'Checked In', short: 'In', cls: 'bg-emerald-50 text-emerald-800 ring-emerald-400' },
  half_day: { label: 'Half Day', short: '½', cls: 'bg-amber-100 text-amber-900 ring-amber-300' },
  absent: { label: 'Absent', short: 'A', cls: 'bg-red-100 text-red-800 ring-red-300' },
  incomplete: { label: 'Missing Check-Out', short: 'M', cls: 'bg-orange-100 text-orange-900 ring-orange-300' },
  leave: { label: 'Leave', short: 'L', cls: 'bg-fuchsia-100 text-fuchsia-900 ring-fuchsia-300' },
  weekly_off: { label: 'Weekly Off', short: 'W', cls: 'bg-stone-100 text-stone-500 ring-stone-200' },
  holiday: { label: 'Holiday', short: 'H', cls: 'bg-gold-soft/40 text-amber-900 ring-amber-200' },
  future: { label: 'Upcoming', short: '', cls: 'bg-white/60 text-ink-soft ring-stone-200' },
  na: { label: 'Not Employed', short: '–', cls: 'bg-transparent text-ink-soft/60 ring-transparent' },
};
export const LEGEND_CODES = ['present', 'half_day', 'absent', 'incomplete', 'leave', 'weekly_off', 'holiday'];

export const hhmm = (ts: string | null | undefined) => (ts ? String(ts).slice(11, 16) : '—');
export const hours = (min: number | null | undefined) => (min === null || min === undefined ? '—' : `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`);
export const thisMonth = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
export const todayStr = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const monthName = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
export const shiftMonth = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

export function Legend({ codes = LEGEND_CODES }: { codes?: string[] }) {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted" aria-label="Legend">
      {codes.map((c) => (
        <li key={c} className="flex items-center gap-1.5">
          <span className={cn('grid h-4 min-w-4 place-items-center rounded px-0.5 text-[0.6rem] font-semibold ring-1 ring-inset', DAY_STYLE[c].cls)} aria-hidden>{DAY_STYLE[c].short}</span>
          {DAY_STYLE[c].label}
        </li>
      ))}
    </ul>
  );
}

export function MonthPicker({ value, onChange, max }: { value: string; onChange: (v: string) => void; max?: string }) {
  return (
    <div className="glass-input inline-flex h-9 items-center rounded-plate">
      <button type="button" onClick={() => onChange(shiftMonth(value, -1))} className="h-full px-2.5 text-ink-muted hover:text-ink" aria-label="Previous Month">‹</button>
      <input type="month" value={value} max={max} onChange={(e) => e.target.value && onChange(e.target.value)} aria-label="Month" className="h-full bg-transparent px-1 text-sm focus:outline-none" />
      <button type="button" disabled={!!max && value >= max} onClick={() => onChange(shiftMonth(value, 1))} className="h-full px-2.5 text-ink-muted hover:text-ink disabled:opacity-30" aria-label="Next Month">›</button>
    </div>
  );
}

/** Month calendar of one employee's days. */
export function MonthCalendar({ month, days, onPick, render }: { month: string; days: DayCell[]; onPick?: (d: DayCell) => void; render?: (d: DayCell) => ReactNode }) {
  const first = new Date(`${month}-01T00:00:00Z`).getUTCDay();
  const pad = (first + 6) % 7; // weeks start on Monday
  return (
    <div>
      <div className="grid grid-cols-7 gap-1.5 text-center text-[0.68rem] font-semibold tracking-[0.01em] text-ink-soft">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <span key={d}>{d}</span>)}
      </div>
      <ol className="mt-1.5 grid grid-cols-7 gap-1.5">
        {Array.from({ length: pad }, (_, i) => <li key={`p${i}`} aria-hidden />)}
        {days.map((d) => {
          const s = DAY_STYLE[d.code] ?? DAY_STYLE.future;
          const body = (
            <>
              <span className="flex items-center justify-between text-[0.7rem]">
                <span className="font-semibold">{Number(d.date.slice(8))}</span>
                <span className="font-semibold opacity-80">{d.code === 'leave' ? d.leave ?? 'L' : s.short}</span>
              </span>
              {render ? render(d) : (
                <span className="mt-0.5 block truncate text-[0.62rem] opacity-80">
                  {d.check_in ? `${hhmm(d.check_in)}–${d.check_out ? hhmm(d.check_out) : '…'}` : d.holiday ?? (d.code === 'leave' ? `${d.leave_days === 0.5 ? 'Half-Day ' : ''}Leave` : '')}
                </span>
              )}
              {!!d.late_minutes && <span className="block text-[0.6rem] font-semibold text-red-700">Late {d.late_minutes}m</span>}
            </>
          );
          const cls = cn('block h-full min-h-[3.6rem] w-full rounded-lg p-1.5 text-left ring-1 ring-inset', s.cls);
          return (
            <li key={d.date} title={`${d.date}: ${s.label}`}>
              {onPick ? <button type="button" onClick={() => onPick(d)} className={cn(cls, 'transition-shadow hover:shadow-raise')}>{body}</button> : <div className={cls}>{body}</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Small summary chips for a month. */
export function SummaryChips({ s }: { s: MonthSummary }) {
  const items: [string, number | string, string][] = [
    ['Present', s.present, 'present'], ['Absent', s.absent, 'absent'], ['Half Days', s.half_days, 'half_day'], ['Missing Check-Out', s.incomplete, 'incomplete'],
    ['Paid Leave', s.paid_leave, 'leave'], ['Unpaid Leave', s.unpaid_leave, 'leave'], ['Late Arrivals', s.late_count, 'absent'], ['Hours', hours(s.work_minutes), 'weekly_off'],
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map(([k, v]) => (
        <div key={k} className="rounded-xl bg-white/70 px-3 py-2 ring-1 ring-inset ring-stone-200/70">
          <dt className="text-[0.7rem] text-ink-soft">{k}</dt>
          <dd className="font-display text-lg font-semibold tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
