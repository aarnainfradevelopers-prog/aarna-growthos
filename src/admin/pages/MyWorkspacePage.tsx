import { useEffect, useLayoutEffect, useState, type FormEvent } from 'react';
import { CalendarCheck2, CalendarX2, Clock, Download, LogIn, LogOut, Send, UserX } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation } from '../useAdmin';
import { DateCell, Money, Status } from '../crm/cells';
import { hhmm, hours, Legend, MonthCalendar, monthName, MonthPicker, SummaryChips, thisMonth, todayStr, type DayCell, type MonthSummary } from '../crm/hr';
import { ModuleTabs, PageHeader, Panel } from '../ui/kit';
import { useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useSearchParams } from '@/lib/router';
import { cn } from '@/lib/cn';

interface Overview {
  employee: { id: number; employee_code: string; name: string; department_name: string | null; designation: string | null; manager_name: string | null; joining_date: string; status: string } | null;
  today: { date: string; record: { check_in: string | null; check_out: string | null; status: string; late_minutes: number; work_minutes: number | null; leave_days: number } | null; holiday: string | null; weekly_off: boolean };
  office: { start: string; end: string; grace: number; full_day_hours: number; half_day_hours: number };
  pending: { leave: number; corrections: number };
}
interface LeaveType { id: number; code: string; name: string; is_paid: boolean; monthly_credit: number; carry_forward: boolean }
interface MonthBal { month: string; credited: number; used: number; pending: number; available: number; lapsed: number }
export interface LeaveReq { id: number; type_name: string; type_code: string; from_date: string; to_date: string; half_day: boolean; days: number; reason: string; status: string; decided_by_name: string | null; decision_note: string | null; created_at: string }

type Tab = 'today' | 'attendance' | 'leave' | 'payslips';

export default function MyWorkspacePage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'today';
  const { data, error, loading, reload } = useAdminQuery<Overview>('/me');
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-72 w-full rounded-card" /> : null;
  if (!data.employee) {
    return (
      <>
        <PageHeader title="My Workspace" description="Attendance, Leave And Payslips." />
        <div className="glass rounded-card">
          <EmptyState icon={<UserX className="h-6 w-6" aria-hidden />} title="Your Login Isn’t Linked To An Employee Profile" message={`Ask HR To Link ${user?.email} To Your Employee Record In Employees. Your Approvals Still Appear Under Leave And Attendance.`} />
        </div>
        {(data.pending.leave > 0 || data.pending.corrections > 0) && <Approvals pending={data.pending} />}
      </>
    );
  }
  const e = data.employee;
  return (
    <>
      <PageHeader eyebrow={`${e.employee_code} · ${[e.designation, e.department_name].filter(Boolean).join(' · ')}`} title="My Workspace" description={e.manager_name ? `Reports To ${e.manager_name}.` : 'Attendance, Leave And Payslips.'} />
      {(data.pending.leave > 0 || data.pending.corrections > 0) && <Approvals pending={data.pending} />}
      <ModuleTabs label="My Workspace" tabs={[['today', 'Today'], ['attendance', 'My Attendance'], ['leave', 'My Leave'], ['payslips', 'My Payslips']]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'today' && <Today o={data} onChanged={reload} />}
      {tab === 'attendance' && <MyAttendance />}
      {tab === 'leave' && <MyLeave />}
      {tab === 'payslips' && <MyPayslips />}
    </>
  );
}

function Approvals({ pending }: { pending: Overview['pending'] }) {
  return (
    <div className="glass mb-5 flex flex-wrap items-center gap-3 rounded-card px-4 py-3 text-sm">
      <span className="font-semibold">Waiting For You:</span>
      {pending.leave > 0 && <Link to="/admin/leave?status=pending" className="rounded-full bg-amber-50 px-3 py-1 font-medium text-amber-900 ring-1 ring-amber-200 hover:bg-amber-100">{pending.leave} Leave Request{pending.leave === 1 ? '' : 's'}</Link>}
      {pending.corrections > 0 && <Link to="/admin/attendance?tab=corrections" className="rounded-full bg-orange-50 px-3 py-1 font-medium text-orange-900 ring-1 ring-orange-200 hover:bg-orange-100">{pending.corrections} Attendance Correction{pending.corrections === 1 ? '' : 's'}</Link>}
    </div>
  );
}

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function Today({ o, onChanged }: { o: Overview; onChanged: () => void }) {
  const now = useClock();
  const { busy, run } = useMutation();
  const r = o.today.record;
  const fullLeave = r?.status === 'on_leave' && Number(r.leave_days) >= 1;
  const elapsed = r?.check_in && !r.check_out ? Math.max(0, Math.round((now.getTime() - new Date(`${r.check_in.replace(' ', 'T')}+05:30`).getTime()) / 60000)) : r?.work_minutes ?? null;
  const act = async (path: string, msg: string) => (await run(() => adminApi.post(path), msg)) !== undefined && onChanged();
  return (
    <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
      <Panel title="Attendance Today" subtitle={new Date(`${o.today.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}>
        <div className="flex flex-col items-center gap-4 py-4 text-center">
          <p className="font-display text-5xl font-semibold tabular-nums tracking-tight">{now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' })}</p>
          <p className="text-sm text-ink-muted">Office Hours {o.office.start}–{o.office.end} · Late After {o.office.grace} min Grace</p>
          {(o.today.holiday || o.today.weekly_off) && !r?.check_in && <p className="rounded-full bg-amber-50 px-3 py-1 text-sm text-amber-900 ring-1 ring-amber-200">{o.today.holiday ? `Holiday: ${o.today.holiday}` : 'Weekly Off'} — Check In Only If You Are Working.</p>}
          {fullLeave ? (
            <p className="rounded-full bg-fuchsia-50 px-4 py-2 text-sm font-medium text-fuchsia-900 ring-1 ring-fuchsia-200">You Are On Approved Leave Today.</p>
          ) : !r?.check_in ? (
            <Button size="lg" loading={busy} icon={<LogIn className="h-5 w-5" aria-hidden />} onClick={() => act('/me/check-in', 'Checked In. Have A Good Day!')}>Check In</Button>
          ) : !r.check_out ? (
            <Button size="lg" variant="accent" loading={busy} icon={<LogOut className="h-5 w-5" aria-hidden />} onClick={() => act('/me/check-out', 'Checked Out.')}>Check Out</Button>
          ) : (
            <p className="rounded-full bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-900 ring-1 ring-emerald-200">Day Complete — See You Tomorrow.</p>
          )}
          <dl className="grid w-full max-w-md grid-cols-3 gap-2 text-left">
            {[['Check-In', hhmm(r?.check_in)], ['Check-Out', hhmm(r?.check_out)], ['Worked', hours(elapsed)]].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-white/70 px-3 py-2 ring-1 ring-inset ring-stone-200/70"><dt className="text-[0.7rem] text-ink-soft">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>
            ))}
          </dl>
          {!!r?.late_minutes && <p className="text-sm font-medium text-red-700">Checked In {r.late_minutes} Minutes Late.</p>}
        </div>
      </Panel>
      <Panel title="How Attendance Works">
        <ul className="space-y-2.5 text-sm text-ink-muted">
          <li className="flex gap-2"><Clock className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden /><span>A Full Day Is {o.office.full_day_hours} Hours; At Least {o.office.half_day_hours} Hours Counts As A Half Day.</span></li>
          <li className="flex gap-2"><CalendarX2 className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden /><span>Forgot To Check In Or Out? Request A Correction From <b className="font-medium text-ink">My Attendance</b>; A Missing Check-Out Counts As Absent Until It Is Corrected.</span></li>
          <li className="flex gap-2"><CalendarCheck2 className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" aria-hidden /><span>You Get 1 Paid Leave Every Month (12 A Year). Use It In That Month — Unused Monthly Leave Doesn’t Carry Forward.</span></li>
        </ul>
      </Panel>
    </div>
  );
}

function MyAttendance() {
  const [month, setMonth] = useState(thisMonth());
  const { data, error, reload } = useAdminQuery<{ summary: MonthSummary | null; corrections: { id: number; work_date: string; check_in: string | null; check_out: string | null; reason: string; status: string; review_note: string | null; reviewed_by_name: string | null }[] }>(`/me/attendance?month=${month}`);
  const [fix, setFix] = useState<DayCell | null>(null);
  const { run } = useMutation();
  const canFix = (d: DayCell) => d.date <= todayStr() && !['na', 'future', 'leave'].includes(d.code);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MonthPicker value={month} onChange={setMonth} max={thisMonth()} />
        <Legend />
      </div>
      {error && <ErrorState message={error.message} onRetry={reload} />}
      {data?.summary && (
        <>
          <SummaryChips s={data.summary} />
          <Panel title={monthName(month)} subtitle="Select A Day To Request A Correction For A Forgotten Check-In Or Check-Out">
            <MonthCalendar month={month} days={data.summary.days} onPick={(d) => canFix(d) && setFix(d)} />
          </Panel>
        </>
      )}
      {data && data.corrections.length > 0 && (
        <Panel title="Correction Requests" bodyClass="px-2 pb-3 pt-1">
          <ul className="divide-y divide-stone-200/60 text-sm">
            {data.corrections.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0"><p className="font-medium"><DateCell v={c.work_date} /> · {[c.check_in && `in ${hhmm(c.check_in)}`, c.check_out && `out ${hhmm(c.check_out)}`].filter(Boolean).join(', ')}</p><p className="text-xs text-ink-soft">{c.reason}{c.review_note ? ` · ${c.reviewed_by_name}: ${c.review_note}` : ''}</p></div>
                <span className="flex items-center gap-2"><Status value={c.status} />{c.status === 'pending' && <button type="button" className="text-xs text-ink-soft hover:text-red-700" onClick={async () => (await run(() => adminApi.post(`/me/corrections/${c.id}/cancel`), 'Request Cancelled.')) !== undefined && reload()}>Cancel</button>}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <CorrectionDialog day={fix} onClose={() => setFix(null)} onSaved={() => { setFix(null); reload(); }} />
    </div>
  );
}

function CorrectionDialog({ day, onClose, onSaved }: { day: DayCell | null; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ check_in: day?.check_in ? hhmm(day.check_in) : '', check_out: day?.check_out ? hhmm(day.check_out) : '', reason: '' });
  const { errors, busy, save } = useSave();
  // Layout effect: the new day's times are in place before the dialog is painted (no flash of the previous day).
  useLayoutEffect(() => {
    if (day) setV({ check_in: day.check_in ? hhmm(day.check_in) : '', check_out: day.check_out ? hhmm(day.check_out) : '', reason: '' });
  }, [day]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save(() => adminApi.post('/me/corrections', { work_date: day!.date, ...(v.check_in ? { check_in: v.check_in } : {}), ...(v.check_out ? { check_out: v.check_out } : {}), reason: v.reason }), 'Correction Requested. HR Will Review It.')) onSaved();
  };
  return (
    <Modal open={!!day} onClose={onClose} title="Request An Attendance Correction" description={day ? new Date(`${day.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }) : undefined}>
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Input label="Check-In" type="time" value={v.check_in} onChange={(e) => setV((s) => ({ ...s, check_in: e.target.value }))} error={errors.check_in} />
          <Input label="Check-Out" type="time" value={v.check_out} onChange={(e) => setV((s) => ({ ...s, check_out: e.target.value }))} error={errors.check_out} />
        </div>
        <Textarea label="Reason" required rows={2} value={v.reason} onChange={(e) => setV((s) => ({ ...s, reason: e.target.value }))} error={errors.reason} placeholder="E.g. Forgot To Check Out After The Client Meeting" />
        {errors.work_date && <p className="text-sm text-red-700">{errors.work_date}</p>}
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy} icon={<Send className="h-4 w-4" aria-hidden />}>Send Request</Button></div>
      </form>
    </Modal>
  );
}

export function LeaveBalanceStrip({ months, type }: { months: MonthBal[]; type: LeaveType }) {
  const cur = thisMonth();
  const current = months.find((m) => m.month === cur);
  const used = months.reduce((a, m) => a + m.used, 0);
  const lapsed = months.reduce((a, m) => a + m.lapsed, 0);
  const entitlement = months.reduce((a, m) => a + m.credited, 0);
  return (
    <div>
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[['Available This Month', current?.available ?? 0, true], ['Used This Year', used, false], ['Lapsed (Unused)', lapsed, false], ['Entitlement This Year', entitlement, false]].map(([k, v, hi]) => (
          <div key={String(k)} className={cn('rounded-xl px-3 py-2 ring-1 ring-inset', hi ? 'bg-brand-50 ring-brand-200' : 'bg-white/70 ring-stone-200/70')}>
            <p className="text-[0.7rem] text-ink-soft">{k}</p><p className="font-display text-xl font-semibold tabular-nums">{v as number}</p>
          </div>
        ))}
      </div>
      <ol className="grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-12" aria-label={`${type.name} By Month`}>
        {months.map((m) => {
          const past = m.month < cur;
          const state = m.credited === 0 ? 'na' : m.used >= m.credited ? 'used' : past ? 'lapsed' : m.month === cur ? 'available' : 'upcoming';
          const cls = { na: 'bg-transparent text-ink-soft/60 ring-stone-200', used: 'bg-fuchsia-100 text-fuchsia-900 ring-fuchsia-300', lapsed: 'bg-stone-100 text-stone-500 ring-stone-200 line-through', available: 'bg-emerald-100 text-emerald-900 ring-emerald-300', upcoming: 'bg-white/70 text-ink-muted ring-stone-200' }[state];
          return (
            <li key={m.month} className={cn('rounded-lg px-2 py-1.5 text-center ring-1 ring-inset', cls)} title={`${monthName(m.month)}: credited ${m.credited}, Used ${m.used}${m.pending ? ` (${m.pending} Pending)` : ''}${m.lapsed ? `, Lapsed ${m.lapsed}` : ''}`}>
              <span className="block text-[0.68rem] font-semibold">{new Date(`${m.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short' })}</span>
              <span className="block text-[0.68rem]">{state === 'na' ? '–' : state === 'used' ? `Used ${m.used}` : state === 'lapsed' ? 'Lapsed' : state === 'available' ? `${m.available} Left` : `${m.credited}`}</span>
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-xs text-ink-soft">{type.monthly_credit} {type.name.toLowerCase()} Credited Every Month{type.carry_forward ? '; Unused Days Carry Forward Within The Year.' : '; Unused Monthly Credit Lapses At The End Of The Month (No Carry-Forward).'}</p>
    </div>
  );
}

function MyLeave() {
  const year = new Date().getFullYear();
  const { data, error, reload } = useAdminQuery<{ types: LeaveType[]; balances: { type: LeaveType; months: MonthBal[] }[]; requests: LeaveReq[] }>(`/me/leave?year=${year}`);
  const [apply, setApply] = useState(false);
  const { run } = useMutation();
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  if (!data) return <Skeleton className="h-64 w-full rounded-card" />;
  return (
    <div className="space-y-5">
      {data.balances.map((b) => (
        <Panel key={b.type.id} title={`${b.type.name} — ${year}`} actions={<Button size="sm" onClick={() => setApply(true)}>Apply For Leave</Button>}>
          <LeaveBalanceStrip months={b.months} type={b.type} />
        </Panel>
      ))}
      <Panel title="My Leave Requests" bodyClass="px-2 pb-3 pt-1" actions={!data.balances.length ? <Button size="sm" onClick={() => setApply(true)}>Apply For Leave</Button> : undefined}>
        {data.requests.length === 0 ? <p className="px-3 py-6 text-center text-sm text-ink-muted">No Leave Requests Yet.</p> : (
          <ul className="divide-y divide-stone-200/60 text-sm">
            {data.requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="font-medium">{r.type_name} · {r.days} Day{r.days === 1 ? '' : 's'} <span className="font-normal text-ink-muted">({r.from_date}{r.to_date !== r.from_date ? ` → ${r.to_date}` : ''}{r.half_day ? ', Half Day' : ''})</span></p>
                  <p className="text-xs text-ink-soft">{r.reason}{r.decided_by_name ? ` · ${r.status} By ${r.decided_by_name}` : ''}{r.decision_note ? `: ${r.decision_note}` : ''}</p>
                </div>
                <span className="flex items-center gap-2">
                  <Status value={r.status} />
                  {(r.status === 'pending' || (r.status === 'approved' && r.from_date > todayStr())) && (
                    <button type="button" className="text-xs text-ink-soft hover:text-red-700" onClick={async () => (await run(() => adminApi.post(`/me/leave/${r.id}/cancel`), 'Leave Cancelled.')) !== undefined && reload()}>Cancel</button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <ApplyLeaveDialog open={apply} types={data.types} onClose={() => setApply(false)} onSaved={() => { setApply(false); reload(); }} path="/me/leave" />
    </div>
  );
}

export function ApplyLeaveDialog({ open, types, onClose, onSaved, path, employeePicker }: { open: boolean; types: LeaveType[]; onClose: () => void; onSaved: () => void; path: string; employeePicker?: (v: string, set: (x: string) => void, err?: string) => React.ReactNode }) {
  const [v, setV] = useState({ employee_id: '', leave_type_id: '', from_date: todayStr(), to_date: todayStr(), half_day: false, reason: '' });
  const { errors, busy, save } = useSave();
  useLayoutEffect(() => {
    if (open) setV((s) => ({ ...s, leave_type_id: s.leave_type_id || String(types[0]?.id ?? ''), reason: '' }));
  }, [open, types]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = { ...(v.employee_id ? { employee_id: Number(v.employee_id) } : {}), leave_type_id: Number(v.leave_type_id), from_date: v.from_date, to_date: v.half_day ? v.from_date : v.to_date, half_day: v.half_day, reason: v.reason };
    if (await save(() => adminApi.post(path, body), 'Leave Request Sent For Approval.')) onSaved();
  };
  return (
    <Modal open={open} onClose={onClose} title="Apply For Leave" description="Weekly Offs And Holidays Inside The Dates Aren’t Counted.">
      <form onSubmit={submit} className="space-y-3">
        {employeePicker?.(v.employee_id, (x) => setV((s) => ({ ...s, employee_id: x })), errors.employee_id)}
        <Select label="Leave Type" required value={v.leave_type_id} onChange={(e) => setV((s) => ({ ...s, leave_type_id: e.target.value }))} options={types.map((t) => ({ value: String(t.id), label: `${t.name}${t.is_paid ? '' : ' (No Pay)'}` }))} error={errors.leave_type_id} />
        <div className="grid grid-cols-2 gap-3">
          <Input label="From" type="date" required value={v.from_date} onChange={(e) => setV((s) => ({ ...s, from_date: e.target.value, to_date: s.to_date < e.target.value ? e.target.value : s.to_date }))} error={errors.from_date} />
          <Input label="To" type="date" required disabled={v.half_day} value={v.half_day ? v.from_date : v.to_date} min={v.from_date} onChange={(e) => setV((s) => ({ ...s, to_date: e.target.value }))} error={errors.to_date} />
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.half_day} onChange={(e) => setV((s) => ({ ...s, half_day: e.target.checked }))} className="h-4 w-4 rounded border-stone-300 text-brand-600" />Half Day</label>
        <Textarea label="Reason" required rows={2} value={v.reason} onChange={(e) => setV((s) => ({ ...s, reason: e.target.value }))} error={errors.reason} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Apply</Button></div>
      </form>
    </Modal>
  );
}

function MyPayslips() {
  const { data, error, reload } = useAdminQuery<{ items: { id: number; month: string; label: string; net_pay: number; total_earnings: number; total_deductions: number; paid_days: number; lop_days: number; payment_status: string; paid_on: string | null }[] }>('/me/payslips');
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  if (!data) return <Skeleton className="h-48 w-full rounded-card" />;
  if (!data.items.length) return <div className="glass rounded-card"><EmptyState title="No Payslips Yet" message="Your Payslip Appears Here Once The Month’s Payroll Is Approved." /></div>;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {data.items.map((p) => (
        <div key={p.id} className="glass rounded-card p-4">
          <div className="flex items-start justify-between gap-2"><p className="font-display font-semibold">{p.label}</p><Status value={p.payment_status} /></div>
          <p className="mt-2 font-display text-2xl font-semibold"><Money v={p.net_pay} /></p>
          <p className="text-xs text-ink-soft">Net Pay · {p.paid_days} Paid Days{p.lop_days ? ` · ${p.lop_days} LOP` : ''}{p.paid_on ? ` · Paid ${p.paid_on}` : ''}</p>
          <p className="mt-1 text-xs text-ink-muted">Earnings <Money v={p.total_earnings} /> · Deductions <Money v={p.total_deductions} /></p>
          <a href={`/api/admin/payroll-items/${p.id}/payslip.pdf`} className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-plate bg-gradient-to-b from-brand-500 to-brand-600 px-3 text-sm font-medium text-white shadow-cta hover:from-brand-600 hover:to-brand-700">
            <Download className="h-4 w-4" aria-hidden /> Download PDF
          </a>
        </div>
      ))}
    </div>
  );
}

