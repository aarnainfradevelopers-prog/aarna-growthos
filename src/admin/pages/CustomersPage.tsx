import { useMemo, useState } from 'react';
import { ArrowLeft, Pencil } from 'lucide-react';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { RecordDialog, ResourcePage } from '../crm/ResourcePage';
import { DateCell, Facts, Main, Money, Muted, PhoneCell, StageBadge, Status } from '../crm/cells';
import { useUserFilterOptions, type FieldDef } from '../crm/fields';
import { idOptions, useOptions } from '../crm/options';
import { Panel, PageHeader, type Column } from '../ui/kit';
import { Button, ButtonLink } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useParams } from '@/lib/router';

export interface Customer {
  id: number; name: string; phone: string; alt_phone: string | null; email: string | null; address: string | null; city: string | null; pan_no: string | null;
  occupation: string | null; source_id: number | null; source_name: string | null; owner_id: number | null; owner_name: string | null; notes: string | null; bookings: number; created_at: string;
}

export const CUSTOMER_FIELDS: FieldDef[] = [
  { name: 'name', label: 'Full Name', required: true },
  { name: 'phone', label: 'Mobile', type: 'phone', required: true },
  { name: 'alt_phone', label: 'Alternate Phone', type: 'phone' },
  { name: 'email', label: 'Email', type: 'email' },
  { name: 'city', label: 'City' },
  { name: 'occupation', label: 'Occupation' },
  { name: 'pan_no', label: 'PAN', placeholder: 'ABCDE1234F' },
  { name: 'source_id', label: 'Source', type: 'source' },
  { name: 'owner_id', label: 'Relationship Manager', type: 'user' },
  { name: 'address', label: 'Address', wide: true },
  { name: 'notes', label: 'Notes', type: 'textarea' },
];

export default function CustomersPage() {
  const o = useOptions();
  const users = useUserFilterOptions();
  const columns: Column<Customer>[] = useMemo(() => [
    { key: 'name', header: 'Customer', render: (c) => <Main title={c.name} sub={[c.city, c.email].filter(Boolean).join(' · ')} to={`/admin/customers/${c.id}`} /> },
    { key: 'phone', header: 'Phone', render: (c) => <PhoneCell phone={c.phone} /> },
    { key: 'bookings', header: 'Bookings', render: (c) => <span className="tabular-nums">{c.bookings}</span> },
    { key: 'source', header: 'Source', render: (c) => <Muted>{c.source_name}</Muted> },
    { key: 'owner', header: 'Relationship Manager', render: (c) => <Muted>{c.owner_name}</Muted> },
    { key: 'added', header: 'Added', render: (c) => <DateCell v={c.created_at} /> },
  ], []);
  return (
    <ResourcePage<Customer>
      resource="customers"
      title="Customers"
      singular="customer"
      description="Buyers And Their Bookings, Documents And Contact Details."
      perms={{ create: 'customers.create', edit: 'customers.edit', delete: 'customers.delete', export: 'customers.view' }}
      columns={columns}
      fields={CUSTOMER_FIELDS}
      searchPlaceholder="Name, Phone, Email Or City"
      filters={[
        { key: 'source', label: 'Source', options: idOptions(o.sources), allLabel: 'All Sources' },
        { key: 'owner', label: 'Manager', options: users, allLabel: 'Any Manager' },
      ]}
      range={{ label: 'Added' }}
      sorts={[['newest', 'Newest First'], ['name', 'Name A–Z']]}
      canDelete={(c) => c.bookings === 0}
      emptyText="customers"
    />
  );
}

interface CustomerDetail {
  item: Customer;
  bookings: { id: number; booking_no: string; booking_date: string; agreement_value: number; status: string; unit_no: string; project_name: string }[];
  leads: { id: number; name: string; stage_name: string; created_at: string }[];
}

export function CustomerDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data, error, loading, reload } = useAdminQuery<CustomerDetail>(`/customers/${id}`);
  const [edit, setEdit] = useState(false);
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-64 w-full rounded-card" /> : null;
  const c = data.item;
  return (
    <>
      <Link to="/admin/customers" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> Customers</Link>
      <PageHeader
        title={c.name}
        description={[c.city, c.occupation].filter(Boolean).join(' · ') || undefined}
        actions={
          <>
            {can('bookings.create') && <ButtonLink to={`/admin/bookings?add=1&customer=${c.id}`} variant="accent" size="sm">New Booking</ButtonLink>}
            {can('quotations.create') && <ButtonLink to={`/admin/quotations/new?customer=${c.id}`} variant="outline" size="sm">Quotation</ButtonLink>}
            {can('customers.edit') && <Button size="sm" icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setEdit(true)}>Edit</Button>}
          </>
        }
      />
      <div className="grid gap-5 xl:grid-cols-[1fr_1.4fr]">
        <Panel title="Contact & KYC">
          <Facts items={[
            ['Mobile', <PhoneCell key="p" phone={c.phone} />], ['Alternate Phone', c.alt_phone ? <PhoneCell key="a" phone={c.alt_phone} /> : null], ['Email', c.email], ['PAN', c.pan_no],
            ['Address', c.address], ['Source', c.source_name], ['Relationship Manager', c.owner_name], ['Customer Since', <DateCell key="d" v={c.created_at} />],
          ]} />
          {c.notes && <p className="mt-4 whitespace-pre-wrap rounded-plate bg-white/60 p-3 text-sm text-ink-muted ring-1 ring-inset ring-stone-200/70">{c.notes}</p>}
        </Panel>
        <div className="space-y-5">
          <Panel title="Bookings" bodyClass="px-2 pb-3 pt-1">
            {data.bookings.length === 0 ? <p className="px-3 py-3 text-sm text-ink-muted">No Bookings Yet.</p> : (
              <ul className="divide-y divide-stone-200/60 text-sm">
                {data.bookings.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0"><Link to={`/admin/bookings/${b.id}`} className="font-medium text-brand-700 hover:underline">{b.booking_no}</Link><p className="truncate text-xs text-ink-soft">{b.project_name} · Unit {b.unit_no} · <DateCell v={b.booking_date} /></p></div>
                    <span className="flex items-center gap-2"><Money v={b.agreement_value} compact /><Status value={b.status} /></span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Linked Leads" bodyClass="px-2 pb-3 pt-1">
            {data.leads.length === 0 ? <p className="px-3 py-3 text-sm text-ink-muted">No Linked Leads.</p> : (
              <ul className="divide-y divide-stone-200/60 text-sm">
                {data.leads.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <Link to={`/admin/leads/${l.id}`} className="text-brand-700 hover:underline">{l.name}</Link>
                    <StageBadge name={l.stage_name} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
      <RecordDialog open={edit} title="Edit Customer" resource="customers" fields={CUSTOMER_FIELDS} row={c} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />
    </>
  );
}
