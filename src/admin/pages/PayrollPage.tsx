import { useLayoutEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertTriangle, ArrowLeft, BadgeIndianRupee, CheckCircle2, Download, FileArchive, Lock, Pencil, Plus, RefreshCw, Trash2, Undo2 } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation, type Paged } from '../useAdmin';
import { Main, Money, Muted, Status } from '../crm/cells';
import { shiftMonth, thisMonth } from '../crm/hr';
import { label, METHODS, opts } from '../crm/labels';
import { DataTable, ExportButtons, NoResults, PageHeader, Pagination, StatCard, type Column } from '../ui/kit';
import { today, useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { ConfirmDialog, Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useNavigate, useParams } from '@/lib/router';
import { cn } from '@/lib/cn';
import { formatDateTime, inr } from '@/lib/format';

interface Run { id: number; month: string; label: string; status: string; employees: number; total_gross: number; total_deductions: number; total_net: number; paid_count: number; pending_count: number; created_by_name: string | null; approved_by_name: string | null; approved_at: string | null; created_at: string; notes: string | null }
export interface Item {
  id: number; employee_id: number; employee_code: string; employee_name: string; department: string | null; designation: string | null; days_in_month: number; employed_days: number; present_days: number;
  paid_leave_days: number; unpaid_leave_days: number; absent_days: number; incomplete_days: number; off_days: number; late_count: number; late_lop_days: number; lop_days: number; paid_days: number;
  monthly_gross: number; basic: number; hra: number; conveyance: number; special_allowance: number; other_allowance: number; bonus: number; incentive: number; arrears: number;
  pf: number; professional_tax: number; tds: number; structure_deduction: number; advance_deduction: number; other_deduction: number; total_earnings: number; total_deductions: number; net_pay: number;
  payment_status: string; paid_on: string | null; payment_method: string | null; payment_reference: string | null; notes: string | null;
}

export default function PayrollPage() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useAdminQuery<Paged<Run>>(`/payroll-runs?page=${page}`);
  const [open, setOpen] = useState(false);
  const columns: Column<Run>[] = [
    { key: 'm', header: 'Month', render: (r) => <Main title={r.label} sub={`Prepared By ${r.created_by_name ?? '—'}`} to={`/admin/payroll/${r.id}`} /> },
    { key: 'e', header: 'Employees', render: (r) => <span className="tabular-nums">{r.employees}</span> },
    { key: 'g', header: 'Gross', className: 'text-right', render: (r) => <Money v={r.total_gross} /> },
    { key: 'd', header: 'Deductions', className: 'text-right', render: (r) => <Money v={r.total_deductions} /> },
    { key: 'n', header: 'Net Pay', className: 'text-right', render: (r) => <span className="font-semibold"><Money v={r.total_net} /></span> },
    { key: 's', header: 'Status', render: (r) => <div><Status value={r.status === 'approved' ? 'accepted' : r.status} /><p className="text-[0.7rem] text-ink-soft">{r.status === 'draft' ? 'Draft' : `${r.paid_count}/${r.employees} Paid`}</p></div> },
  ];
  return (
    <>
      <PageHeader title="Payroll & Salary" description="Monthly Salary From Structures, Attendance And Leave — Prepared As A Draft, Approved, Then Paid. Paid Salaries Post To Accounts."
        actions={can('payroll.manage') && <Button icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setOpen(true)}>Prepare Payroll</Button>} />
      <DataTable caption="Payroll Runs" columns={columns} rows={data?.items} loading={loading} error={error} onRetry={reload} rowKey={(r) => r.id} empty={<NoResults filtered={false} what="Payroll Runs" />} />
      {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={setPage} />}
      <Generate open={open} onClose={() => setOpen(false)} onDone={(id) => navigate(`/admin/payroll/${id}`)} />
      <p className="mt-4 text-xs text-ink-soft">Need Salary Structures First? <Link to="/admin/employees?tab=salaries" className="text-brand-700 hover:underline">Employees › Salary Structures</Link></p>
    </>
  );
}

function Generate({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (id: number) => void }) {
  const [month, setMonth] = useState(shiftMonth(thisMonth(), -1));
  const { errors, busy, save } = useSave();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let id = 0;
    if (await save(async () => { id = (await adminApi.post<{ id: number }>('/payroll-runs', { month })).id; }, 'Payroll Prepared As A Draft.')) onDone(id);
  };
  return (
    <Modal open={open} onClose={onClose} title="Prepare Payroll" description="Calculates Every Employee’s Salary From Their Structure, Attendance And Leave. You Can Adjust And Recalculate Before Approving.">
      <form onSubmit={submit} className="space-y-4">
        <Input label="Month" type="month" required value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value)} error={errors.month} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Prepare</Button></div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ one run
export function PayrollRunPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useAdminQuery<{ run: Run; items: Item[]; skipped: { id: number; name: string; employee_code: string }[]; checks: { pending_leave: number; pending_corrections: number; missing_checkouts: number } }>(`/payroll-runs/${id}`);
  const { busy, run } = useMutation();
  const [adjust, setAdjust] = useState<Item | null>(null);
  const [detail, setDetail] = useState<Item | null>(null);
  const [pay, setPay] = useState<Item | 'all' | null>(null);
  const [confirm, setConfirm] = useState<'approve' | 'delete' | 'reopen' | null>(null);
  const columns = useMemo<Column<Item>[]>(() => [
    { key: 'emp', header: 'Employee', render: (i) => <button type="button" onClick={() => setDetail(i)} className="text-left"><Main title={<span className="hover:text-brand-700 hover:underline">{i.employee_name}</span>} sub={[i.employee_code, i.designation].filter(Boolean).join(' · ')} /></button> },
    { key: 'days', header: 'Paid Days', render: (i) => <Main title={<span className="tabular-nums">{i.paid_days} / {i.days_in_month}</span>} sub={i.lop_days ? <span className="text-red-700">{i.lop_days} LOP</span> : 'No LOP'} /> },
    { key: 'gross', header: 'Monthly Gross', className: 'text-right', render: (i) => <Muted><Money v={i.monthly_gross} /></Muted> },
    { key: 'earn', header: 'Earnings', className: 'text-right', render: (i) => <Money v={i.total_earnings} /> },
    { key: 'ded', header: 'Deductions', className: 'text-right', render: (i) => <Money v={i.total_deductions} /> },
    { key: 'net', header: 'Net Pay', className: 'text-right', render: (i) => <span className="font-semibold"><Money v={i.net_pay} /></span> },
    { key: 'pay', header: 'Payment', render: (i) => <div><Status value={i.payment_status} />{i.paid_on && <p className="text-[0.7rem] text-ink-soft">{i.paid_on} · {label(i.payment_method)}</p>}</div> },
  ], []);
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-96 w-full rounded-card" /> : null;
  const r = data.run;
  const draft = r.status === 'draft';
  const manage = can('payroll.manage');
  const go = async (path: string, msg: string, body: unknown = {}) => (await run(() => adminApi.post(path, body), msg)) !== undefined && reload();
  const rowActions: Column<Item> = {
    key: 'act', header: '', className: 'w-px', render: (i) => (
      <div className="flex justify-end gap-1">
        {!draft && <a href={`/api/admin/payroll-items/${i.id}/payslip.pdf`} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-brand-700" aria-label={`Payslip PDF For ${i.employee_name}`} title="Payslip PDF"><Download className="h-4 w-4" aria-hidden /></a>}
        {manage && draft && <button type="button" onClick={() => setAdjust(i)} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-brand-700" aria-label={`Adjust ${i.employee_name}`} title="Bonus, Incentive, Deductions"><Pencil className="h-4 w-4" aria-hidden /></button>}
        {manage && !draft && i.payment_status === 'pending' && <button type="button" onClick={() => setPay(i)} className="grid h-8 w-8 place-items-center rounded-plate text-emerald-700 hover:bg-emerald-50" aria-label={`Record Payment To ${i.employee_name}`} title="Record Payment"><BadgeIndianRupee className="h-4 w-4" aria-hidden /></button>}
        {manage && !draft && i.payment_status === 'pending' && <button type="button" onClick={() => adminApi.patch(`/payroll-items/${i.id}`, { payment_status: 'on_hold' }).then(reload)} className="rounded-plate px-2 text-xs text-ink-soft hover:bg-white hover:text-ink" title="Hold This Salary">Hold</button>}
        {manage && !draft && i.payment_status === 'on_hold' && <button type="button" onClick={() => adminApi.patch(`/payroll-items/${i.id}`, { payment_status: 'pending' }).then(reload)} className="rounded-plate px-2 text-xs text-brand-700 hover:bg-white">Release</button>}
        {manage && i.payment_status === 'paid' && <button type="button" onClick={() => go(`/payroll-items/${i.id}/unpay`, 'Payment Undone.')} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-red-600" aria-label="Undo Payment" title="Undo Payment"><Undo2 className="h-4 w-4" aria-hidden /></button>}
      </div>
    ),
  };
  return (
    <>
      <Link to="/admin/payroll" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> Payroll</Link>
      <PageHeader
        eyebrow={draft ? 'Draft — Not Visible To Employees' : r.status === 'paid' ? 'Paid' : `Approved By ${r.approved_by_name ?? '—'} · ${formatDateTime(r.approved_at)}`}
        title={`Payroll — ${r.label}`}
        actions={
          <>
            {can('hr.reports') && <ExportButtons href={`/api/admin/payroll-runs/${r.id}/export`} label="Export Payroll Report" />}
            <a href={`/api/admin/payroll-runs/${r.id}/payslips.zip`} className="glass-input inline-flex h-9 items-center gap-1.5 rounded-plate px-3 text-sm font-medium text-ink-muted hover:bg-white hover:text-ink"><FileArchive className="h-4 w-4" aria-hidden />Payslips (ZIP)</a>
            {manage && draft && <Button variant="outline" size="sm" loading={busy} icon={<RefreshCw className="h-4 w-4" aria-hidden />} onClick={() => go(`/payroll-runs/${r.id}/recalculate`, 'Recalculated From The Latest Attendance And Leave.')}>Recalculate</Button>}
            {can('payroll.approve') && draft && <Button size="sm" icon={<CheckCircle2 className="h-4 w-4" aria-hidden />} onClick={() => setConfirm('approve')}>Approve</Button>}
            {can('payroll.approve') && !draft && r.paid_count === 0 && <Button variant="ghost" size="sm" onClick={() => setConfirm('reopen')}>Reopen</Button>}
            {manage && !draft && r.pending_count > 0 && <Button variant="accent" size="sm" icon={<BadgeIndianRupee className="h-4 w-4" aria-hidden />} onClick={() => setPay('all')}>Pay All</Button>}
            {manage && draft && <Button variant="ghost" size="sm" aria-label="Delete Draft" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setConfirm('delete')} />}
          </>
        }
      />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:gap-2.5 lg:gap-3 lg:mb-5 lg:grid-cols-4">
        <StatCard label="Employees" value={r.employees} hint={data.skipped.length ? `${data.skipped.length} Without A Salary Structure` : 'Everyone Payable Is Included'} tone={data.skipped.length ? 'alert' : undefined} />
        <StatCard label="Total Earnings" value={inr(r.total_gross, true)} />
        <StatCard label="Total Deductions" value={inr(r.total_deductions, true)} />
        <StatCard label="Net Payable" value={inr(r.total_net, true)} hint={draft ? 'Draft' : `${r.paid_count} Paid · ${r.pending_count} Pending`} />
      </div>
      {draft && (data.checks.pending_leave > 0 || data.checks.pending_corrections > 0 || data.checks.missing_checkouts > 0 || data.skipped.length > 0) && (
        <div className="mb-5 rounded-card bg-amber-50/80 p-4 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
          <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" aria-hidden />Check Before Approving</p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-6">
            {data.checks.pending_leave > 0 && <li>{data.checks.pending_leave} Leave Request(s) In This Month Are Still Pending — <Link to={`/admin/leave?status=pending&month=${r.month}`} className="underline">Review</Link>, Then Recalculate.</li>}
            {data.checks.pending_corrections > 0 && <li>{data.checks.pending_corrections} Attendance Correction(s) Are Pending — <Link to="/admin/attendance?tab=corrections" className="underline">Review</Link>, Then Recalculate.</li>}
            {data.checks.missing_checkouts > 0 && <li>{data.checks.missing_checkouts} Day(s) Have A Missing Check-Out And Are Counted As Loss Of Pay.</li>}
            {data.skipped.length > 0 && <li>No Salary Structure: {data.skipped.map((s) => s.name).join(', ')} — <Link to="/admin/employees?tab=salaries" className="underline">Add One</Link>, Then Recalculate.</li>}
          </ul>
        </div>
      )}
      {!draft && <p className="mb-4 flex items-center gap-2 text-sm text-ink-muted"><Lock className="h-4 w-4" aria-hidden />Attendance And Leave For {r.label} Are Locked While This Payroll Is Approved.</p>}
      <DataTable caption={`Payslips For ${r.label}`} columns={[...columns, rowActions]} rows={data.items} loading={false} error={null} onRetry={reload} rowKey={(i) => i.id} empty={<NoResults filtered={false} what="Payslips" />} />
      <AdjustDialog item={adjust} onClose={() => setAdjust(null)} onSaved={() => { setAdjust(null); reload(); }} />
      <PayDialog target={pay} runId={r.id} onClose={() => setPay(null)} onSaved={() => { setPay(null); reload(); }} />
      <Breakdown item={detail} onClose={() => setDetail(null)} />
      <ConfirmDialog open={confirm === 'approve'} danger={false} title={`Approve Payroll For ${r.label}?`} message={`${r.employees} Payslips Totalling ${inr(r.total_net)} Net. Employees Can Then Download Their Payslips, And Attendance And Leave For The Month Are Locked.`} confirmLabel="Approve Payroll" busy={busy}
        onConfirm={async () => { await go(`/payroll-runs/${r.id}/approve`, 'Payroll Approved.'); setConfirm(null); }} onCancel={() => setConfirm(null)} />
      <ConfirmDialog open={confirm === 'reopen'} danger={false} title="Reopen As Draft?" message="Payslips Are Hidden From Employees Again And Attendance And Leave For The Month Are Unlocked." confirmLabel="Reopen" busy={busy}
        onConfirm={async () => { await go(`/payroll-runs/${r.id}/reopen`, 'Payroll Reopened.'); setConfirm(null); }} onCancel={() => setConfirm(null)} />
      <ConfirmDialog open={confirm === 'delete'} title="Delete This Draft?" message="The Calculated Payslips Are Removed. You Can Prepare The Month Again." confirmLabel="Delete Draft" busy={busy}
        onConfirm={async () => { if ((await run(() => adminApi.del(`/payroll-runs/${r.id}`), 'Draft Deleted.')) !== undefined) navigate('/admin/payroll'); }} onCancel={() => setConfirm(null)} />
    </>
  );
}

function AdjustDialog({ item, onClose, onSaved }: { item: Item | null; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const { errors, busy, save } = useSave();
  const key = item?.id;
  useLayoutEffect(() => { if (item) setV({ bonus: String(item.bonus || ''), incentive: String(item.incentive || ''), arrears: String(item.arrears || ''), advance_deduction: String(item.advance_deduction || ''), other_deduction: String(item.other_deduction || ''), notes: item.notes ?? '' }); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'notes' ? x : x || '0']));
    if (await save(() => adminApi.patch(`/payroll-items/${item!.id}`, body), 'Payslip Updated.')) onSaved();
  };
  const f = (k: string, l: string) => <Input key={k} label={l} inputMode="decimal" value={v[k] ?? ''} onChange={(e) => setV((s) => ({ ...s, [k]: e.target.value }))} error={errors[k]} placeholder="₹ 0" />;
  return (
    <Modal open={!!item} onClose={onClose} title={`Adjust — ${item?.employee_name ?? ''}`} description="One-Time Amounts For This Month Only. Fixed Components Come From The Salary Structure.">
      <form onSubmit={submit} className="space-y-3">
        <p className="text-xs font-semibold tracking-[0.01em] text-ink-soft">Additional Earnings</p>
        <div className="grid grid-cols-3 gap-3">{f('bonus', 'Bonus')}{f('incentive', 'Incentive')}{f('arrears', 'Arrears')}</div>
        <p className="text-xs font-semibold tracking-[0.01em] text-ink-soft">Additional Deductions</p>
        <div className="grid grid-cols-2 gap-3">{f('advance_deduction', 'Salary Advance Recovery')}{f('other_deduction', 'Other (One-Time)')}</div>
        <Textarea label="Note On The Payslip" rows={2} value={v.notes ?? ''} onChange={(e) => setV((s) => ({ ...s, notes: e.target.value }))} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Save & Recalculate</Button></div>
      </form>
    </Modal>
  );
}

function PayDialog({ target, runId, onClose, onSaved }: { target: Item | 'all' | null; runId: number; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState({ paid_on: today(), payment_method: 'bank_transfer', payment_reference: '' });
  const { errors, busy, save } = useSave();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const path = target === 'all' ? `/payroll-runs/${runId}/pay-all` : `/payroll-items/${(target as Item).id}/pay`;
    if (await save(() => adminApi.post(path, v), 'Payment Recorded And Posted To Accounts.')) onSaved();
  };
  return (
    <Modal open={!!target} onClose={onClose} title={target === 'all' ? 'Pay All Pending Salaries' : `Record Payment — ${(target as Item | null)?.employee_name ?? ''}`} description={target && target !== 'all' ? `Net Pay ${inr(target.net_pay)}` : 'Salaries On Hold Are Skipped.'}>
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Input label="Paid On" type="date" required value={v.paid_on} onChange={(e) => setV((s) => ({ ...s, paid_on: e.target.value }))} error={errors.paid_on} />
          <Select label="Method" value={v.payment_method} onChange={(e) => setV((s) => ({ ...s, payment_method: e.target.value }))} options={opts(METHODS.filter((m) => m !== 'home_loan'))} />
        </div>
        <Input label="Reference (UTR / Cheque / Batch)" value={v.payment_reference} onChange={(e) => setV((s) => ({ ...s, payment_reference: e.target.value }))} error={errors.payment_reference} />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Record Payment</Button></div>
      </form>
    </Modal>
  );
}

function Breakdown({ item: i, onClose }: { item: Item | null; onClose: () => void }) {
  const row = (k: string, v: number, strong?: boolean) => <div className={cn('flex justify-between gap-3 py-1', strong && 'border-t border-stone-200 pt-2 font-semibold')}><span className={strong ? '' : 'text-ink-muted'}>{k}</span><span className="tabular-nums">{inr(v)}</span></div>;
  return (
    <Modal open={!!i} onClose={onClose} drawer title={i?.employee_name ?? ''} description={i ? `${i.employee_code} · ${i.designation ?? ''}` : undefined}>
      {i && (
        <div className="space-y-5 text-sm">
          <section>
            <h3 className="mb-2 font-semibold">Attendance</h3>
            <dl className="grid grid-cols-3 gap-2">
              {[['Days In Month', i.days_in_month], ['Employed Days', i.employed_days], ['Paid Days', i.paid_days], ['Present', i.present_days], ['Weekly Off / Holiday', i.off_days], ['Paid Leave', i.paid_leave_days],
                ['Absent', i.absent_days], ['Unpaid Leave', i.unpaid_leave_days], ['Missing Check-Out', i.incomplete_days], ['Late Arrivals', i.late_count], ['Late Penalty (Days)', i.late_lop_days], ['LOP Days', i.lop_days]].map(([k, v]) => (
                <div key={String(k)} className={cn('rounded-xl px-3 py-2 ring-1 ring-inset', k === 'LOP days' && Number(v) > 0 ? 'bg-red-50 ring-red-200' : 'bg-white/70 ring-stone-200/70')}><dt className="text-[0.68rem] text-ink-soft">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>
              ))}
            </dl>
          </section>
          <section>
            <h3 className="mb-1 font-semibold">Earnings <span className="font-normal text-ink-soft">(Monthly Gross {inr(i.monthly_gross)} × {i.paid_days}/{i.days_in_month})</span></h3>
            {row('Basic', i.basic)}{row('House Rent Allowance', i.hra)}{row('Conveyance', i.conveyance)}{row('Special Allowance', i.special_allowance)}{row('Other Allowance', i.other_allowance)}
            {!!i.bonus && row('Bonus', i.bonus)}{!!i.incentive && row('Incentive', i.incentive)}{!!i.arrears && row('Arrears', i.arrears)}{row('Total Earnings', i.total_earnings, true)}
          </section>
          <section>
            <h3 className="mb-1 font-semibold">Deductions</h3>
            {row('Provident Fund', i.pf)}{row('Professional Tax', i.professional_tax)}{row('TDS', i.tds)}{!!i.structure_deduction && row('Other (Structure)', i.structure_deduction)}
            {!!i.advance_deduction && row('Salary Advance', i.advance_deduction)}{!!i.other_deduction && row('Other (One-Time)', i.other_deduction)}{row('Total Deductions', i.total_deductions, true)}
          </section>
          <div className="rounded-card bg-brand-50 p-4 ring-1 ring-inset ring-brand-200"><p className="text-xs text-ink-muted">Net Pay</p><p className="font-display text-2xl font-semibold text-brand-700">{inr(i.net_pay)}</p></div>
          {i.notes && <p className="text-ink-muted">Note: {i.notes}</p>}
        </div>
      )}
    </Modal>
  );
}

