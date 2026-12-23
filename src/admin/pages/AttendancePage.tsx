import { useMemo, useState } from 'react';
import { Check, X } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation, type Paged } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { DateCell, Main, Muted, Status } from '../crm/cells';
import type { FieldDef } from '../crm/fields';
import { DAY_STYLE, hhmm, hours, Legend, monthName, MonthPicker, thisMonth, todayStr, type MonthSummary } from '../crm/hr';
import { label } from '../crm/labels';
import { DataTable, ExportButtons, FilterSelect, ModuleTabs, NoResults, PageHeader, Pagination, Panel, SearchBox, type Column } from '../ui/kit';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useSearchParams } from '@/lib/router';
import { cn } from '@/lib/cn';
import { useAsync } from '@/hooks/useAsync';

type Tab = 'today' | 'register' | 'log' | 'corrections' | 'holidays';

export default function AttendancePage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'today';
  return (
    <>
      <PageHeader title="Attendance Management" description="Daily Check-In And Check-Out, Working Hours, Late Arrivals And Correction Requests." />
      <ModuleTabs label="Attendance" tabs={[['today', 'Today'], ['register', 'Monthly Register'], ['log', 'Attendance Log'], ['corrections', 'Correction Requests'], ['holidays', 'Holidays']]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'today' && <Today />}
      {tab === 'register' && <Register />}
      {tab === 'log' && <Log />}
      {tab === 'corrections' && <Corrections />}
      {tab === 'holidays' && <Holidays />}
    </>
  );
}

const STATE: Record<string, [string, string]> = {
  checked_in: ['Checked In', 'bg-emerald-50 text-emerald-800 ring-emerald-200'], checked_out: ['Checked Out', 'bg-stone-50 text-ink-muted ring-stone-200'],
  on_leave: ['On Leave', 'bg-fuchsia-50 text-fuchsia-800 ring-fuchsia-200'], not_in: ['Not Checked In', 'bg-red-50 text-red-800 ring-red-200'],
  weekly_off: ['Weekly Off', 'bg-stone-50 text-ink-muted ring-stone-200'], holiday: ['Holiday', 'bg-amber-50 text-amber-800 ring-amber-200'],
};

function Today() {
  const { data, error, reload } = useAdminQuery<{ date: string; holiday: string | null; off: string | null; counts: Record<string, number>; people: { id: number; employee_code: string; name: string; designation: string | null; department_name: string | null; check_in: string | null; check_out: string | null; late_minutes: number; work_minutes: number | null; state: string }[] }>('/attendance/today');
  const [filter, setFilter] = useState('');
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  if (!data) return <Skeleton className="h-64 w-full rounded-card" />;
  const people = filter ? data.people.filter((p) => (filter === 'late' ? p.late_minutes > 0 : p.state === filter)) : data.people;
  const tile = (key: string, title: string, value: number, alert?: boolean) => (
    <button type="button" onClick={() => setFilter(filter === key ? '' : key)} aria-pressed={filter === key} className={cn('glass min-w-0 rounded-2xl px-3 py-2 text-left hover:shadow-raise sm:px-3.5 lg:rounded-card lg:px-4 lg:py-3', filter === key && 'ring-2 ring-brand-400')}>
      <p className="truncate text-[0.72rem] text-ink-muted lg:text-[0.78rem]">{title}</p><p className={cn('mt-0.5 font-display text-[1.2rem] font-semibold leading-tight tabular-nums lg:mt-1 lg:text-2xl', alert && value ? 'text-red-700' : '')}>{value}</p>
    </button>
  );
  return (
    <>
      {data.off && <p className="glass mb-4 rounded-card px-4 py-2.5 text-sm text-ink-muted">{data.holiday ? `Today Is A Holiday: ${data.holiday}.` : 'Today Is A Weekly Off.'}</p>}
      <div className="mb-3 grid grid-cols-2 gap-2 sm:gap-2.5 lg:gap-3 sm:grid-cols-3 lg:mb-5 lg:grid-cols-6">
        <div className="glass min-w-0 rounded-2xl px-3 py-2 sm:px-3.5 lg:rounded-card lg:px-4 lg:py-3"><p className="truncate text-[0.72rem] text-ink-muted lg:text-[0.78rem]">Employees</p><p className="mt-0.5 font-display text-[1.2rem] font-semibold leading-tight lg:mt-1 lg:text-2xl">{data.counts.total}</p></div>
        {tile('checked_in', 'At Work Now', data.counts.checked_in)}
        {tile('checked_out', 'Checked Out', data.counts.checked_out)}
        {tile('on_leave', 'On Leave', data.counts.on_leave)}
        {tile('not_in', 'Not Checked In', data.counts.not_in, true)}
        {tile('late', 'Late Today', data.counts.late, true)}
      </div>
      <Panel title={new Date(`${data.date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })} bodyClass="px-0 pb-2 pt-1" actions={<Button size="sm" variant="quiet" onClick={reload}>Refresh</Button>}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead><tr className="border-b border-stone-200/70 text-left text-[0.7rem] tracking-[0.01em] text-ink-soft">{['Employee', 'Status', 'Check-In', 'Check-Out', 'Worked', 'Late'].map((h) => <th key={h} className="px-4 py-2 font-semibold">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-stone-200/60">
              {people.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-ink-muted">Nobody Here.</td></tr>}
              {people.map((p) => (
                <tr key={p.id} className="hover:bg-white/60">
                  <td className="px-4 py-2"><Main title={p.name} sub={[p.employee_code, p.designation].filter(Boolean).join(' · ')} to={`/admin/employees/${p.id}`} /></td>
                  <td className="px-4 py-2"><span className={cn('rounded-full px-2 py-0.5 text-[0.72rem] font-medium ring-1 ring-inset', STATE[p.state]?.[1])}>{STATE[p.state]?.[0] ?? p.state}</span></td>
                  <td className="px-4 py-2 tabular-nums">{hhmm(p.check_in)}</td>
                  <td className="px-4 py-2 tabular-nums">{hhmm(p.check_out)}</td>
                  <td className="px-4 py-2 tabular-nums">{p.work_minutes !== null ? hours(p.work_minutes) : p.check_in ? 'In Progress' : '—'}</td>
                  <td className={cn('px-4 py-2 tabular-nums', p.late_minutes ? 'font-medium text-red-700' : 'text-ink-soft')}>{p.late_minutes ? `${p.late_minutes} min` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

function Register() {
  const { can } = useAuth();
  const [month, setMonth] = useState(thisMonth());
  const [q, setQ] = useState('');
  const [department, setDepartment] = useState('');
  const { data: depts } = useAsync(() => adminApi.get<{ items: { id: number; name: string }[] }>('/departments?perPage=100'), []);
  const query = qs({ month, q, department });
  const { data, error, reload } = useAdminQuery<{ days: number; holidays: { holiday_date: string; name: string }[]; employees: { id: number; employee_code: string; name: string; designation: string | null; summary: MonthSummary | null }[] }>(`/attendance/register${query}`);
  return (
    <>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <MonthPicker value={month} onChange={setMonth} max={thisMonth()} />
        <SearchBox value={q} onChange={setQ} placeholder="Employee Name Or ID" />
        <FilterSelect label="Department" value={department} onChange={setDepartment} options={(depts?.items ?? []).map((d) => ({ value: String(d.id), label: d.name }))} allLabel="All Departments" />
        {can('hr.reports') && <div className="col-span-2 sm:ml-auto"><ExportButtons href={`/api/admin/attendance/register/export${query}`} label="Export Attendance Summary" /></div>}
      </div>
      <div className="glass mb-3 rounded-card px-4 py-2.5"><Legend /></div>
      {error && <ErrorState message={error.message} onRetry={reload} />}
      {!data && <Skeleton className="h-64 w-full rounded-card" />}
      {data && (
        <div className="glass overflow-x-auto rounded-card">
          <table className="w-full border-collapse text-[0.72rem]">
            <caption className="sr-only">Attendance Register For {monthName(month)}</caption>
            <thead>
              <tr className="border-b border-stone-200/70">
                <th scope="col" className="sticky left-0 z-10 min-w-[11rem] bg-white px-3 py-2 text-left text-[0.7rem] font-semibold tracking-[0.01em] text-ink-soft">Employee</th>
                {Array.from({ length: data.days }, (_, i) => <th key={i} scope="col" className="w-7 px-0 py-2 text-center font-semibold text-ink-soft">{i + 1}</th>)}
                {['P', 'A', 'L', 'Late', 'Hours'].map((h) => <th key={h} scope="col" className="px-2 py-2 text-right font-semibold text-ink-soft">{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/60">
              {data.employees.length === 0 && <tr><td colSpan={data.days + 6} className="px-4 py-8 text-center text-sm text-ink-muted">No Employees In This Month.</td></tr>}
              {data.employees.map((e) => (
                <tr key={e.id} className="hover:bg-white/50">
                  <th scope="row" className="sticky left-0 z-10 bg-white px-3 py-1.5 text-left font-normal"><Link to={`/admin/employees/${e.id}`} className="block truncate text-[0.8rem] font-medium text-ink hover:text-brand-700">{e.name}</Link><span className="text-[0.68rem] text-ink-soft">{e.employee_code}</span></th>
                  {e.summary?.days.map((d) => {
                    const s = DAY_STYLE[d.code] ?? DAY_STYLE.future;
                    return (
                      <td key={d.date} className="px-0.5 py-1 text-center">
                        <span className={cn('mx-auto grid h-6 w-6 place-items-center rounded text-[0.62rem] font-semibold ring-1 ring-inset', s.cls, d.late_minutes ? 'outline outline-1 outline-red-500' : '')}
                          title={`${d.date} · ${s.label}${d.check_in ? ` · ${hhmm(d.check_in)}–${hhmm(d.check_out)}` : ''}${d.late_minutes ? ` · Late ${d.late_minutes} min` : ''}${d.holiday ? ` · ${d.holiday}` : ''}`}>
                          {d.code === 'leave' ? (d.leave === 'LOP' ? 'U' : 'L') : s.short}
                        </span>
                      </td>
                    );
                  })}
                  <td className="px-2 text-right tabular-nums">{e.summary?.present}</td>
                  <td className={cn('px-2 text-right tabular-nums', (e.summary?.absent ?? 0) + (e.summary?.incomplete ?? 0) > 0 && 'font-semibold text-red-700')}>{(e.summary?.absent ?? 0) + (e.summary?.incomplete ?? 0)}</td>
                  <td className="px-2 text-right tabular-nums">{(e.summary?.paid_leave ?? 0) + (e.summary?.unpaid_leave ?? 0)}</td>
                  <td className="px-2 text-right tabular-nums">{e.summary?.late_count}</td>
                  <td className="whitespace-nowrap px-2 text-right tabular-nums">{Math.round((e.summary?.work_minutes ?? 0) / 6) / 10}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-ink-soft">U = Unpaid Leave. A Red Outline Marks A Late Arrival. Absent Includes Days With A Missing Check-Out Until They Are Corrected.</p>
    </>
  );
}

interface Entry { id: number; employee_id: number; employee_name: string; employee_code: string; department_name: string | null; work_date: string; check_in: string | null; check_out: string | null; status: string; late_minutes: number; work_minutes: number | null; leave_name: string | null; source: string; note: string | null; updated_by_name: string | null }

const LOG_FIELDS: FieldDef[] = [
  { name: 'employee_id', label: 'Employee', type: 'lookup', lookup: 'employees', required: true, createOnly: true },
  { name: 'work_date', label: 'Date', type: 'date', required: true, initial: todayStr, createOnly: true },
  { name: 'check_in', label: 'Check-In', type: 'datetime' },
  { name: 'check_out', label: 'Check-Out', type: 'datetime' },
  { name: 'status', label: 'Status Override', type: 'select', options: [{ value: 'present', label: 'Present' }, { value: 'half_day', label: 'Half Day' }, { value: 'absent', label: 'Absent' }], hint: 'Leave Empty To Work It Out From The Hours.' },
  { name: 'note', label: 'Note', wide: true },
];

function Log() {
  const { data: depts } = useAsync(() => adminApi.get<{ items: { id: number; name: string }[] }>('/departments?perPage=100'), []);
  const columns: Column<Entry>[] = useMemo(() => [
    { key: 'date', header: 'Date', render: (r) => <DateCell v={r.work_date} /> },
    { key: 'emp', header: 'Employee', render: (r) => <Main title={r.employee_name} sub={r.employee_code} to={`/admin/employees/${r.employee_id}`} /> },
    { key: 'in', header: 'Check-In', render: (r) => <span className="tabular-nums">{hhmm(r.check_in)}</span> },
    { key: 'out', header: 'Check-Out', render: (r) => <span className="tabular-nums">{hhmm(r.check_out)}</span> },
    { key: 'hours', header: 'Worked', render: (r) => <span className="tabular-nums">{hours(r.work_minutes)}</span> },
    { key: 'late', header: 'Late', render: (r) => (r.late_minutes ? <span className="font-medium text-red-700">{r.late_minutes} min</span> : <Muted>—</Muted>) },
    { key: 'status', header: 'Status', render: (r) => <span className={cn('rounded-full px-2 py-0.5 text-[0.72rem] font-medium ring-1 ring-inset', (DAY_STYLE[r.status === 'on_leave' ? 'leave' : r.status] ?? DAY_STYLE.future).cls)}>{r.status === 'on_leave' ? r.leave_name ?? 'Leave' : (DAY_STYLE[r.status]?.label ?? label(r.status))}</span> },
    { key: 'source', header: 'Source', render: (r) => <Main title={label(r.source)} sub={r.note} /> },
  ], []);
  return (
    <ResourcePage<Entry>
      embedded resource="attendance" title="Attendance Log" singular="attendance entry"
      description="Every Recorded Day. Managers Can Add Or Fix Entries; Days From Approved Leave Are Changed Through Leave."
      perms={{ create: 'attendance.manage', edit: 'attendance.manage', delete: 'attendance.manage', export: 'attendance.view_all' }}
      columns={columns} fields={LOG_FIELDS} searchPlaceholder="Employee Name, ID Or Note"
      filters={[
        { key: 'status', label: 'Status', options: [['present', 'Present'], ['half_day', 'Half Day'], ['absent', 'Absent'], ['incomplete', 'Missing Check-Out'], ['on_leave', 'On Leave']].map(([value, l]) => ({ value, label: l })), allLabel: 'Any Status' },
        { key: 'late', label: 'Late', options: [{ value: '1', label: 'Late Arrivals Only' }], allLabel: 'On Time & Late' },
        { key: 'department', label: 'Department', options: (depts?.items ?? []).map((d) => ({ value: String(d.id), label: d.name })), allLabel: 'All Departments' },
      ]}
      range={{ label: 'Dated' }}
      sorts={[['latest', 'Latest First'], ['oldest', 'Oldest First'], ['employee', 'Employee'], ['late', 'Most Late']]}
      canEdit={(r) => r.source !== 'leave'} canDelete={(r) => r.source !== 'leave'} formSize="lg" emptyText="attendance entries"
    />
  );
}

interface Correction { id: number; employee_id: number; employee_name: string; employee_code: string; work_date: string; check_in: string | null; check_out: string | null; current_check_in: string | null; current_check_out: string | null; reason: string; status: string; review_note: string | null; reviewed_by_name: string | null; created_at: string }

function Corrections() {
  const { can } = useAuth();
  const [f, setF] = useState({ status: 'pending', q: '', page: 1 });
  const { data, error, loading, reload } = useAdminQuery<Paged<Correction>>(`/attendance-corrections${qs(f)}`);
  const [reject, setReject] = useState<Correction | null>(null);
  const [note, setNote] = useState('');
  const { busy, run } = useMutation();
  const decide = async (c: Correction, decision: 'approve' | 'reject', n?: string) => {
    if ((await run(() => adminApi.post(`/attendance-corrections/${c.id}/decide`, { decision, note: n }), decision === 'approve' ? 'Correction Approved And Attendance Updated.' : 'Correction Rejected.')) !== undefined) {
      setReject(null);
      setNote('');
      reload();
    }
  };
  const columns: Column<Correction>[] = [
    { key: 'emp', header: 'Employee', render: (c) => <Main title={c.employee_name} sub={c.employee_code} /> },
    { key: 'date', header: 'Date', render: (c) => <DateCell v={c.work_date} /> },
    { key: 'was', header: 'Recorded', render: (c) => <Muted>{c.current_check_in || c.current_check_out ? `${hhmm(c.current_check_in)} – ${hhmm(c.current_check_out)}` : 'Nothing'}</Muted> },
    { key: 'asked', header: 'Requested', render: (c) => <span className="font-medium tabular-nums">{c.check_in ? hhmm(c.check_in) : hhmm(c.current_check_in)} – {c.check_out ? hhmm(c.check_out) : hhmm(c.current_check_out)}</span> },
    { key: 'reason', header: 'Reason', className: 'max-w-[16rem]', render: (c) => <p className="line-clamp-2 text-ink-muted">{c.reason}</p> },
    { key: 'status', header: 'Status', render: (c) => <div><Status value={c.status} />{c.reviewed_by_name && <p className="text-[0.7rem] text-ink-soft">{c.reviewed_by_name}{c.review_note ? `: ${c.review_note}` : ''}</p>}</div> },
    { key: 'act', header: '', className: 'w-px', render: (c) => (c.status === 'pending' && can('attendance.manage') ? (
      <div className="flex gap-1">
        <Button size="sm" variant="outline" loading={busy} icon={<Check className="h-4 w-4" aria-hidden />} onClick={() => decide(c, 'approve')}>Approve</Button>
        <Button size="sm" variant="ghost" icon={<X className="h-4 w-4" aria-hidden />} onClick={() => setReject(c)}>Reject</Button>
      </div>
    ) : null) },
  ];
  return (
    <>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <SearchBox value={f.q} onChange={(q) => setF((s) => ({ ...s, q, page: 1 }))} placeholder="Employee Or Reason" />
        <FilterSelect label="Status" value={f.status} onChange={(status) => setF((s) => ({ ...s, status, page: 1 }))} options={[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']].map(([value, l]) => ({ value, label: l }))} allLabel="All Requests" />
      </div>
      <DataTable caption="Attendance Correction Requests" columns={columns} rows={data?.items} loading={loading} error={error} onRetry={reload} rowKey={(c) => c.id} empty={<NoResults filtered={!!f.q || f.status !== 'pending'} what="Correction Requests" />} />
      {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={(page) => setF((s) => ({ ...s, page }))} />}
      <Modal open={!!reject} onClose={() => setReject(null)} title="Reject Correction" description={reject ? `${reject.employee_name} · ${reject.work_date}` : undefined}>
        <form onSubmit={(e) => { e.preventDefault(); if (reject) decide(reject, 'reject', note); }} className="space-y-4">
          <Input label="Reason (Sent To The Employee)" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setReject(null)}>Cancel</Button><Button type="submit" variant="danger" loading={busy}>Reject</Button></div>
        </form>
      </Modal>
    </>
  );
}

function Holidays() {
  const year = String(new Date().getFullYear());
  const columns: Column<{ id: number; holiday_date: string; name: string }>[] = [
    { key: 'date', header: 'Date', render: (h) => <span className="font-medium">{new Date(`${h.holiday_date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span> },
    { key: 'name', header: 'Holiday', render: (h) => h.name },
  ];
  return (
    <ResourcePage<{ id: number; holiday_date: string; name: string }>
      embedded resource="holidays" title="Holidays" singular="holiday"
      description="Paid Company Holidays. They Aren’t Working Days For Attendance And Leave."
      perms={{ create: 'attendance.manage', edit: 'attendance.manage', delete: 'attendance.manage' }}
      columns={columns} fields={[{ name: 'holiday_date', label: 'Date', type: 'date', required: true }, { name: 'name', label: 'Holiday', required: true }]}
      filters={[{ key: 'year', label: 'Year', options: [Number(year) - 1, Number(year), Number(year) + 1].map((y) => ({ value: String(y), label: String(y) })), allLabel: 'All Years' }]}
      sorts={[['date', 'Date'], ['latest', 'Latest First']]} formSize="md" emptyText="holidays"
    />
  );
}

