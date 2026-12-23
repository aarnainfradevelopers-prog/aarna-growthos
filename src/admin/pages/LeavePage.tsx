import { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation, type Paged } from '../useAdmin';
import { DateCell, Main, Muted, Status } from '../crm/cells';
import { LookupSelect } from '../crm/fields';
import { monthName, thisMonth } from '../crm/hr';
import { DataTable, FilterSelect, ModuleTabs, NoResults, PageHeader, Pagination, Panel, SearchBox, type Column } from '../ui/kit';
import { ApplyLeaveDialog } from './MyWorkspacePage';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useSearchParams } from '@/lib/router';
import { cn } from '@/lib/cn';
import { useAsync } from '@/hooks/useAsync';

interface LeaveType { id: number; code: string; name: string; is_paid: boolean; monthly_credit: number; carry_forward: boolean }
interface Request {
  id: number; employee_id: number; employee_name: string; employee_code: string; department_name: string | null; type_name: string; type_code: string; is_paid: boolean;
  from_date: string; to_date: string; half_day: boolean; days: number; reason: string; status: string; decided_by_name: string | null; decision_note: string | null; created_at: string; can_decide: boolean;
}

export default function LeavePage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs: ['requests' | 'balances', string][] = [['requests', 'Leave Requests'], ...(can('leave.view_all') ? [['balances', 'Leave Balances'] as ['balances', string]] : [])];
  const tab = params.get('tab') === 'balances' && can('leave.view_all') ? 'balances' : 'requests';
  return (
    <>
      <PageHeader title="Leave Management" description="Applications, Approvals And Paid-Leave Balances. 12 Paid Leaves A Year — 1 Credited Each Month; Unused Monthly Credit Doesn’t Carry Forward." />
      {tabs.length > 1 && <ModuleTabs label="Leave" tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />}
      {tab === 'balances' ? <Balances /> : <Requests />}
    </>
  );
}

function Requests() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const f = { status: params.get('status') ?? 'pending', type: params.get('type') ?? '', department: params.get('department') ?? '', month: params.get('month') ?? '', q: params.get('q') ?? '', page: params.get('page') ?? '1' };
  const set = (patch: Partial<typeof f>) => setParams({ ...f, page: '1', ...patch, tab: 'requests' } as Record<string, string>, { replace: true });
  const { data, error, loading, reload } = useAdminQuery<Paged<Request>>(`/leave-requests${qs({ ...f, status: f.status === 'all' ? '' : f.status })}`);
  const types = useAsync(() => adminApi.get<{ items: LeaveType[] }>('/leave-types?perPage=50'), []).data?.items ?? [];
  const depts = useAsync(() => (can('employees.view') ? adminApi.get<{ items: { id: number; name: string }[] }>('/departments?perPage=100') : Promise.resolve({ items: [] })), []).data?.items ?? [];
  const [reject, setReject] = useState<Request | null>(null);
  const [note, setNote] = useState('');
  const [apply, setApply] = useState(false);
  const { busy, run } = useMutation();
  const act = async (path: string, body: unknown, msg: string) => {
    if ((await run(() => adminApi.post(path, body), msg)) !== undefined) {
      setReject(null);
      setNote('');
      reload();
    }
  };
  const columns: Column<Request>[] = [
    { key: 'emp', header: 'Employee', render: (r) => <Main title={r.employee_name} sub={[r.employee_code, r.department_name].filter(Boolean).join(' · ')} to={can('employees.view') ? `/admin/employees/${r.employee_id}` : undefined} /> },
    { key: 'type', header: 'Leave', render: (r) => <span className={cn('rounded-full px-2 py-0.5 text-[0.72rem] font-medium ring-1 ring-inset', r.is_paid ? 'bg-fuchsia-50 text-fuchsia-800 ring-fuchsia-200' : 'bg-rose-50 text-rose-800 ring-rose-200')}>{r.type_name}</span> },
    { key: 'dates', header: 'Dates', render: (r) => <Main title={<><DateCell v={r.from_date} />{r.to_date !== r.from_date && <> → <DateCell v={r.to_date} /></>}</>} sub={`${r.days} Working Day${r.days === 1 ? '' : 's'}${r.half_day ? ' (Half Day)' : ''}`} /> },
    { key: 'reason', header: 'Reason', className: 'max-w-[16rem]', render: (r) => <p className="line-clamp-2 text-ink-muted">{r.reason}</p> },
    { key: 'status', header: 'Status', render: (r) => <div><Status value={r.status} />{r.decided_by_name && r.status !== 'pending' && <p className="text-[0.7rem] text-ink-soft">{r.decided_by_name}{r.decision_note ? `: ${r.decision_note}` : ''}</p>}</div> },
    { key: 'act', header: '', className: 'w-px', render: (r) => (
      <div className="flex gap-1">
        {r.can_decide && <Button size="sm" variant="outline" loading={busy} icon={<Check className="h-4 w-4" aria-hidden />} onClick={() => act(`/leave-requests/${r.id}/decide`, { decision: 'approve' }, 'Leave Approved.')}>Approve</Button>}
        {r.can_decide && <Button size="sm" variant="ghost" icon={<X className="h-4 w-4" aria-hidden />} onClick={() => setReject(r)}>Reject</Button>}
        {!r.can_decide && r.status === 'approved' && can('leave.approve') && <Button size="sm" variant="ghost" onClick={() => act(`/leave-requests/${r.id}/cancel`, {}, 'Leave Cancelled.')}>Cancel</Button>}
      </div>
    ) },
  ];
  return (
    <>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <SearchBox value={f.q} onChange={(q) => set({ q })} placeholder="Employee Or Reason" />
        <FilterSelect label="Status" value={f.status} onChange={(status) => set({ status: status || 'all' })} options={[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']].map(([value, l]) => ({ value, label: l }))} allLabel="All Requests" />
        <FilterSelect label="Leave Type" value={f.type} onChange={(type) => set({ type })} options={types.map((t) => ({ value: String(t.id), label: t.name }))} allLabel="All Types" />
        {depts.length > 0 && <FilterSelect label="Department" value={f.department} onChange={(department) => set({ department })} options={depts.map((d) => ({ value: String(d.id), label: d.name }))} allLabel="All Departments" />}
        <label className="flex items-center gap-2 text-xs text-ink-soft">Month
          <input type="month" value={f.month} onChange={(e) => set({ month: e.target.value })} className="glass-input h-9 rounded-plate px-2 text-sm text-ink" />
        </label>
        {can('leave.approve') && <div className="col-span-2 sm:ml-auto"><Button icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setApply(true)}>Apply On Behalf</Button></div>}
      </div>
      <DataTable caption="Leave Requests" columns={columns} rows={data?.items} loading={loading} error={error} onRetry={reload} rowKey={(r) => r.id} empty={<NoResults filtered={f.status !== 'all' || !!f.q} what="Leave Requests" />} />
      {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={(page) => set({ page: String(page) })} />}
      <Modal open={!!reject} onClose={() => setReject(null)} title="Reject Leave" description={reject ? `${reject.employee_name} · ${reject.type_name} · ${reject.days} Day(s)` : undefined}>
        <form onSubmit={(e) => { e.preventDefault(); if (reject) act(`/leave-requests/${reject.id}/decide`, { decision: 'reject', note }, 'Leave Rejected.'); }} className="space-y-4">
          <Input label="Reason (Sent To The Employee)" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setReject(null)}>Cancel</Button><Button type="submit" variant="danger" loading={busy}>Reject</Button></div>
        </form>
      </Modal>
      <ApplyLeaveDialog open={apply} types={types.filter((t) => t.id)} path="/leave-requests" onClose={() => setApply(false)} onSaved={() => { setApply(false); reload(); }}
        employeePicker={(v, setV, err) => <LookupSelect label="Employee" required resource="employees" value={v} onChange={setV} error={err} />} />
    </>
  );
}

function Balances() {
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [q, setQ] = useState('');
  const { data, error, reload } = useAdminQuery<{ year: number; types: LeaveType[]; employees: ({ id: number; employee_code: string; name: string; department_name: string | null; unpaid_days: number } & Record<string, { credited: number; entitlement: number; used: number; pending: number; lapsed: number; available_now: number }>)[] }>(`/leave-balances${qs({ year, q })}`);
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  const t = data?.types[0];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={setQ} placeholder="Employee Name Or ID" />
        <FilterSelect label="Year" value={year} onChange={(y) => setYear(y || String(new Date().getFullYear()))} options={[0, 1, 2].map((i) => String(new Date().getFullYear() - i)).map((y) => ({ value: y, label: y }))} allLabel="This Year" />
        <span className="text-xs text-ink-soft">Current Month: {monthName(thisMonth())}</span>
      </div>
      {!data ? <Skeleton className="h-64 w-full rounded-card" /> : (
        <Panel title={t ? `${t.name} Balances — ${data.year}` : `Leave Balances — ${data.year}`} bodyClass="px-0 pb-2 pt-1">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead><tr className="border-b border-stone-200/70 text-left text-[0.7rem] tracking-[0.01em] text-ink-soft">
                {['Employee', 'Entitlement', 'Credited So Far', 'Used', 'Pending', 'Lapsed', 'Available This Month', 'Unpaid Leave'].map((h) => <th key={h} className="px-4 py-2 font-semibold">{h}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-stone-200/60">
                {data.employees.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-ink-muted">No Employees.</td></tr>}
                {data.employees.map((e) => {
                  const b = t ? e[t.code] : null;
                  return (
                    <tr key={e.id} className="hover:bg-white/60">
                      <td className="px-4 py-2"><Main title={e.name} sub={[e.employee_code, e.department_name].filter(Boolean).join(' · ')} to={`/admin/employees/${e.id}`} /></td>
                      <td className="px-4 py-2 tabular-nums">{b?.entitlement ?? '—'}</td>
                      <td className="px-4 py-2 tabular-nums">{b?.credited ?? '—'}</td>
                      <td className="px-4 py-2 tabular-nums">{b?.used ?? '—'}</td>
                      <td className="px-4 py-2 tabular-nums">{b?.pending ? <span className="text-amber-700">{b.pending}</span> : <Muted>0</Muted>}</td>
                      <td className="px-4 py-2 tabular-nums text-ink-muted">{b?.lapsed ?? '—'}</td>
                      <td className="px-4 py-2"><span className={cn('rounded-full px-2 py-0.5 text-[0.75rem] font-semibold tabular-nums ring-1 ring-inset', b?.available_now ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-stone-50 text-ink-muted ring-stone-200')}>{b?.available_now ?? 0}</span></td>
                      <td className="px-4 py-2 tabular-nums">{e.unpaid_days || <Muted>0</Muted>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <p className="mt-2 text-xs text-ink-soft">Credits Are Earned For Each Month Of Employment. A Month’s Credit Can Be Used Only In That Month; What Isn’t Used Lapses At Month End. <Link to="/admin/settings?tab=hr" className="text-brand-700 hover:underline">Leave Policy Settings</Link></p>
    </>
  );
}
