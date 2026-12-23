import * as Audit from '../core/audit.js';
import { currentUser } from '../core/context.js';
import { all, insert, one, run, transaction, update } from '../core/db.js';
import { todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import * as V from '../core/validator.js';
import { friendly, requireRef } from '../crud/engine.js';
import { leadActivity, nextNumber, QUOTE_STATUS } from '../crud/resources.js';
import * as Settings from '../services/settings.js';

/**
 * Quotations are saved together with their line items, and the totals are always computed here:
 *   subtotal = Σ quantity × unit price;  taxable = subtotal − discount;  tax = taxable × rate%;  total = taxable + tax.
 */
const HEADER = {
  lead_id: 'int', customer_id: 'int', property_id: 'int', quote_date: 'date', valid_until: 'date', status: `in:${QUOTE_STATUS.join(',')}`,
  discount: 'money', tax_rate: 'string:6', terms: 'text:5000', notes: 'text:3000',
};
const round2 = (n: number) => Math.round(n * 100) / 100;

function parseItems(raw: unknown) {
  if (!Array.isArray(raw)) throw HttpError.validation({ items: 'Add At Least One Line Item.' });
  const items = raw.slice(0, 100).map((x, i) => {
    const it = V.check((x ?? {}) as Record<string, unknown>, { description: 'required|string:255', quantity: 'required|money', unit_price: 'required|money' });
    const quantity = Number(it.quantity);
    if (quantity <= 0) throw HttpError.validation({ items: `Line ${i + 1}: quantity must be above zero.` });
    const unit_price = Number(it.unit_price);
    return { description: it.description as string, quantity, unit_price, amount: round2(quantity * unit_price), sort_order: i };
  });
  if (!items.length) throw HttpError.validation({ items: 'Add At Least One Line Item.' });
  return items;
}

function totals(items: { amount: number }[], discount: number, taxRate: number) {
  const subtotal = round2(items.reduce((a, i) => a + i.amount, 0));
  if (discount > subtotal) throw HttpError.validation({ discount: 'The Discount Cannot Exceed The Subtotal.' });
  const taxable = subtotal - discount;
  const tax_amount = round2((taxable * taxRate) / 100);
  return { subtotal, tax_amount, total: round2(taxable + tax_amount) };
}

async function validateHeader(d: Record<string, any>, before?: Record<string, any> | null) {
  const lead = 'lead_id' in d ? d.lead_id : before?.lead_id;
  const cust = 'customer_id' in d ? d.customer_id : before?.customer_id;
  if (!lead && !cust) throw HttpError.validation({ lead_id: 'Choose The Lead Or Customer This Quotation Is For.' });
  if (d.lead_id) await requireRef('lead_id', 'leads', d.lead_id, 'lead');
  if (d.customer_id) await requireRef('customer_id', 'customers', d.customer_id, 'customer');
  if (d.property_id) await requireRef('property_id', 'properties', d.property_id, 'unit');
  if (d.tax_rate !== undefined && d.tax_rate !== null) {
    const r = Number(d.tax_rate);
    if (!Number.isFinite(r) || r < 0 || r > 100) throw HttpError.validation({ tax_rate: 'Enter A Tax Rate From 0 To 100.' });
  }
  const qd = d.quote_date ?? before?.quote_date;
  const vu = 'valid_until' in d ? d.valid_until : before?.valid_until;
  if (qd && vu && String(vu) < String(qd).slice(0, 10)) throw HttpError.validation({ valid_until: 'Must Be On Or After The Quotation Date.' });
}

/** POST /admin/quotations — {…header, items: [{description, quantity, unit_price}]} */
export async function create(req: Req) {
  const body = await req.json();
  const d = V.check(body, HEADER);
  const items = parseItems(body.items);
  await validateHeader(d);
  const s = await Settings.allSettings();
  const quoteDate = d.quote_date ?? todayIst();
  const validDays = Number(s.quote_validity_days) || 15;
  const header = {
    ...d,
    quote_date: quoteDate,
    valid_until: d.valid_until ?? new Date(Date.parse(`${quoteDate}T00:00:00Z`) + validDays * 86_400_000).toISOString().slice(0, 10),
    tax_rate: d.tax_rate ?? (Number(s.default_tax_rate) || 0),
    discount: Number(d.discount ?? 0),
    terms: d.terms ?? s.quote_terms ?? null,
    status: d.status ?? 'draft',
  };
  const t = totals(items, header.discount, Number(header.tax_rate));
  const id = await transaction(async () => {
    let qid = 0;
    try {
      qid = await insert('quotations', { ...header, ...t, quote_no: await nextNumber('quotations', 'quote_no', 'quote_prefix', 'QT-'), created_by: currentUser()!.id });
    } catch (e) {
      friendly({ label: 'quotation' }, e);
    }
    for (const it of items) await insert('quotation_items', { ...it, quotation_id: qid });
    return qid;
  });
  const q = await one('SELECT quote_no, lead_id, total FROM quotations WHERE id = :id', { id });
  await Audit.log('created', 'quotations', String(id), `Created Quotation ${q?.quote_no}`);
  if (q?.lead_id) await leadActivity(Number(q.lead_id), 'system', `Quotation ${q.quote_no} Prepared (₹${Number(q.total).toLocaleString('en-IN')}).`, currentUser()!.id);
  return { id };
}

/** PATCH /admin/quotations/{id} — header fields and, when sent, the full replacement list of items. */
export async function updateQuote(req: Req) {
  const id = Number(req.params.id);
  const before = await one('SELECT * FROM quotations WHERE id = :id AND deleted_at IS NULL', { id });
  if (!before) throw HttpError.notFound('Quotation');
  const body = await req.json();
  const d = V.check(body, HEADER);
  await validateHeader(d, before);
  const items = 'items' in body ? parseItems(body.items) : null;
  await transaction(async () => {
    if (items) {
      await run('DELETE FROM quotation_items WHERE quotation_id = :id', { id });
      for (const it of items) await insert('quotation_items', { ...it, quotation_id: id });
    }
    const list = items ?? (await all('SELECT amount FROM quotation_items WHERE quotation_id = :id', { id })).map((x) => ({ amount: Number(x.amount) }));
    const t = totals(list, Number(d.discount ?? before.discount), Number(d.tax_rate ?? before.tax_rate));
    try {
      await update('quotations', id, { ...d, ...t });
    } catch (e) {
      friendly({ label: 'quotation' }, e);
    }
  });
  const changes = Audit.diff(before, d);
  if (items) changes.items = ['…', `${items.length} line(s)`];
  await Audit.log('updated', 'quotations', String(id), `Updated Quotation ${before.quote_no}`, changes);
  if (before.lead_id && d.status && d.status !== before.status) await leadActivity(Number(before.lead_id), 'system', `Quotation ${before.quote_no} Marked ${d.status}.`, currentUser()!.id);
  return { ok: true };
}
