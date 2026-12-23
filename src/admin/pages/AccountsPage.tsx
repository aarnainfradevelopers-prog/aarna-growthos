import { useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Landmark, Scale } from 'lucide-react';
import { qs } from '../api';
import { useAdminQuery } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { DateCell, Main, Money, Muted, Status } from '../crm/cells';
import type { FieldDef } from '../crm/fields';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, label, METHODS, opts } from '../crm/labels';
import { idOptions, useOptions } from '../crm/options';
import { PageHeader, Panel, RangePicker, rangeParams, StatCard, type Column, type RangeValue } from '../ui/kit';
import { BarList } from '../ui/Charts';
import { today } from '../ui/forms';
import { Link } from '@/lib/router';
import { inr } from '@/lib/format';

interface Entry {
  id: number; entry_date: string; entry_type: 'income' | 'expense'; category: string; amount: number; method: string | null; reference: string | null; party: string | null;
  project_id: number | null; project_name: string | null; booking_id: number | null; booking_no: string | null; payment_id: number | null; notes: string | null;
}
interface Summary { income: number; expense: number; net: number; entries: number; pending: number; overdue: number; overdueCount: number; byCategory: { type: string; category: string; total: number }[] }

const FIELDS: FieldDef[] = [
  { name: 'entry_date', label: 'Date', type: 'date', required: true, initial: today },
  { name: 'entry_type', label: 'Type', type: 'select', options: opts(['expense', 'income']), required: true, initial: 'expense' },
  { name: 'category', label: 'Category', type: 'select', required: true, options: (v) => opts(v.entry_type === 'income' ? INCOME_CATEGORIES.filter((c) => c !== 'customer_payment') : EXPENSE_CATEGORIES) },
  { name: 'amount', label: 'Amount', type: 'money', required: true },
  { name: 'party', label: 'Paid To / Received From' },
  { name: 'method', label: 'Method', type: 'select', options: opts(METHODS) },
  { name: 'reference', label: 'Reference / Invoice No.' },
  { name: 'project_id', label: 'Project', type: 'project' },
  { name: 'booking_id', label: 'Booking', type: 'lookup', lookup: 'bookings' },
  { name: 'notes', label: 'Notes', wide: true },
];

export default function AccountsPage() {
  const o = useOptions();
  const [range, setRange] = useState<RangeValue>({ range: 'month' });
  const [tick, setTick] = useState(0);
  const summary = useAdminQuery<Summary>(`/accounts/summary${qs({ ...rangeParams(range), t: tick })}`);
  const s = summary.data;
  const columns: Column<Entry>[] = useMemo(() => [
    { key: 'date', header: 'Date', render: (e) => <DateCell v={e.entry_date} /> },
    { key: 'type', header: 'Type', render: (e) => <Status value={e.entry_type} /> },
    { key: 'category', header: 'Category', render: (e) => <Main title={label(e.category)} sub={e.payment_id ? 'From A Booking Payment' : undefined} /> },
    { key: 'party', header: 'Party', render: (e) => <Main title={e.party ?? <Muted>—</Muted>} sub={[label(e.method), e.reference].filter(Boolean).join(' · ')} /> },
    { key: 'link', header: 'Project / Booking', render: (e) => (e.booking_id ? <Link to={`/admin/bookings/${e.booking_id}`} className="text-brand-700 hover:underline">{e.booking_no}</Link> : <Muted>{e.project_name}</Muted>) },
    { key: 'amount', header: 'Amount', className: 'text-right', render: (e) => <span className={e.entry_type === 'expense' ? 'text-red-700' : 'text-emerald-700'}>{e.entry_type === 'expense' ? '− ' : '+ '}<Money v={e.amount} /></span> },
  ], []);
  const expenses = (s?.byCategory ?? []).filter((c) => c.type === 'expense').map((c) => ({ label: c.category, value: c.total }));
  return (
    <>
      <PageHeader title="Accounts" description="Income And Expenses. Booking Receipts Are Posted Here Automatically When An Instalment Is Marked Paid." actions={<RangePicker value={range} onChange={setRange} />} />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:gap-2.5 lg:gap-3 lg:mb-5 lg:grid-cols-4">
        <StatCard label="Income" value={inr(s?.income ?? 0, true)} icon={<ArrowDownLeft className="h-4 w-4" aria-hidden />} hint="In The Selected Period" />
        <StatCard label="Expenses" value={inr(s?.expense ?? 0, true)} icon={<ArrowUpRight className="h-4 w-4" aria-hidden />} hint={`${s?.entries ?? 0} Entries In Period`} />
        <StatCard label="Net" value={inr(s?.net ?? 0, true)} icon={<Scale className="h-4 w-4" aria-hidden />} tone={(s?.net ?? 0) < 0 ? 'alert' : undefined} hint="Income Minus Expenses" />
        <StatCard label="Receivables" value={inr(s?.pending ?? 0, true)} icon={<Landmark className="h-4 w-4" aria-hidden />} tone={s?.overdueCount ? 'alert' : undefined} hint={s?.overdueCount ? `${inr(s.overdue, true)} Overdue (${s.overdueCount})` : 'Pending Instalments'} to="/admin/bookings?tab=payments&due=pending" />
      </div>
      {expenses.length > 0 && (
        <Panel title="Expenses By Category" className="mb-5">
          <BarList data={expenses} format={label} valueFormat={(v) => inr(v, true)} />
        </Panel>
      )}
      <ResourcePage<Entry>
        embedded
        resource="ledger"
        title="Ledger"
        singular="ledger entry"
        description="Every Income And Expense Entry."
        perms={{ create: 'accounts.create', edit: 'accounts.edit', delete: 'accounts.delete', export: 'accounts.view' }}
        columns={columns}
        fields={FIELDS}
        searchPlaceholder="Party, Reference, Notes Or Booking"
        filters={[
          { key: 'type', label: 'Type', options: opts(['income', 'expense']), allLabel: 'Income & Expenses' },
          { key: 'category', label: 'Category', options: opts([...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES]), allLabel: 'All Categories' },
          { key: 'method', label: 'Method', options: opts(METHODS), allLabel: 'Any Method' },
          { key: 'project', label: 'Project', options: idOptions(o.projects), allLabel: 'All Projects' },
        ]}
        range={{ label: 'Dated' }}
        sorts={[['newest', 'Newest First'], ['oldest', 'Oldest First'], ['amount', 'Largest']]}
        canEdit={(e) => !e.payment_id}
        canDelete={(e) => !e.payment_id}
        onChanged={() => setTick((t) => t + 1)}
        emptyText="ledger entries"
      />
    </>
  );
}
