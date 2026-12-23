import { useMemo, useState, type FormEvent } from 'react';
import { ArrowLeft, BadgeIndianRupee, Pencil, Plus, Trash2 } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation } from '../useAdmin';
import { RecordDialog, ResourcePage } from '../crm/ResourcePage';
import { DateCell, Facts, Main, Money, Muted, PhoneCell, Status } from '../crm/cells';
import { useUserFilterOptions, type FieldDef } from '../crm/fields';
import { BOOKING_STATUS, label, METHODS, opts, PAY_STATUS } from '../crm/labels';
import { idOptions, useOptions } from '../crm/options';
import { ModuleTabs, PageHeader, Panel, StatCard, type Column } from '../ui/kit';
import { today } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Field';
import { ConfirmDialog, Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useSearchParams, useParams } from '@/lib/router';
import { formatDateTime, inr } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useToast } from '@/context/ToastContext';
import type { ApiError } from '@/lib/api';

interface Booking {
  id: number; booking_no: string; customer_id: number; customer_name: string; customer_phone: string; property_id: number; unit_no: string; project_id: number; project_name: string;
  lead_id: number | null; quotation_id: number | null; booking_date: string; agreement_value: number; status: string; sales_rep_id: number | null; sales_rep_name: string | null;
  cancel_reason: string | null; notes: string | null; paid_amount: number; pending_amount: number; overdue_count: number;
  partner_id: number | null; partner_code: string | null; partner_name: string | null;
}
interface Payment {
  id: number; booking_id: number; booking_no: string; customer_name: string; project_name: string; unit_no: string; milestone: string; due_date: string | null; amount: number;
  status: string; paid_on: string | null; method: string | null; reference: string | null; notes: string | null; is_overdue: number;
}

function bookingFields(canPickRep: boolean): FieldDef[] {
  return [
    { name: 'customer_id', label: 'Customer', type: 'lookup', lookup: 'customers', required: true },
    { name: 'property_id', label: 'Unit', type: 'lookup', lookup: 'properties', required: true, lookupParams: () => ({ availability: 'open' }), hint: 'Available Units, And Units Reserved For This Buyer.' },
    { name: 'agreement_value', label: 'Agreement Value', type: 'money', required: true },
    { name: 'booking_date', label: 'Booking Date', type: 'date', initial: today },
    { name: 'lead_id', label: 'From Lead', type: 'lookup', lookup: 'leads', hint: 'The Lead Moves To The Won Stage.' },
    { name: 'quotation_id', label: 'From Quotation', type: 'lookup', lookup: 'quotations' },
    ...(canPickRep ? [{ name: 'sales_rep_id', label: 'Sales Executive', type: 'user', hint: 'You, If Left Empty.' } as FieldDef] : []),
    { name: 'partner_id', label: 'Channel Partner', type: 'lookup', lookup: 'partners', hint: 'Taken From The Lead If Left Empty. Earns Commission On This Booking.' },
    { name: 'status', label: 'Status', type: 'select', options: opts(BOOKING_STATUS), required: true, editOnly: true },
    { name: 'cancel_reason', label: 'Cancellation Reason', show: (v) => v.status === 'cancelled', wide: true },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ];
}

const paymentFields = (fixedBooking: boolean): FieldDef[] => [
  ...(fixedBooking ? [] : [{ name: 'booking_id', label: 'Booking', type: 'lookup', lookup: 'bookings', required: true } as FieldDef]),
  { name: 'milestone', label: 'Milestone', required: true, placeholder: 'E.g. Booking Amount, Agreement, Registration' },
  { name: 'amount', label: 'Amount', type: 'money', required: true },
  { name: 'due_date', label: 'Due Date', type: 'date' },
  { name: 'status', label: 'Status', type: 'select', options: opts(PAY_STATUS), required: true, initial: 'pending' },
  { name: 'paid_on', label: 'Paid On', type: 'date', show: (v) => v.status === 'paid' },
  { name: 'method', label: 'Method', type: 'select', options: opts(METHODS), show: (v) => v.status === 'paid' },
  { name: 'reference', label: 'Reference / UTR / Cheque No.', show: (v) => v.status === 'paid' },
  { name: 'notes', label: 'Notes', wide: true },
];

export default function BookingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as 'bookings' | 'payments') || 'bookings';
  return (
    <>
      <PageHeader title="Sales & Bookings" description="Bookings, Agreement Values And The Payment Schedule Against Each One." />
      <ModuleTabs label="Sales & Bookings" tabs={[['bookings', 'Bookings'], ['payments', 'Payment Schedule']]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'payments' ? <Payments /> : <Bookings />}
    </>
  );
}

function Progress({ paid, total }: { paid: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
  return (
    <div className="min-w-[7rem]">
      <div className="flex justify-between text-[0.72rem] text-ink-soft"><span>{inr(paid, true)}</span><span>{pct}%</span></div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone-200/70" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Received">
        <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-brand-600" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Bookings() {
  const { can } = useAuth();
  const o = useOptions();
  const [params] = useSearchParams();
  const reps = useUserFilterOptions(false);
  const fields = useMemo(() => bookingFields(can('bookings.edit')), [can]);
  const columns: Column<Booking>[] = useMemo(() => [
    { key: 'no', header: 'Booking', render: (b) => <Main title={b.booking_no} sub={<DateCell v={b.booking_date} />} to={`/admin/bookings/${b.id}`} /> },
    { key: 'customer', header: 'Customer', render: (b) => <Main title={b.customer_name} to={`/admin/customers/${b.customer_id}`} /> },
    { key: 'unit', header: 'Project / Unit', render: (b) => <Main title={b.project_name} sub={`Unit ${b.unit_no}`} /> },
    { key: 'value', header: 'Agreement Value', className: 'text-right', render: (b) => <Money v={b.agreement_value} /> },
    { key: 'received', header: 'Received', render: (b) => <Progress paid={b.paid_amount} total={b.agreement_value} /> },
    { key: 'status', header: 'Status', render: (b) => <div className="space-y-1"><Status value={b.status} />{b.overdue_count > 0 && b.status !== 'cancelled' && <p className="text-[0.7rem] font-medium text-red-700">{b.overdue_count} Overdue</p>}</div> },
    { key: 'rep', header: 'Sales Executive', render: (b) => <Muted>{b.sales_rep_name}</Muted> },
  ], []);
  const prefill = () => {
    const v: Record<string, string> = {};
    for (const [k, f] of [['customer', 'customer_id'], ['property', 'property_id'], ['lead', 'lead_id'], ['quotation', 'quotation_id'], ['value', 'agreement_value']]) if (params.get(k)) v[f] = params.get(k)!;
    return v;
  };
  return (
    <ResourcePage<Booking>
      embedded
      resource="bookings"
      title="Bookings"
      singular="booking"
      perms={{ create: 'bookings.create', edit: 'bookings.edit', delete: 'bookings.delete', export: 'bookings.view' }}
      columns={columns}
      fields={fields}
      searchPlaceholder="Booking No., Customer, Project Or Unit"
      filters={[
        { key: 'status', label: 'Status', options: opts(BOOKING_STATUS), allLabel: 'All Statuses' },
        { key: 'project', label: 'Project', options: idOptions(o.projects), allLabel: 'All Projects' },
        { key: 'rep', label: 'Sales Executive', options: reps, allLabel: 'Everyone' },
      ]}
      range={{ label: 'Booked' }}
      sorts={[['newest', 'Newest First'], ['oldest', 'Oldest First'], ['value', 'Highest Value'], ['number', 'Booking Number']]}
      newValues={prefill}
      canDelete={(b) => b.paid_amount === 0}
      emptyText="bookings"
    />
  );
}

export function MarkPaid({ payment, onDone, small }: { payment: { id: number; amount: number; milestone: string; status: string }; onDone: () => void; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ paid_on: today(), method: 'bank_transfer', reference: '' });
  const { busy, run } = useMutation();
  if (payment.status !== 'pending') return null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => adminApi.patch(`/payments/${payment.id}`, { status: 'paid', ...v }), 'Payment Recorded And Posted To Accounts.');
    if (ok !== undefined) {
      setOpen(false);
      onDone();
    }
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cn('inline-flex items-center gap-1 rounded-plate text-emerald-700 hover:bg-emerald-50', small ? 'h-8 w-8 justify-center' : 'h-8 px-2 text-xs font-medium')} title="Mark Paid" aria-label={`Mark ${payment.milestone} Paid`}>
        <BadgeIndianRupee className="h-4 w-4" aria-hidden />{!small && 'Mark Paid'}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Record Payment — ${payment.milestone}`} description={inr(payment.amount)}>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Paid On" type="date" required value={v.paid_on} onChange={(e) => setV((s) => ({ ...s, paid_on: e.target.value }))} />
            <Select label="Method" value={v.method} onChange={(e) => setV((s) => ({ ...s, method: e.target.value }))} options={opts(METHODS)} />
            <Input label="Reference / UTR / Cheque No." className="sm:col-span-2" value={v.reference} onChange={(e) => setV((s) => ({ ...s, reference: e.target.value }))} />
          </div>
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" loading={busy}>Record Payment</Button></div>
        </form>
      </Modal>
    </>
  );
}

function Payments() {
  const { can } = useAuth();
  const o = useOptions();
  const columns: Column<Payment>[] = useMemo(() => [
    { key: 'booking', header: 'Booking', render: (p) => <Main title={p.booking_no} sub={p.customer_name} to={`/admin/bookings/${p.booking_id}`} /> },
    { key: 'unit', header: 'Project / Unit', render: (p) => <Main title={p.project_name} sub={`Unit ${p.unit_no}`} /> },
    { key: 'milestone', header: 'Milestone', render: (p) => p.milestone },
    { key: 'due', header: 'Due', render: (p) => <span className={p.is_overdue ? 'font-medium text-red-700' : ''}><DateCell v={p.due_date} /></span> },
    { key: 'amount', header: 'Amount', className: 'text-right', render: (p) => <Money v={p.amount} /> },
    { key: 'status', header: 'Status', render: (p) => <Status value={p.is_overdue ? 'overdue' : p.status} /> },
    { key: 'paid', header: 'Paid', render: (p) => (p.paid_on ? <Main title={<DateCell v={p.paid_on} />} sub={[label(p.method), p.reference].filter(Boolean).join(' · ')} /> : <Muted>—</Muted>) },
  ], []);
  return (
    <ResourcePage<Payment>
      embedded
      resource="payments"
      title="Payments"
      singular="instalment"
      description="Every Instalment Due Or Received. Paid Instalments Post To Accounts Automatically."
      perms={{ create: 'bookings.edit', edit: 'bookings.edit', delete: 'bookings.edit', export: 'bookings.view' }}
      columns={columns}
      fields={paymentFields(false)}
      searchPlaceholder="Booking, Customer, Milestone Or Reference"
      filters={[
        { key: 'due', label: 'Due', options: [{ value: 'overdue', label: 'Overdue' }, { value: 'next30', label: 'Due In 30 Days' }, { value: 'pending', label: 'All Pending' }], allLabel: 'Any' },
        { key: 'status', label: 'Status', options: opts(PAY_STATUS), allLabel: 'All Statuses' },
        { key: 'method', label: 'Method', options: opts(METHODS), allLabel: 'Any Method' },
        { key: 'project', label: 'Project', options: idOptions(o.projects), allLabel: 'All Projects' },
      ]}
      range={{ label: 'Paid' }}
      sorts={[['due', 'Due Date'], ['paid', 'Recently Paid'], ['amount', 'Largest'], ['newest', 'Newest']]}
      rowActions={can('bookings.edit') ? (p, reload) => <MarkPaid payment={p} onDone={reload} small /> : undefined}
      emptyText="instalments"
    />
  );
}

// ------------------------------------------------------------------ booking detail
interface BookingDetail { item: Booking; payments: Payment[]; tasks: { id: number; title: string; status: string; due_at: string; assigned_name: string | null }[] }

export function BookingDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const { data, error, loading, reload } = useAdminQuery<BookingDetail>(`/bookings/${id}`);
  const [dialog, setDialog] = useState<'edit' | 'payment' | null>(null);
  const [editPay, setEditPay] = useState<Payment | null>(null);
  const [delPay, setDelPay] = useState<Payment | null>(null);
  const fields = useMemo(() => bookingFields(can('bookings.edit')), [can]);
  const pFields = useMemo(() => paymentFields(true), []);
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-96 w-full rounded-card" /> : null;
  const b = data.item;
  const scheduled = data.payments.filter((p) => p.status !== 'cancelled').reduce((a, p) => a + p.amount, 0);
  const canPay = can('bookings.edit') && b.status !== 'cancelled';
  const removePayment = async () => {
    if (!delPay) return;
    try {
      await adminApi.del(`/payments/${delPay.id}`);
      toast('Instalment Deleted.');
      reload();
    } catch (e) {
      toast((e as ApiError).message, 'error');
    }
    setDelPay(null);
  };
  return (
    <>
      <Link to="/admin/bookings" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> Bookings</Link>
      <PageHeader
        title={b.booking_no}
        description={`${b.project_name} · Unit ${b.unit_no} · ${b.customer_name}`}
        actions={can('bookings.edit') && <Button size="sm" icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setDialog('edit')}>{b.status === 'cancelled' ? 'Edit Notes' : 'Edit / Cancel'}</Button>}
      />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:gap-2.5 lg:gap-3 lg:mb-5 lg:grid-cols-4">
        <StatCard label="Agreement Value" value={inr(b.agreement_value, true)} hint={<Status value={b.status} />} />
        <StatCard label="Received" value={inr(b.paid_amount, true)} hint={`${b.agreement_value ? Math.round((b.paid_amount / b.agreement_value) * 100) : 0}% Of Agreement Value`} />
        <StatCard label="Pending" value={inr(b.pending_amount, true)} hint={b.overdue_count ? `${b.overdue_count} Instalment(s) Overdue` : 'Nothing Overdue'} tone={b.overdue_count ? 'alert' : undefined} />
        <StatCard label="Not Yet Scheduled" value={inr(Math.max(0, b.agreement_value - scheduled), true)} hint="Agreement Value Minus The Schedule" />
      </div>
      {b.status === 'cancelled' && <p className="glass mb-5 rounded-card px-4 py-3 text-sm text-ink-muted">Cancelled — {b.cancel_reason}. The Unit Has Been Released To Inventory.</p>}
      <div className="grid gap-5 xl:grid-cols-[1.7fr_1fr]">
        <Panel title="Payment Schedule" subtitle="Paid Instalments Post To Accounts Automatically." actions={canPay && <Button size="sm" variant="quiet" icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setDialog('payment')}>Add Instalment</Button>} bodyClass="px-2 pb-3 pt-1">
          {data.payments.length === 0 ? <p className="px-3 py-6 text-center text-sm text-ink-muted">No Instalments Yet. Add The Payment Plan Agreed With The Buyer.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-sm">
                <thead><tr className="text-left text-[0.7rem] tracking-[0.01em] text-ink-soft"><th className="px-3 py-2 font-semibold">Milestone</th><th className="px-3 py-2 font-semibold">Due</th><th className="px-3 py-2 text-right font-semibold">Amount</th><th className="px-3 py-2 font-semibold">Status</th><th className="px-3 py-2 font-semibold">Paid</th><th /></tr></thead>
                <tbody className="divide-y divide-stone-200/60">
                  {data.payments.map((p) => (
                    <tr key={p.id}>
                      <td className="px-3 py-2">{p.milestone}</td>
                      <td className={cn('px-3 py-2', p.is_overdue ? 'font-medium text-red-700' : '')}><DateCell v={p.due_date} /></td>
                      <td className="px-3 py-2 text-right"><Money v={p.amount} /></td>
                      <td className="px-3 py-2"><Status value={p.is_overdue ? 'overdue' : p.status} /></td>
                      <td className="px-3 py-2 text-xs text-ink-muted">{p.paid_on ? <><DateCell v={p.paid_on} /> · {label(p.method)}{p.reference ? ` · ${p.reference}` : ''}</> : '—'}</td>
                      <td className="px-2 py-1 text-right">
                        {can('bookings.edit') && (
                          <div className="flex justify-end gap-1">
                            <MarkPaid payment={p} onDone={reload} small />
                            <button type="button" onClick={() => setEditPay(p)} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-brand-700" aria-label={`Edit ${p.milestone}`}><Pencil className="h-4 w-4" aria-hidden /></button>
                            <button type="button" onClick={() => setDelPay(p)} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-red-600" aria-label={`Delete ${p.milestone}`}><Trash2 className="h-4 w-4" aria-hidden /></button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <div className="space-y-5">
          <Panel title="Booking">
            <Facts items={[
              ['Customer', <Link key="c" to={`/admin/customers/${b.customer_id}`} className="text-brand-700 hover:underline">{b.customer_name}</Link>], ['Phone', <PhoneCell key="p" phone={b.customer_phone} />],
              ['Booking Date', <DateCell key="d" v={b.booking_date} />], ['Sales Executive', b.sales_rep_name],
              ['Channel Partner', b.partner_id ? <Link key="cp" to={`/admin/partners/${b.partner_id}`} className="text-brand-700 hover:underline">{b.partner_name} · {b.partner_code}</Link> : null],
              ['Lead', b.lead_id ? <Link key="l" to={`/admin/leads/${b.lead_id}`} className="text-brand-700 hover:underline">Open Lead</Link> : null],
              ['Quotation', b.quotation_id ? <Link key="q" to={`/admin/quotations/${b.quotation_id}`} className="text-brand-700 hover:underline">Open Quotation</Link> : null],
            ]} />
            {b.notes && <p className="mt-4 whitespace-pre-wrap text-sm text-ink-muted">{b.notes}</p>}
          </Panel>
          <Panel title="Tasks" bodyClass="px-2 pb-3 pt-1">
            {data.tasks.length === 0 ? <p className="px-3 py-3 text-sm text-ink-muted">No Tasks Linked To This Booking.</p> : (
              <ul className="divide-y divide-stone-200/60 text-sm">
                {data.tasks.map((t) => <li key={t.id} className="flex items-center justify-between gap-2 px-3 py-2"><span className="min-w-0"><span className="block truncate">{t.title}</span><span className="text-xs text-ink-soft">{formatDateTime(t.due_at)} · {t.assigned_name}</span></span><Status value={t.status} /></li>)}
              </ul>
            )}
          </Panel>
        </div>
      </div>
      <RecordDialog open={dialog === 'edit'} title={`Edit ${b.booking_no}`} resource="bookings" fields={fields.filter((f) => !['customer_id'].includes(f.name))} row={b} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reload(); }} />
      <RecordDialog open={dialog === 'payment' || !!editPay} title={editPay ? `Edit ${editPay.milestone}` : 'Add Instalment'} resource="payments" fields={editPay ? pFields : [{ name: 'booking_id', label: 'Booking', type: 'number', show: () => false }, ...pFields]} row={editPay}
        newValues={{ booking_id: String(b.id) }} size="md" onClose={() => { setDialog(null); setEditPay(null); }} onSaved={() => { setDialog(null); setEditPay(null); reload(); }} />
      <ConfirmDialog open={!!delPay} title="Delete This Instalment?" message="If It Was Paid, Its Receipt Is Removed From Accounts Too." confirmLabel="Delete" onConfirm={removePayment} onCancel={() => setDelPay(null)} />
    </>
  );
}
