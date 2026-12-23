import { useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, type Paged } from '../useAdmin';
import { Main, Money, Muted, Status } from '../crm/cells';
import { LookupSelect } from '../crm/fields';
import { monthName, MonthPicker, shiftMonth, thisMonth, type MonthSummary } from '../crm/hr';
import { DataTable, ExportButtons, FilterSelect, ModuleTabs, NoResults, PageHeader, Pagination, Panel, SearchBox, type Column } from '../ui/kit';
import { Link, useSearchParams } from '@/lib/router';
import { useAsync } from '@/hooks/useAsync';
import type { Item } from './PayrollPage';

type Slip = Item & { month: string; run_status: string };

export default function PayslipsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs: ['payslips' | 'reports', string][] = [...(can('payroll.view') ? [['payslips', 'Payslips'] as ['payslips', string]] : []), ...(can('hr.reports') ? [['reports', 'Reports'] as ['reports', string]] : [])];
  const tab = tabs.find(([k]) => k === params.get('tab'))?.[0] ?? tabs[0]?.[0];
  return (
    <>
      <PageHeader title="Payslips & Reports" description="Download Payslips As PDF, And Export Monthly Payroll, Attendance Summaries And Salary Histories." />
      {tabs.length > 1 && <ModuleTabs label="Payslips & Reports" tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />}
      {tab === 'payslips' && <Payslips />}
      {tab === 'reports' && <Reports />}
    </>
  );
}

function Payslips() {
  const [f, setF] = useState({ month: '', payment: '', q: '', department: '', page: 1 });
  const { data, error, loading, reload } = useAdminQuery<Paged<Slip>>(`/payslips${qs(f)}`);
  const depts = useAsync(() => adminApi.get<{ items: { id: number; name: string }[] }>('/departments?perPage=100'), []).data?.items ?? [];
  const columns: Column<Slip>[] = [
    { key: 'm', header: 'Month', render: (s) => <span className="font-medium">{monthName(s.month)}</span> },
    { key: 'e', header: 'Employee', render: (s) => <Main title={s.employee_name} sub={[s.employee_code, s.department].filter(Boolean).join(' · ')} to={`/admin/employees/${s.employee_id}`} /> },
    { key: 'd', header: 'Paid Days', render: (s) => <span className="tabular-nums">{s.paid_days}{s.lop_days ? <span className="text-xs text-red-700"> ({s.lop_days} LOP)</span> : null}</span> },
    { key: 'g', header: 'Earnings', className: 'text-right', render: (s) => <Money v={s.total_earnings} /> },
    { key: 'x', header: 'Deductions', className: 'text-right', render: (s) => <Money v={s.total_deductions} /> },
    { key: 'n', header: 'Net Pay', className: 'text-right', render: (s) => <span className="font-semibold"><Money v={s.net_pay} /></span> },
    { key: 's', header: 'Status', render: (s) => <Status value={s.run_status === 'draft' ? 'draft' : s.payment_status} /> },
    { key: 'pdf', header: '', className: 'w-px', render: (s) => (s.run_status === 'draft' ? <Muted>Draft</Muted> : (
      <a href={`/api/admin/payroll-items/${s.id}/payslip.pdf`} className="inline-flex h-8 items-center gap-1.5 rounded-plate px-2 text-sm font-medium text-brand-700 hover:bg-white"><Download className="h-4 w-4" aria-hidden />PDF</a>
    )) },
  ];
  return (
    <>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <SearchBox value={f.q} onChange={(q) => setF((s) => ({ ...s, q, page: 1 }))} placeholder="Employee Name Or ID" />
        <label className="flex items-center gap-2 text-xs text-ink-soft">Month<input type="month" value={f.month} max={thisMonth()} onChange={(e) => setF((s) => ({ ...s, month: e.target.value, page: 1 }))} className="glass-input h-9 rounded-plate px-2 text-sm text-ink" /></label>
        <FilterSelect label="Payment" value={f.payment} onChange={(payment) => setF((s) => ({ ...s, payment, page: 1 }))} options={[['paid', 'Paid'], ['pending', 'Pending'], ['on_hold', 'On Hold']].map(([value, label]) => ({ value, label }))} allLabel="Any Payment Status" />
        <FilterSelect label="Department" value={f.department} onChange={(department) => setF((s) => ({ ...s, department, page: 1 }))} options={depts.map((d) => ({ value: String(d.id), label: d.name }))} allLabel="All Departments" />
      </div>
      <DataTable caption="Payslips" columns={columns} rows={data?.items} loading={loading} error={error} onRetry={reload} rowKey={(s) => s.id} empty={<NoResults filtered={!!(f.q || f.month || f.payment)} what="Payslips" />} />
      {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={(page) => setF((s) => ({ ...s, page }))} />}
    </>
  );
}

function Reports() {
  const { can } = useAuth();
  const runs = useAdminQuery<Paged<{ id: number; month: string; label: string; status: string; employees: number; total_gross: number; total_deductions: number; total_net: number }>>(can('payroll.view') ? '/payroll-runs?perPage=24' : null);
  const [month, setMonth] = useState(shiftMonth(thisMonth(), -1));
  const att = useAdminQuery<{ employees: { id: number; name: string; employee_code: string; summary: MonthSummary | null }[] }>(can('attendance.view_all') ? `/attendance/register?month=${month}` : null);
  const [emp, setEmp] = useState('');
  const hist = useAdminQuery<{ employee: { name: string; employee_code: string }; items: { id: number; month: string; paid_days: number; total_earnings: number; total_deductions: number; net_pay: number; payment_status: string; run_status: string }[]; totals: { net: number; earnings: number } }>(emp && can('payroll.view') ? `/employees/${emp}/salary-history` : null);
  const totals = att.data?.employees.reduce((a, e) => {
    const s = e.summary;
    if (!s) return a;
    return { present: a.present + s.present, absent: a.absent + s.absent + s.incomplete, leave: a.leave + s.paid_leave + s.unpaid_leave, late: a.late + s.late_count };
  }, { present: 0, absent: 0, leave: 0, late: 0 });
  return (
    <div className="space-y-5">
      {can('payroll.view') && (
        <Panel title="Monthly Payroll Report" subtitle="Every Payslip Of A Month With All Components — CSV Or Excel" bodyClass="px-0 pb-2 pt-1">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead><tr className="border-b border-stone-200/70 text-left text-[0.7rem] tracking-[0.01em] text-ink-soft">{['Month', 'Status', 'Employees', 'Gross', 'Deductions', 'Net', 'Export'].map((h) => <th key={h} className="px-4 py-2 font-semibold">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-stone-200/60">
                {(runs.data?.items ?? []).length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-ink-muted">No Payroll Yet.</td></tr>}
                {runs.data?.items.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2"><Link to={`/admin/payroll/${r.id}`} className="font-medium hover:text-brand-700">{r.label}</Link></td>
                    <td className="px-4 py-2"><Status value={r.status === 'approved' ? 'accepted' : r.status} /></td>
                    <td className="px-4 py-2 tabular-nums">{r.employees}</td>
                    <td className="px-4 py-2"><Money v={r.total_gross} /></td>
                    <td className="px-4 py-2"><Money v={r.total_deductions} /></td>
                    <td className="px-4 py-2 font-semibold"><Money v={r.total_net} /></td>
                    <td className="px-4 py-2"><ExportButtons href={`/api/admin/payroll-runs/${r.id}/export`} label={`Payroll Report ${r.label}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      {can('attendance.view_all') && (
        <Panel title="Attendance Summary" subtitle="Present, Absent, Leave, Late Arrivals And Hours Per Employee" actions={<div className="flex flex-wrap gap-2"><MonthPicker value={month} onChange={setMonth} max={thisMonth()} /><ExportButtons href={`/api/admin/attendance/register/export?month=${month}`} label={`Attendance Summary ${monthName(month)}`} /></div>}>
          {totals && (
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[['Employees', att.data?.employees.length ?? 0], ['Present Days', totals.present], ['Absent / Missing', totals.absent], ['Leave Days', totals.leave]].map(([k, v]) => (
                <div key={String(k)} className="rounded-xl bg-white/70 px-3 py-2 ring-1 ring-inset ring-stone-200/70"><dt className="text-[0.7rem] text-ink-soft">{k}</dt><dd className="font-display text-xl font-semibold tabular-nums">{v}</dd></div>
              ))}
            </dl>
          )}
          <p className="mt-3 text-xs text-ink-soft">Day-By-Day View: <Link to="/admin/attendance?tab=register" className="text-brand-700 hover:underline">Attendance › Monthly Register</Link></p>
        </Panel>
      )}
      {can('payroll.view') && (
        <Panel title="Employee Salary History" subtitle="Month-By-Month Earnings, Deductions And Net Pay" actions={emp ? <ExportButtons href={`/api/admin/employees/${emp}/salary-history`} label="Export Salary History" /> : undefined}>
          <div className="max-w-md"><LookupSelect label="Employee" resource="employees" value={emp} onChange={setEmp} /></div>
          {hist.data && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead><tr className="border-b border-stone-200/70 text-left text-[0.7rem] tracking-[0.01em] text-ink-soft">{['Month', 'Paid Days', 'Earnings', 'Deductions', 'Net Pay', 'Status', ''].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-stone-200/60">
                  {hist.data.items.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-ink-muted">No Payroll For This Employee Yet.</td></tr>}
                  {hist.data.items.map((i) => (
                    <tr key={i.id}>
                      <td className="px-3 py-2 font-medium">{monthName(i.month)}</td><td className="px-3 py-2 tabular-nums">{i.paid_days}</td>
                      <td className="px-3 py-2"><Money v={i.total_earnings} /></td><td className="px-3 py-2"><Money v={i.total_deductions} /></td>
                      <td className="px-3 py-2 font-semibold"><Money v={i.net_pay} /></td><td className="px-3 py-2"><Status value={i.run_status === 'draft' ? 'draft' : i.payment_status} /></td>
                      <td className="px-3 py-2 text-right">{i.run_status !== 'draft' && <a href={`/api/admin/payroll-items/${i.id}/payslip.pdf`} className="text-xs font-medium text-brand-700 hover:underline">PDF</a>}</td>
                    </tr>
                  ))}
                </tbody>
                {hist.data.items.length > 0 && <tfoot><tr className="border-t-2 border-stone-300/70 font-semibold"><td className="px-3 py-2">Total</td><td /><td className="px-3 py-2"><Money v={hist.data.totals.earnings} /></td><td /><td className="px-3 py-2"><Money v={hist.data.totals.net} /></td><td colSpan={2} /></tr></tfoot>}
              </table>
            </div>
          )}
        </Panel>
      )}
      <p className="flex items-center gap-1.5 text-xs text-ink-soft"><FileSpreadsheet className="h-3.5 w-3.5" aria-hidden />Every Export Is Recorded In The Audit Log.</p>
    </div>
  );
}
