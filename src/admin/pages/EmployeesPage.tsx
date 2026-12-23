import { useMemo, useState } from 'react';
import { ArrowLeft, Download, Pencil } from 'lucide-react';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { RecordDialog, ResourcePage } from '../crm/ResourcePage';
import { DateCell, Facts, Main, Money, Muted, Status } from '../crm/cells';
import type { FieldDef } from '../crm/fields';
import { EMPLOYEE_STATUS, EMPLOYMENT_TYPES, Legend, MonthCalendar, monthName, MonthPicker, SummaryChips, thisMonth, type MonthSummary } from '../crm/hr';
import { label, opts } from '../crm/labels';
import { idOptions, useOptions } from '../crm/options';
import { ExportButtons, ModuleTabs, PageHeader, Panel, type Column } from '../ui/kit';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Spinner } from '@/components/ui/Loader';
import { Link, useParams, useSearchParams } from '@/lib/router';
import { useAsync } from '@/hooks/useAsync';
import { adminApi, qs } from '../api';

export interface Employee {
  id: number; employee_code: string; name: string; email: string | null; phone: string | null; gender: string | null; date_of_birth: string | null; department_id: number | null; department_name: string | null;
  designation: string | null; manager_id: number | null; manager_name: string | null; employment_type: string; joining_date: string; exit_date: string | null; status: string; work_location: string | null;
  address: string | null; emergency_contact: string | null; user_id: number | null; user_email: string | null; user_role: string | null; notes: string | null; payslips: number;
  pan_no?: string | null; uan_no?: string | null; bank_name?: string | null; bank_account_no?: string | null; bank_ifsc?: string | null;
}
interface Department { id: number; name: string; description: string | null; is_active: boolean; employees: number }
export interface Structure {
  id: number; employee_id: number; employee_name: string; employee_code: string; department_name: string | null; effective_from: string; basic: number; hra: number; conveyance: number;
  special_allowance: number; other_allowance: number; pf_applicable: number | boolean; professional_tax: number; tds: number; other_deduction: number; monthly_gross: number; is_current: boolean; used_in_payroll: number; notes: string | null;
}

export function employeeFields(canSalary: boolean, users: { value: string; label: string }[]): FieldDef[] {
  return [
    { name: 'name', label: 'Full Name', required: true },
    { name: 'joining_date', label: 'Date Of Joining', type: 'date', required: true },
    { name: 'department_id', label: 'Department', type: 'lookup', lookup: 'departments' },
    { name: 'designation', label: 'Designation', placeholder: 'E.g. Sales Executive' },
    { name: 'manager_id', label: 'Reports To', type: 'lookup', lookup: 'employees', hint: 'The Manager Can Approve This Person’s Leave.' },
    { name: 'employment_type', label: 'Employment Type', type: 'select', options: opts(EMPLOYMENT_TYPES), required: true, initial: 'full_time' },
    { name: 'email', label: 'Email', type: 'email' },
    { name: 'phone', label: 'Mobile', type: 'phone' },
    { name: 'gender', label: 'Gender', type: 'select', options: opts(['female', 'male', 'other']) },
    { name: 'date_of_birth', label: 'Date Of Birth', type: 'date' },
    { name: 'work_location', label: 'Work Location' },
    { name: 'user_id', label: 'CRM Login', type: 'select', options: users, hint: 'Links The Employee To A Login For Check-In, Leave And Payslips.' },
    { name: 'status', label: 'Status', type: 'select', options: opts(EMPLOYEE_STATUS), required: true, editOnly: true },
    { name: 'exit_date', label: 'Exit / Last Working Date', type: 'date', editOnly: true },
    { name: 'address', label: 'Address', wide: true },
    { name: 'emergency_contact', label: 'Emergency Contact', wide: true, placeholder: 'Name, Relation, Phone' },
    ...(canSalary ? ([
      { name: 'pan_no', label: 'PAN', placeholder: 'ABCDE1234F' }, { name: 'uan_no', label: 'UAN (PF)' },
      { name: 'bank_name', label: 'Bank' }, { name: 'bank_account_no', label: 'Bank Account Number' }, { name: 'bank_ifsc', label: 'IFSC', placeholder: 'HDFC0001234' },
    ] as FieldDef[]) : []),
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ];
}

export const STRUCTURE_FIELDS: FieldDef[] = [
  { name: 'employee_id', label: 'Employee', type: 'lookup', lookup: 'employees', required: true },
  { name: 'effective_from', label: 'Effective From', type: 'date', required: true, hint: 'Applies To Payroll Months Ending On Or After This Date.' },
  { name: 'basic', label: 'Basic (Monthly)', type: 'money', required: true },
  { name: 'hra', label: 'House Rent Allowance', type: 'money', initial: '0' },
  { name: 'conveyance', label: 'Conveyance', type: 'money', initial: '0' },
  { name: 'special_allowance', label: 'Special Allowance', type: 'money', initial: '0' },
  { name: 'other_allowance', label: 'Other Allowance', type: 'money', initial: '0' },
  { name: 'pf_applicable', label: 'Deduct Provident Fund (PF)', type: 'bool' },
  { name: 'professional_tax', label: 'Professional Tax (Monthly)', type: 'money', initial: '0' },
  { name: 'tds', label: 'Income Tax / TDS (Monthly)', type: 'money', initial: '0' },
  { name: 'other_deduction', label: 'Other Fixed Deduction', type: 'money', initial: '0' },
  { name: 'notes', label: 'Notes', wide: true },
];

/** Login choices for linking an employee; loaded only for users who can see the user list. */
export function useLoginOptions() {
  const { can } = useAuth();
  const { data } = useAsync(() => (can('users.view') ? adminApi.get<{ items: { id: number; name: string; email: string }[] }>(`/users${qs({ perPage: 100, active: 1 })}`) : Promise.resolve({ items: [] })), [can('users.view')]);
  return (data?.items ?? []).map((u) => ({ value: String(u.id), label: `${u.name} (${u.email})` }));
}

type Tab = 'employees' | 'departments' | 'salaries';

export default function EmployeesPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs: [Tab, string][] = [['employees', 'Employees'], ['departments', 'Departments'], ...(can('payroll.view') ? [['salaries', 'Salary Structures'] as [Tab, string]] : [])];
  const tab = (tabs.find(([k]) => k === params.get('tab'))?.[0] ?? 'employees') as Tab;
  return (
    <>
      <PageHeader title="Employee Management" description="Employee Profiles, Departments, Designations And Salary Details." />
      <ModuleTabs label="Employees" tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'employees' && <EmployeeList />}
      {tab === 'departments' && <Departments />}
      {tab === 'salaries' && <Structures />}
    </>
  );
}

function EmployeeList() {
  const { can } = useAuth();
  const o = useOptions();
  const logins = useLoginOptions();
  const fields = useMemo(() => employeeFields(can('payroll.manage'), logins), [can, logins]);
  const { data: depts } = useAsync(() => adminApi.get<{ items: Department[] }>('/departments?perPage=100'), []);
  const columns: Column<Employee>[] = useMemo(() => [
    { key: 'name', header: 'Employee', render: (e) => <Main title={e.name} sub={`${e.employee_code}${e.email ? ` · ${e.email}` : ''}`} to={`/admin/employees/${e.id}`} /> },
    { key: 'dept', header: 'Department', render: (e) => <Main title={e.department_name ?? <Muted>—</Muted>} sub={e.designation} /> },
    { key: 'type', header: 'Type', render: (e) => <Muted>{label(e.employment_type)}</Muted> },
    { key: 'joined', header: 'Joined', render: (e) => <DateCell v={e.joining_date} /> },
    { key: 'manager', header: 'Reports To', render: (e) => <Muted>{e.manager_name}</Muted> },
    { key: 'login', header: 'Login', render: (e) => (e.user_email ? <Main title={e.user_role} sub={e.user_email} /> : <Muted>Not Linked</Muted>) },
    { key: 'status', header: 'Status', render: (e) => <Status value={e.status === 'exited' ? 'cancelled' : e.status === 'on_notice' ? 'on_hold' : 'active'} /> },
  ], []);
  void o;
  return (
    <ResourcePage<Employee>
      embedded
      resource="employees"
      title="Employees"
      singular="employee"
      perms={{ create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage', export: 'employees.view' }}
      columns={columns}
      fields={fields}
      searchPlaceholder="Name, Employee ID, Email Or Designation"
      filters={[
        { key: 'department', label: 'Department', options: idOptions(depts?.items ?? []), allLabel: 'All Departments' },
        { key: 'status', label: 'Status', options: opts(EMPLOYEE_STATUS), allLabel: 'Any Status' },
        { key: 'type', label: 'Type', options: opts(EMPLOYMENT_TYPES), allLabel: 'All Types' },
        { key: 'login', label: 'Login', options: [{ value: 'yes', label: 'Has A Login' }, { value: 'no', label: 'No Login' }], allLabel: 'With Or Without Login' },
      ]}
      range={{ label: 'Joined' }}
      sorts={[['name', 'Name'], ['code', 'Employee ID'], ['joined', 'Recently Joined'], ['department', 'Department']]}
      canDelete={(e) => e.payslips === 0}
      formSize="xl"
      emptyText="employees"
    />
  );
}

function Departments() {
  const columns: Column<Department>[] = useMemo(() => [
    { key: 'name', header: 'Department', render: (d) => <Main title={d.name} sub={d.description} to={`/admin/employees?tab=employees&department=${d.id}`} /> },
    { key: 'n', header: 'Employees', render: (d) => <span className="tabular-nums">{d.employees}</span> },
    { key: 'active', header: 'Status', render: (d) => <Status value={d.is_active ? 'active' : 'on_hold'} /> },
  ], []);
  return (
    <ResourcePage<Department>
      embedded resource="departments" title="Departments" singular="department"
      perms={{ create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage', export: 'employees.view' }}
      columns={columns}
      fields={[{ name: 'name', label: 'Department Name', required: true }, { name: 'is_active', label: 'Active', type: 'bool', initial: true }, { name: 'description', label: 'Description', wide: true }]}
      searchPlaceholder="Department" sorts={[['name', 'Name'], ['size', 'Largest']]} canDelete={(d) => d.employees === 0} formSize="md" emptyText="departments"
    />
  );
}

function Structures() {
  const columns: Column<Structure>[] = useMemo(() => [
    { key: 'emp', header: 'Employee', render: (s) => <Main title={s.employee_name} sub={s.employee_code} to={`/admin/employees/${s.employee_id}`} /> },
    { key: 'from', header: 'Effective From', render: (s) => <div className="space-y-0.5"><DateCell v={s.effective_from} />{s.is_current && <p className="text-[0.7rem] font-semibold text-emerald-700">Current</p>}</div> },
    { key: 'gross', header: 'Monthly Gross', className: 'text-right', render: (s) => <Money v={s.monthly_gross} /> },
    { key: 'basic', header: 'Basic', className: 'text-right', render: (s) => <Money v={s.basic} /> },
    { key: 'allow', header: 'Allowances', className: 'text-right', render: (s) => <Money v={s.hra + s.conveyance + s.special_allowance + s.other_allowance} /> },
    { key: 'ded', header: 'Fixed Deductions', render: (s) => <Muted>{[Number(s.pf_applicable) ? 'PF' : null, s.professional_tax ? `PT ₹${s.professional_tax}` : null, s.tds ? `TDS ₹${s.tds.toLocaleString('en-IN')}` : null].filter(Boolean).join(' · ') || '—'}</Muted> },
  ], []);
  return (
    <ResourcePage<Structure>
      embedded resource="salary-structures" title="Salary Structures" singular="salary structure"
      description="Monthly Salary Components. Add A New Structure With A Later Start Date For A Raise; The Payroll Picks The One In Force For Each Month."
      perms={{ create: 'payroll.manage', edit: 'payroll.manage', delete: 'payroll.manage', export: 'payroll.view' }}
      columns={columns} fields={STRUCTURE_FIELDS} searchPlaceholder="Employee Name Or ID"
      filters={[{ key: 'current', label: 'Current', options: [{ value: '1', label: 'Current Structures Only' }], allLabel: 'All Structures' }]}
      sorts={[['employee', 'Employee'], ['latest', 'Latest First'], ['gross', 'Highest Gross']]}
      canEdit={(s) => !s.used_in_payroll} canDelete={(s) => !s.used_in_payroll} formSize="lg" emptyText="salary structures"
    />
  );
}

// ------------------------------------------------------------------ employee profile
export function EmployeeDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const logins = useLoginOptions();
  const { data, error, loading, reload } = useAdminQuery<{ item: Employee }>(`/employees/${id}`);
  const [edit, setEdit] = useState(false);
  const [month, setMonth] = useState(thisMonth());
  const att = useAdminQuery<{ employees: { id: number; summary: MonthSummary | null }[] }>(can('attendance.view_all') ? `/attendance/register?month=${month}&q=${encodeURIComponent(data?.item.employee_code ?? '')}` : null);
  const hist = useAdminQuery<{ items: { id: number; month: string; run_status: string; paid_days: number; lop_days: number; total_earnings: number; total_deductions: number; net_pay: number; payment_status: string }[]; structures: Structure[] }>(can('payroll.view') ? `/employees/${id}/salary-history` : null);
  const fields = useMemo(() => employeeFields(can('payroll.manage'), logins), [can, logins]);
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-64 w-full rounded-card" /> : null;
  const e = data.item;
  const summary = att.data?.employees.find((x) => x.id === e.id)?.summary;
  return (
    <>
      <Link to="/admin/employees" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> Employees</Link>
      <PageHeader eyebrow={e.employee_code} title={e.name} description={[e.designation, e.department_name, label(e.employment_type)].filter(Boolean).join(' · ')}
        actions={can('employees.manage') && <Button size="sm" icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setEdit(true)}>Edit</Button>} />
      <div className="grid gap-5 xl:grid-cols-[1fr_1.5fr]">
        <div className="space-y-5">
          <Panel title="Profile">
            <Facts items={[
              ['Employee ID', e.employee_code], ['Status', <Status key="s" value={e.status === 'exited' ? 'cancelled' : e.status === 'on_notice' ? 'on_hold' : 'active'} />], ['Joined', <DateCell key="j" v={e.joining_date} />],
              ['Exit Date', e.exit_date ? <DateCell key="x" v={e.exit_date} /> : null], ['Reports To', e.manager_name], ['Work Location', e.work_location], ['Email', e.email], ['Mobile', e.phone],
              ['Date Of Birth', e.date_of_birth ? <DateCell key="b" v={e.date_of_birth} /> : null], ['Gender', label(e.gender)], ['CRM Login', e.user_email ? `${e.user_email} (${e.user_role})` : 'Not Linked'],
              ['Emergency Contact', e.emergency_contact], ['Address', e.address],
            ]} />
          </Panel>
          {can('payroll.view') && (
            <Panel title="Bank & Tax" subtitle="Visible Only To Payroll Roles">
              <Facts items={[['PAN', e.pan_no], ['UAN', e.uan_no], ['Bank', e.bank_name], ['Account Number', e.bank_account_no], ['IFSC', e.bank_ifsc]]} />
            </Panel>
          )}
        </div>
        <div className="min-w-0 space-y-5">
          {can('attendance.view_all') && (
            <Panel title={`Attendance — ${monthName(month)}`} actions={<MonthPicker value={month} onChange={setMonth} max={thisMonth()} />}>
              {summary ? <div className="space-y-4"><SummaryChips s={summary} /><MonthCalendar month={month} days={summary.days} /><Legend /></div> : <p className="py-6 text-center text-sm text-ink-muted">{att.loading ? <span className="inline-flex items-center gap-2"><Spinner className="h-4 w-4" /> Loading…</span> : 'Not Employed In This Month.'}</p>}
            </Panel>
          )}
          {can('payroll.view') && hist.data && (
            <>
              <Panel title="Salary Structures" bodyClass="px-2 pb-3 pt-1" actions={<Link to={`/admin/employees?tab=salaries&q=${encodeURIComponent(e.employee_code)}`} className="text-xs font-medium text-brand-700 hover:underline">Manage</Link>}>
                {hist.data.structures.length === 0 ? <p className="px-3 py-4 text-sm text-ink-muted">No Salary Structure Yet — Payroll Will Skip This Employee.</p> : (
                  <ul className="divide-y divide-stone-200/60 text-sm">
                    {hist.data.structures.map((s) => <li key={s.id} className="flex justify-between gap-3 px-3 py-2"><span>From <DateCell v={s.effective_from} /></span><span className="font-medium"><Money v={s.monthly_gross} /> / month</span></li>)}
                  </ul>
                )}
              </Panel>
              <Panel title="Salary History" bodyClass="px-0 pb-2 pt-1" actions={<ExportButtons href={`/api/admin/employees/${e.id}/salary-history`} label="Export Salary History" />}>
                {hist.data.items.length === 0 ? <p className="px-5 py-4 text-sm text-ink-muted">No Payroll Yet.</p> : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[620px] text-sm">
                      <thead><tr className="border-b border-stone-200/70 text-left text-[0.7rem] tracking-[0.01em] text-ink-soft">{['Month', 'Paid Days', 'Earnings', 'Deductions', 'Net Pay', 'Status', ''].map((h) => <th key={h} className="px-4 py-2 font-semibold">{h}</th>)}</tr></thead>
                      <tbody className="divide-y divide-stone-200/60">
                        {hist.data.items.map((i) => (
                          <tr key={i.id}>
                            <td className="px-4 py-2 font-medium">{monthName(i.month)}</td>
                            <td className="px-4 py-2 tabular-nums">{i.paid_days}{i.lop_days ? <span className="text-xs text-red-700"> ({i.lop_days} LOP)</span> : null}</td>
                            <td className="px-4 py-2"><Money v={i.total_earnings} /></td>
                            <td className="px-4 py-2"><Money v={i.total_deductions} /></td>
                            <td className="px-4 py-2 font-semibold"><Money v={i.net_pay} /></td>
                            <td className="px-4 py-2"><Status value={i.run_status === 'draft' ? 'draft' : i.payment_status} /></td>
                            <td className="px-4 py-2 text-right">{i.run_status !== 'draft' && <a href={`/api/admin/payroll-items/${i.id}/payslip.pdf`} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"><Download className="h-3.5 w-3.5" aria-hidden />PDF</a>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </>
          )}
        </div>
      </div>
      <RecordDialog open={edit} title={`Edit ${e.name}`} resource="employees" fields={fields} row={e} size="xl" onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />
    </>
  );
}
