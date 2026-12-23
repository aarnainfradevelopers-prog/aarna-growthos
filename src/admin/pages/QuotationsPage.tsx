import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowLeft, FileCheck2, Pencil, Plus, Printer, Trash2 } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation, type Paged } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { DateCell, Main, Money, Muted, Status } from '../crm/cells';
import { LookupSelect, type FieldDef } from '../crm/fields';
import { CHARGE_TYPES, label, opts, QUOTE_STATUS } from '../crm/labels';
import { idOptions, useOptions } from '../crm/options';
import { ModuleTabs, PageHeader, Panel, type Column } from '../ui/kit';
import { useSave } from '../ui/forms';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useNavigate, useParams, useSearchParams } from '@/lib/router';
import { displayPhone, formatDate, inr } from '@/lib/format';

interface Quote {
  id: number; quote_no: string; lead_id: number | null; lead_name: string | null; lead_phone: string | null; customer_id: number | null; customer_name: string | null; customer_phone: string | null;
  property_id: number | null; unit_no: string | null; area: number | null; area_unit: string | null; project_name: string | null; quote_date: string; valid_until: string | null; status: string;
  subtotal: number; discount: number; tax_rate: number; tax_amount: number; total: number; terms: string | null; notes: string | null; created_by_name: string | null;
}
interface PricingItem { id: number; name: string; project_id: number | null; project_name: string | null; charge_type: string; amount: number; description: string | null; is_active: boolean; sort_order: number }
interface Item { description: string; quantity: string; unit_price: string }

const PRICING_FIELDS: FieldDef[] = [
  { name: 'name', label: 'Component', required: true, placeholder: 'E.g. Car Parking, Club Membership, GST' },
  { name: 'charge_type', label: 'Charged As', type: 'select', options: opts(CHARGE_TYPES), required: true, initial: 'fixed' },
  { name: 'amount', label: 'Amount (₹, ₹ Per Unit Of Area, Or %)', type: 'money', required: true },
  { name: 'project_id', label: 'Project', type: 'project', hint: 'Leave Empty To Offer It On Every Project.' },
  { name: 'sort_order', label: 'Order', type: 'number', initial: '0' },
  { name: 'is_active', label: 'Offered On New Quotations', type: 'bool', initial: true },
  { name: 'description', label: 'Description', wide: true },
];

export default function QuotationsPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as 'quotes' | 'pricing') || 'quotes';
  return (
    <>
      <PageHeader title="Pricing & Quotations" description="Cost Sheets For Buyers, Built From Your Standard Price Components." />
      <ModuleTabs label="Pricing & Quotations" tabs={[['quotes', 'Quotations'], ['pricing', 'Price Components']]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'pricing' ? <Pricing /> : <Quotes />}
    </>
  );
}

function Quotes() {
  const navigate = useNavigate();
  const columns: Column<Quote>[] = useMemo(() => [
    { key: 'no', header: 'Quotation', render: (q) => <Main title={q.quote_no} sub={q.created_by_name ? `By ${q.created_by_name}` : undefined} to={`/admin/quotations/${q.id}`} /> },
    { key: 'for', header: 'For', render: (q) => <Main title={q.customer_name ?? q.lead_name} sub={q.customer_id ? 'Customer' : 'Lead'} /> },
    { key: 'unit', header: 'Project / Unit', render: (q) => (q.project_name ? <Main title={q.project_name} sub={`Unit ${q.unit_no}`} /> : <Muted>—</Muted>) },
    { key: 'date', header: 'Date', render: (q) => <DateCell v={q.quote_date} /> },
    { key: 'valid', header: 'Valid Until', render: (q) => <DateCell v={q.valid_until} /> },
    { key: 'total', header: 'Total', className: 'text-right', render: (q) => <Money v={q.total} /> },
    { key: 'status', header: 'Status', render: (q) => <Status value={q.status} /> },
  ], []);
  return (
    <ResourcePage<Quote>
      embedded
      resource="quotations"
      title="Quotations"
      singular="quotation"
      perms={{ create: 'quotations.create', edit: 'quotations.edit', delete: 'quotations.delete', export: 'quotations.view' }}
      columns={columns}
      fields={[]}
      searchPlaceholder="Quote Number, Buyer Or Project"
      filters={[{ key: 'status', label: 'Status', options: opts(QUOTE_STATUS), allLabel: 'All Statuses' }]}
      range={{ label: 'Dated' }}
      sorts={[['newest', 'Newest First'], ['total', 'Highest Total'], ['number', 'Number']]}
      onCreate={() => navigate('/admin/quotations/new')}
      onEdit={(q) => navigate(`/admin/quotations/${q.id}/edit`)}
      emptyText="quotations"
    />
  );
}

function Pricing() {
  const o = useOptions();
  const columns: Column<PricingItem>[] = useMemo(() => [
    { key: 'name', header: 'Component', render: (p) => <Main title={p.name} sub={p.description} /> },
    { key: 'type', header: 'Charged As', render: (p) => <Muted>{label(p.charge_type)}</Muted> },
    { key: 'amount', header: 'Amount', render: (p) => <span className="tabular-nums">{p.charge_type === 'percent' ? `${p.amount}%` : p.charge_type === 'per_area' ? `${inr(p.amount)} / Unit Area` : inr(p.amount)}</span> },
    { key: 'project', header: 'Project', render: (p) => <Muted>{p.project_name ?? 'All Projects'}</Muted> },
    { key: 'active', header: 'Status', render: (p) => <Status value={p.is_active ? 'active' : 'on_hold'} /> },
  ], []);
  return (
    <ResourcePage<PricingItem>
      embedded
      resource="pricing-items"
      title="Price Components"
      singular="price component"
      description="Standard Charges You Add To Quotations In One Click."
      perms={{ create: 'quotations.edit', edit: 'quotations.edit', delete: 'quotations.edit', export: 'quotations.view' }}
      columns={columns}
      fields={PRICING_FIELDS}
      searchPlaceholder="Component Or Project"
      filters={[
        { key: 'project', label: 'Project', options: idOptions(o.projects), allLabel: 'All Projects' },
        { key: 'type', label: 'Charged As', options: opts(CHARGE_TYPES), allLabel: 'Any Type' },
        { key: 'active', label: 'Active', options: [{ value: '1', label: 'Active' }, { value: '0', label: 'Inactive' }], allLabel: 'Active & Inactive' },
      ]}
      sorts={[['order', 'Display Order'], ['name', 'Name'], ['amount', 'Amount']]}
      emptyText="price components"
    />
  );
}

// ------------------------------------------------------------------ editor
const blank = (): Item => ({ description: '', quantity: '1', unit_price: '' });
const num = (s: string) => Number(String(s).replace(/[₹,\s]/g, '')) || 0;

export function QuotationEditorPage() {
  const { id } = useParams();
  const editing = !!id;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const existing = useAdminQuery<{ item: Quote; items: { description: string; quantity: number; unit_price: number }[] }>(editing ? `/quotations/${id}` : null);
  const [h, setH] = useState({ lead_id: params.get('lead') ?? '', customer_id: params.get('customer') ?? '', property_id: params.get('property') ?? '', quote_date: '', valid_until: '', status: 'draft', tax_rate: '', discount: '0', terms: '', notes: '' });
  const [items, setItems] = useState<Item[]>([blank()]);
  const [loaded, setLoaded] = useState(!editing);
  const [unit, setUnit] = useState<{ project_id: number; unit_no: string; area: number | null; area_unit: string; base_price: number | null } | null>(null);
  const { errors, busy, save } = useSave();

  useEffect(() => {
    const d = existing.data;
    if (!d || loaded) return;
    const q = d.item;
    setH({ lead_id: q.lead_id ? String(q.lead_id) : '', customer_id: q.customer_id ? String(q.customer_id) : '', property_id: q.property_id ? String(q.property_id) : '', quote_date: q.quote_date?.slice(0, 10) ?? '', valid_until: q.valid_until?.slice(0, 10) ?? '', status: q.status, tax_rate: String(q.tax_rate), discount: String(q.discount), terms: q.terms ?? '', notes: q.notes ?? '' });
    setItems(d.items.map((i) => ({ description: i.description, quantity: String(i.quantity), unit_price: String(i.unit_price) })));
    setLoaded(true);
  }, [existing.data, loaded]);

  useEffect(() => {
    if (!h.property_id) {
      setUnit(null);
      return;
    }
    adminApi.get<{ item: { project_id: number; unit_no: string; area: number | null; area_unit: string; base_price: number | null } }>(`/properties/${h.property_id}`).then((r) => setUnit(r.item)).catch(() => setUnit(null));
  }, [h.property_id]);

  const pricing = useAdminQuery<Paged<PricingItem>>(`/pricing-items${qs({ active: 1, perPage: 100 })}`);
  const offered = (pricing.data?.items ?? []).filter((p) => !p.project_id || p.project_id === unit?.project_id);

  const subtotal = items.reduce((a, i) => a + num(i.quantity) * num(i.unit_price), 0);
  const discount = num(h.discount);
  const taxRate = h.tax_rate === '' ? null : num(h.tax_rate);
  const tax = taxRate === null ? null : Math.round((subtotal - discount) * taxRate) / 100;
  const set = (k: keyof typeof h, v: string) => setH((s) => ({ ...s, [k]: v }));
  const setItem = (i: number, k: keyof Item, v: string) => setItems((list) => list.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const addComponent = (p: PricingItem) => {
    const row: Item =
      p.charge_type === 'per_area' ? { description: `${p.name}${unit?.area ? ` (${unit.area} ${label(unit.area_unit)})` : ''}`, quantity: String(unit?.area ?? 1), unit_price: String(p.amount) }
      : p.charge_type === 'percent' ? { description: `${p.name} @ ${p.amount}%`, quantity: '1', unit_price: String(Math.round(subtotal * p.amount) / 100) }
      : { description: p.name, quantity: '1', unit_price: String(p.amount) };
    setItems((list) => [...list.filter((x) => x.description || x.unit_price), row]);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = {
      lead_id: h.lead_id ? Number(h.lead_id) : null, customer_id: h.customer_id ? Number(h.customer_id) : null, property_id: h.property_id ? Number(h.property_id) : null,
      status: h.status, discount: h.discount || '0', terms: h.terms, notes: h.notes,
      items: items.filter((i) => i.description || i.unit_price).map((i) => ({ description: i.description, quantity: String(num(i.quantity)), unit_price: String(num(i.unit_price)) })),
      ...(h.quote_date ? { quote_date: h.quote_date } : {}), ...(h.valid_until ? { valid_until: h.valid_until } : {}), ...(h.tax_rate !== '' ? { tax_rate: h.tax_rate } : {}),
    };
    let newId = Number(id);
    const ok = await save(async () => {
      if (editing) await adminApi.patch(`/quotations/${id}`, body);
      else newId = (await adminApi.post<{ id: number }>('/quotations', body)).id;
    }, editing ? 'Quotation Saved.' : 'Quotation Created.');
    if (ok) navigate(`/admin/quotations/${newId}`);
  };

  if (existing.error) return <ErrorState message={existing.error.message} onRetry={existing.reload} className="mt-10" />;
  if (!loaded) return <Skeleton className="h-96 w-full rounded-card" />;

  return (
    <form onSubmit={submit} noValidate>
      <Link to={editing ? `/admin/quotations/${id}` : '/admin/quotations'} className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> Back</Link>
      <PageHeader title={editing ? `Edit ${existing.data?.item.quote_no}` : 'New Quotation'} description="Totals Are Calculated As You Type And Again On The Server When You Save." actions={<Button type="submit" loading={busy}>{editing ? 'Save Quotation' : 'Create Quotation'}</Button>} />
      <div className="grid gap-5 xl:grid-cols-[1.7fr_1fr]">
        <div className="min-w-0 space-y-5">
          <Panel title="Buyer & Unit">
            <div className="grid gap-3 sm:grid-cols-2">
              <LookupSelect label="Lead" resource="leads" value={h.lead_id} onChange={(v) => set('lead_id', v)} error={errors.lead_id} hint="Choose A Lead, A Customer, Or Both." />
              <LookupSelect label="Customer" resource="customers" value={h.customer_id} onChange={(v) => set('customer_id', v)} error={errors.customer_id} />
              <LookupSelect label="Unit" resource="properties" value={h.property_id} onChange={(v) => set('property_id', v)} error={errors.property_id} className="sm:col-span-2" hint={unit ? `${unit.area ? `${unit.area} ${label(unit.area_unit)} · ` : ''}Base Price ${inr(unit.base_price)}` : undefined} />
            </div>
          </Panel>
          <Panel title="Line Items" actions={unit?.base_price ? <Button variant="quiet" size="sm" onClick={() => setItems((l) => [{ description: `Unit ${unit.unit_no} — Base Price`, quantity: '1', unit_price: String(unit.base_price) }, ...l.filter((x) => x.description || x.unit_price)])}>Add Base Price</Button> : undefined}>
            {errors.items && <p className="mb-2 text-sm font-medium text-red-700">{errors.items}</p>}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead><tr className="text-left text-[0.7rem] tracking-[0.01em] text-ink-soft"><th className="pb-2 font-semibold">Description</th><th className="w-24 pb-2 font-semibold">Qty</th><th className="w-36 pb-2 font-semibold">Rate (₹)</th><th className="w-32 pb-2 text-right font-semibold">Amount</th><th className="w-10" /></tr></thead>
                <tbody>
                  {items.map((it, i) => (
                    <tr key={i} className="align-top">
                      <td className="py-1 pr-2"><input aria-label={`Line ${i + 1} Description`} value={it.description} onChange={(e) => setItem(i, 'description', e.target.value)} className="w-full rounded-plate border border-stone-300/70 bg-white/85 px-2.5 py-1.5 focus:border-brand-500 focus:outline-none" placeholder="Description" /></td>
                      <td className="py-1 pr-2"><input aria-label={`Line ${i + 1} Quantity`} inputMode="decimal" value={it.quantity} onChange={(e) => setItem(i, 'quantity', e.target.value)} className="w-full rounded-plate border border-stone-300/70 bg-white/85 px-2.5 py-1.5 tabular-nums focus:border-brand-500 focus:outline-none" /></td>
                      <td className="py-1 pr-2"><input aria-label={`Line ${i + 1} Rate`} inputMode="decimal" value={it.unit_price} onChange={(e) => setItem(i, 'unit_price', e.target.value)} className="w-full rounded-plate border border-stone-300/70 bg-white/85 px-2.5 py-1.5 tabular-nums focus:border-brand-500 focus:outline-none" /></td>
                      <td className="py-2.5 text-right tabular-nums">{inr(num(it.quantity) * num(it.unit_price))}</td>
                      <td className="py-1 text-right"><button type="button" onClick={() => setItems((l) => (l.length > 1 ? l.filter((_, j) => j !== i) : [blank()]))} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-red-600" aria-label={`Remove Line ${i + 1}`}><Trash2 className="h-4 w-4" aria-hidden /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="quiet" size="sm" icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setItems((l) => [...l, blank()])}>Add Line</Button>
              {offered.length > 0 && (
                <select value="" onChange={(e) => { const p = offered.find((x) => x.id === Number(e.target.value)); if (p) addComponent(p); }} className="glass-input h-8 rounded-plate px-2 text-sm" aria-label="Add A Price Component">
                  <option value="">Add Price Component…</option>
                  {offered.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.charge_type === 'percent' ? `${p.amount}%` : p.charge_type === 'per_area' ? `${inr(p.amount)}/area` : inr(p.amount)}</option>)}
                </select>
              )}
            </div>
          </Panel>
          <Panel title="Terms & Notes">
            <div className="grid gap-3">
              <Textarea label="Terms" rows={4} value={h.terms} onChange={(e) => set('terms', e.target.value)} hint={editing ? undefined : 'Leave Empty To Use The Default Terms From Settings.'} error={errors.terms} />
              <Textarea label="Internal Notes" rows={2} value={h.notes} onChange={(e) => set('notes', e.target.value)} hint="Not Printed On The Quotation." />
            </div>
          </Panel>
        </div>
        <div className="min-w-0 space-y-5">
          <Panel title="Summary">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              <Input label="Quotation Date" type="date" value={h.quote_date} onChange={(e) => set('quote_date', e.target.value)} hint={editing ? undefined : 'Today If Empty'} error={errors.quote_date} />
              <Input label="Valid Until" type="date" value={h.valid_until} onChange={(e) => set('valid_until', e.target.value)} hint={editing ? undefined : 'From Settings If Empty'} error={errors.valid_until} />
              <Select label="Status" value={h.status} onChange={(e) => set('status', e.target.value)} options={opts(QUOTE_STATUS)} />
              <Input label="Tax Rate (%)" inputMode="decimal" value={h.tax_rate} onChange={(e) => set('tax_rate', e.target.value)} placeholder="Default From Settings" error={errors.tax_rate} />
              <Input label="Discount (₹)" inputMode="decimal" value={h.discount} onChange={(e) => set('discount', e.target.value)} error={errors.discount} />
            </div>
            <dl className="mt-5 space-y-2 border-t border-stone-200/70 pt-4 text-sm">
              <div className="flex justify-between"><dt className="text-ink-muted">Subtotal</dt><dd className="tabular-nums">{inr(subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-muted">Discount</dt><dd className="tabular-nums">− {inr(discount)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-muted">Tax {taxRate !== null ? `(${taxRate}%)` : '(Default Rate)'}</dt><dd className="tabular-nums">{tax === null ? 'On Save' : inr(tax)}</dd></div>
              <div className="flex justify-between border-t border-stone-200/70 pt-2 font-display text-lg font-semibold"><dt>Total</dt><dd className="tabular-nums">{tax === null ? `${inr(subtotal - discount)} + Tax` : inr(subtotal - discount + tax)}</dd></div>
            </dl>
          </Panel>
        </div>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ printable view
export function QuotationViewPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data, error, loading, reload } = useAdminQuery<{ item: Quote; items: { id: number; description: string; quantity: number; unit_price: number; amount: number }[]; company: Record<string, string> }>(`/quotations/${id}`);
  const { busy, run } = useMutation();
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-96 w-full rounded-card" /> : null;
  const q = data.item;
  const c = data.company;
  const setStatus = async (status: string) => (await run(() => adminApi.patch(`/quotations/${q.id}`, { status }), `Marked ${label(status).toLowerCase()}.`)) !== undefined && reload();
  const bookHref = `/admin/bookings?${new URLSearchParams({ add: '1', quotation: String(q.id), ...(q.customer_id ? { customer: String(q.customer_id) } : {}), ...(q.property_id ? { property: String(q.property_id) } : {}), ...(q.lead_id ? { lead: String(q.lead_id) } : {}), value: String(q.total) })}`;
  return (
    <>
      <div className="print:hidden">
        <Link to="/admin/quotations" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> Quotations</Link>
        <PageHeader
          title={q.quote_no}
          description={`${label(q.status)} · ${inr(q.total)}`}
          actions={
            <>
              {can('quotations.edit') && q.status === 'draft' && <Button variant="outline" size="sm" loading={busy} onClick={() => setStatus('sent')}>Mark Sent</Button>}
              {can('quotations.edit') && ['draft', 'sent'].includes(q.status) && <Button variant="outline" size="sm" loading={busy} onClick={() => setStatus('accepted')}>Accepted</Button>}
              {can('quotations.edit') && ['draft', 'sent'].includes(q.status) && <Button variant="ghost" size="sm" loading={busy} onClick={() => setStatus('rejected')}>Rejected</Button>}
              {can('bookings.create') && q.status === 'accepted' && q.customer_id && q.property_id && <ButtonLink to={bookHref} variant="accent" size="sm" icon={<FileCheck2 className="h-4 w-4" aria-hidden />}>Create Booking</ButtonLink>}
              {can('quotations.edit') && <ButtonLink to={`/admin/quotations/${q.id}/edit`} variant="outline" size="sm" icon={<Pencil className="h-4 w-4" aria-hidden />}>Edit</ButtonLink>}
              <Button size="sm" icon={<Printer className="h-4 w-4" aria-hidden />} onClick={() => window.print()}>Print / PDF</Button>
            </>
          }
        />
        {q.status === 'accepted' && (!q.customer_id || !q.property_id) && can('bookings.create') && <p className="mb-4 text-sm text-ink-muted">To Create A Booking From This Quotation, Add A Customer And A Unit To It.</p>}
      </div>
      <article className="glass mx-auto max-w-4xl rounded-card bg-white/90 p-6 print:max-w-none print:bg-white print:p-0 print:shadow-none sm:p-10">
        <header className="flex flex-col justify-between gap-4 border-b border-stone-200 pb-6 sm:flex-row">
          <div>
            <p className="font-display text-xl font-semibold text-brand-700">{c.company_name || 'Aarna CRM'}</p>
            <p className="mt-1 max-w-sm whitespace-pre-line text-sm text-ink-muted">{[c.company_address, c.company_phone, c.company_email, c.company_gstin && `GSTIN ${c.company_gstin}`].filter(Boolean).join('\n')}</p>
          </div>
          <div className="text-left sm:text-right">
            <p className="text-[0.7rem] font-semibold tracking-[0.01em] text-ink-soft">Quotation</p>
            <p className="font-display text-lg font-semibold">{q.quote_no}</p>
            <p className="text-sm text-ink-muted">Date {formatDate(q.quote_date)}</p>
            {q.valid_until && <p className="text-sm text-ink-muted">Valid Until {formatDate(q.valid_until)}</p>}
          </div>
        </header>
        <section className="grid gap-4 py-6 sm:grid-cols-2">
          <div>
            <p className="text-xs text-ink-soft">Prepared For</p>
            <p className="font-medium">{q.customer_name ?? q.lead_name}</p>
            <p className="text-sm text-ink-muted">{displayPhone(q.customer_phone ?? q.lead_phone)}</p>
          </div>
          {q.project_name && (
            <div>
              <p className="text-xs text-ink-soft">Property</p>
              <p className="font-medium">{q.project_name} — Unit {q.unit_no}</p>
              {q.area && <p className="text-sm text-ink-muted">{q.area.toLocaleString('en-IN')} {label(q.area_unit)}</p>}
            </div>
          )}
        </section>
        <table className="w-full text-sm">
          <thead><tr className="border-y border-stone-200 text-left text-[0.7rem] tracking-[0.01em] text-ink-soft"><th className="py-2 font-semibold">#</th><th className="py-2 font-semibold">Description</th><th className="py-2 text-right font-semibold">Qty</th><th className="py-2 text-right font-semibold">Rate</th><th className="py-2 text-right font-semibold">Amount</th></tr></thead>
          <tbody className="divide-y divide-stone-100">
            {data.items.map((it, i) => (
              <tr key={it.id}><td className="py-2 pr-2 text-ink-soft">{i + 1}</td><td className="py-2 pr-2">{it.description}</td><td className="py-2 text-right tabular-nums">{it.quantity.toLocaleString('en-IN')}</td><td className="py-2 text-right tabular-nums">{inr(it.unit_price)}</td><td className="py-2 text-right tabular-nums">{inr(it.amount)}</td></tr>
            ))}
          </tbody>
        </table>
        <dl className="ml-auto mt-4 w-full max-w-xs space-y-1.5 text-sm">
          <div className="flex justify-between"><dt className="text-ink-muted">Subtotal</dt><dd className="tabular-nums">{inr(q.subtotal)}</dd></div>
          {q.discount > 0 && <div className="flex justify-between"><dt className="text-ink-muted">Discount</dt><dd className="tabular-nums">− {inr(q.discount)}</dd></div>}
          <div className="flex justify-between"><dt className="text-ink-muted">Tax ({q.tax_rate}%)</dt><dd className="tabular-nums">{inr(q.tax_amount)}</dd></div>
          <div className="flex justify-between border-t border-stone-200 pt-2 font-display text-lg font-semibold"><dt>Total</dt><dd className="tabular-nums">{inr(q.total)}</dd></div>
        </dl>
        {q.terms && (
          <section className="mt-8 border-t border-stone-200 pt-4">
            <p className="text-xs font-semibold tracking-[0.01em] text-ink-soft">Terms & Conditions</p>
            <p className="mt-1 whitespace-pre-line text-sm text-ink-muted">{q.terms}</p>
          </section>
        )}
      </article>
    </>
  );
}
