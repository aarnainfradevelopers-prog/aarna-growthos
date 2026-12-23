import { all, insert, one, run, type Row } from '../core/db.js';
import { hrConfig, monthBounds, monthLabel, monthSummaries, type HrConfig, type MonthSummary } from './hr.js';
import { hex, PdfDoc, rupeesInWords, type RGB } from './pdf.js';
import * as Settings from './settings.js';

/**
 * Monthly salary calculation.
 *   LOP days   = absent + unpaid leave + days still missing a check-out + late penalty (every N late arrivals = ½ day)
 *   paid days  = days employed in the month − LOP days      (weekly offs, holidays and paid leave are paid)
 *   earnings   = each fixed component × paid days ÷ calendar days, + bonus + incentive + arrears
 *   PF         = PF rate × min(earned basic, PF wage cap)   (when the structure has PF)
 *   deductions = PF + professional tax + TDS + structure's fixed deduction + advance + one-time other (fixed items are
 *                skipped when no day is paid)
 *   net pay    = earnings − deductions (never below zero)
 */
const r2 = (n: number) => Math.round(n * 100) / 100;
const n = (v: unknown) => Number(v ?? 0);
export const COMPONENTS = ['basic', 'hra', 'conveyance', 'special_allowance', 'other_allowance'] as const;
export const ADJUSTMENTS = ['bonus', 'incentive', 'arrears', 'advance_deduction', 'other_deduction'] as const;

export function calculate(s: MonthSummary, structure: Row, days: number, cfg: HrConfig, adj: Record<string, number> = {}) {
  const lateLop = cfg.latesPerHalfDay > 0 ? Math.floor(s.late_count / cfg.latesPerHalfDay) * 0.5 : 0;
  const lop = r2(Math.min(s.employed_days, s.absent + s.unpaid_leave + s.incomplete + lateLop));
  const paid = r2(Math.max(0, s.employed_days - lop));
  const factor = days ? paid / days : 0;
  const earned: Record<string, number> = {};
  for (const c of COMPONENTS) earned[c] = r2(n(structure[c]) * factor);
  const monthly_gross = r2(COMPONENTS.reduce((a, c) => a + n(structure[c]), 0));
  const pf = Number(structure.pf_applicable) ? Math.round((Math.min(earned.basic, cfg.pfCap) * cfg.pfRate) / 100) : 0;
  const fixed = paid > 0;
  const professional_tax = fixed ? n(structure.professional_tax) : 0;
  const tds = fixed ? n(structure.tds) : 0;
  const structOther = fixed ? n(structure.other_deduction) : 0;
  const a = (k: string) => r2(n(adj[k]));
  const total_earnings = r2(COMPONENTS.reduce((t, c) => t + earned[c], 0) + a('bonus') + a('incentive') + a('arrears'));
  const total_deductions = r2(pf + professional_tax + tds + structOther + a('advance_deduction') + a('other_deduction'));
  return {
    days_in_month: days, employed_days: s.employed_days, present_days: r2(s.present), paid_leave_days: s.paid_leave, unpaid_leave_days: s.unpaid_leave,
    absent_days: r2(s.absent), incomplete_days: s.incomplete, off_days: s.off + s.future, late_count: s.late_count, late_lop_days: lateLop, lop_days: lop, paid_days: paid,
    monthly_gross, ...earned, bonus: a('bonus'), incentive: a('incentive'), arrears: a('arrears'), pf, professional_tax, tds,
    structure_deduction: structOther, advance_deduction: a('advance_deduction'), other_deduction: a('other_deduction'),
    total_earnings, total_deductions, net_pay: Math.max(0, r2(total_earnings - total_deductions)),
  };
}

/** The structure in force for a month: the latest one starting on or before the month's last day. */
export async function structureFor(employeeId: number, ym: string): Promise<Row | null> {
  return one(`SELECT * FROM salary_structures WHERE employee_id = :e AND deleted_at IS NULL AND effective_from <= :t ORDER BY effective_from DESC LIMIT 1`, { e: employeeId, t: monthBounds(ym).to });
}

/** Employees payable in the month: employed for at least one day of it. */
export async function payableEmployees(ym: string): Promise<Row[]> {
  const { from, to } = monthBounds(ym);
  return all(`SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id
      WHERE e.deleted_at IS NULL AND e.joining_date <= :t AND (e.exit_date IS NULL OR e.exit_date >= :f) ORDER BY e.name`, { f: from, t: to });
}

/**
 * (Re)computes the items of a draft run from current attendance, leave and structures. Manual adjustments
 * (bonus, incentive, arrears, advance, other deduction, notes) are kept. Returns employees skipped for having no structure.
 */
export async function computeRun(runId: number): Promise<{ skipped: { id: number; name: string }[] }> {
  const runRow = await one('SELECT * FROM payroll_runs WHERE id = :id', { id: runId });
  if (!runRow) return { skipped: [] };
  const ym = String(runRow.period_month).slice(0, 7);
  const { days } = monthBounds(ym);
  const cfg = await hrConfig();
  const emps = await payableEmployees(ym);
  const sums = await monthSummaries(ym, emps.map((e) => n(e.id)));
  const existing = new Map((await all('SELECT * FROM payroll_items WHERE run_id = :r', { r: runId })).map((i) => [n(i.employee_id), i]));
  const skipped: { id: number; name: string }[] = [];
  const keep = new Set<number>();
  for (const e of emps) {
    const st = await structureFor(n(e.id), ym);
    const s = sums.get(n(e.id));
    if (!st || !s) {
      skipped.push({ id: n(e.id), name: String(e.name) });
      continue;
    }
    const prev = existing.get(n(e.id));
    const adj: Record<string, number> = {};
    for (const k of ADJUSTMENTS) adj[k] = n(prev?.[k]);
    const calc = calculate(s, st, days, cfg, adj);
    const data = { ...calc, structure_id: st.id, employee_code: e.employee_code, employee_name: e.name, department: e.department_name ?? null, designation: e.designation ?? null };
    if (prev) await run(`UPDATE payroll_items SET ${Object.keys(data).map((k) => `${k} = :${k}`).join(', ')} WHERE id = :__id`, { ...data, __id: prev.id });
    else await insert('payroll_items', { ...data, run_id: runId, employee_id: e.id });
    keep.add(n(e.id));
  }
  for (const [eid, item] of existing) if (!keep.has(eid)) await run('DELETE FROM payroll_items WHERE id = :id', { id: item.id });
  await refreshTotals(runId, days);
  return { skipped };
}

/** Recomputes one item after its adjustments changed (draft runs only). */
export async function recomputeItem(itemId: number): Promise<void> {
  const item = await one('SELECT pi.*, pr.period_month FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.id = :id', { id: itemId });
  if (!item) return;
  const ym = String(item.period_month).slice(0, 7);
  const st = item.structure_id ? await one('SELECT * FROM salary_structures WHERE id = :id', { id: item.structure_id }) : await structureFor(n(item.employee_id), ym);
  const s = (await monthSummaries(ym, [n(item.employee_id)])).get(n(item.employee_id));
  if (!st || !s) return;
  const calc = calculate(s, st, monthBounds(ym).days, await hrConfig(), {
    bonus: n(item.bonus), incentive: n(item.incentive), arrears: n(item.arrears), advance_deduction: n(item.advance_deduction), other_deduction: n(item.other_deduction),
  });
  await run(`UPDATE payroll_items SET ${Object.keys(calc).map((k) => `${k} = :${k}`).join(', ')} WHERE id = :__id`, { ...calc, __id: itemId });
  await refreshTotals(n(item.run_id));
}

export async function refreshTotals(runId: number, days?: number) {
  await run(`UPDATE payroll_runs SET employees = x.c, total_gross = x.g, total_deductions = x.d, total_net = x.n ${days ? ', days_in_month = :days' : ''}
      FROM (SELECT COUNT(*) AS c, COALESCE(SUM(total_earnings), 0) AS g, COALESCE(SUM(total_deductions), 0) AS d, COALESCE(SUM(net_pay), 0) AS n FROM payroll_items WHERE run_id = :id) x
      WHERE payroll_runs.id = :id`, { id: runId, days: days ?? 0 });
}

/** Keeps Accounts in step: one salary expense entry per paid payslip. */
export async function syncLedgerForPayroll(itemId: number, userId: number | null) {
  const i = await one(`SELECT pi.*, pr.period_month FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.id = :id`, { id: itemId });
  const entry = await one('SELECT id FROM ledger_entries WHERE payroll_item_id = :id', { id: itemId });
  if (!i || i.payment_status !== 'paid' || n(i.net_pay) <= 0) {
    if (entry) await run('DELETE FROM ledger_entries WHERE id = :id', { id: entry.id });
    return;
  }
  const data = {
    entry_date: i.paid_on, entry_type: 'expense', category: 'salaries', amount: i.net_pay, method: i.payment_method, reference: i.payment_reference,
    party: `${i.employee_name} (${i.employee_code})`, notes: `Salary ${monthLabel(String(i.period_month).slice(0, 7))}`,
  };
  if (entry) await run(`UPDATE ledger_entries SET ${Object.keys(data).map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`, { ...data, id: entry.id });
  else await insert('ledger_entries', { ...data, payroll_item_id: itemId, created_by: userId });
}

// ------------------------------------------------------------------ payslip PDF
const MAROON: RGB = hex('#800000');
const INK: RGB = hex('#2B211C');
const MUTED: RGB = hex('#6F625A');
const SOFT: RGB = hex('#F7EFEA');
const LINE: RGB = hex('#E4D9D2');
const money = (v: unknown) => `Rs. ${n(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: unknown) => String(Math.round(n(v) * 10) / 10);
const mask = (acct: unknown) => (acct ? `XXXX${String(acct).slice(-4)}` : '-');
const fmtDate = (d: unknown) => {
  if (!d) return '-';
  const [y, m, day] = String(d).slice(0, 10).split('-').map(Number);
  return `${day} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
};

/** Draws one payslip page. */
function drawPayslip(doc: PdfDoc, i: Row, e: Row, company: Record<string, string>) {
  const L = 40;
  const R = doc.width - 40;
  const ym = String(i.period_month).slice(0, 7);
  // header band
  doc.rect(0, 0, doc.width, 92, MAROON);
  doc.text(company.company_name || 'Aarna CRM', L, 40, { size: 18, bold: true, color: [1, 1, 1] });
  doc.text([company.company_address, company.company_phone, company.company_email].filter(Boolean).join('  |  '), L, 58, { size: 8.5, color: [0.96, 0.9, 0.88], maxWidth: 330 });
  if (company.company_gstin) doc.text(`GSTIN ${company.company_gstin}`, L, 72, { size: 8.5, color: [0.96, 0.9, 0.88] });
  doc.text('PAYSLIP', R, 40, { size: 9, bold: true, color: [0.98, 0.85, 0.55], align: 'right' });
  doc.text(monthLabel(ym), R, 60, { size: 15, bold: true, color: [1, 1, 1], align: 'right' });
  doc.text(i.payment_status === 'paid' ? `Paid on ${fmtDate(i.paid_on)}` : 'Payment pending', R, 76, { size: 8.5, color: [0.96, 0.9, 0.88], align: 'right' });

  // employee details
  let top = 118;
  const facts: [string, string][] = [
    ['Employee', `${i.employee_name}`], ['Employee ID', i.employee_code], ['Department', i.department ?? '-'], ['Designation', i.designation ?? '-'],
    ['Date Of Joining', fmtDate(e.joining_date)], ['PAN', e.pan_no ?? '-'], ['UAN', e.uan_no ?? '-'], ['Bank Account', `${e.bank_name ? `${e.bank_name} ` : ''}${mask(e.bank_account_no)}`],
  ];
  doc.rect(L, top - 14, R - L, 92, SOFT);
  facts.forEach(([k, v], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = L + 12 + col * ((R - L) / 2);
    doc.text(k, x, top + 4 + row * 20, { size: 8, color: MUTED });
    doc.text(v, x + 86, top + 4 + row * 20, { size: 9.5, bold: k === 'Employee', color: INK, maxWidth: (R - L) / 2 - 100 });
  });
  top += 100;

  // attendance strip
  const stats: [string, string][] = [
    ['Days In Month', num(i.days_in_month)], ['Paid Days', num(i.paid_days)], ['LOP Days', num(i.lop_days)], ['Present', num(i.present_days)],
    ['Paid Leave', num(i.paid_leave_days)], ['Unpaid Leave', num(i.unpaid_leave_days)], ['Late Arrivals', num(i.late_count)],
  ];
  const sw = (R - L) / stats.length;
  stats.forEach(([k, v], idx) => {
    const x = L + idx * sw;
    doc.rect(x + 2, top, sw - 4, 40, [1, 1, 1], LINE);
    doc.text(v, x + sw / 2, top + 18, { size: 12, bold: true, align: 'center', color: k === 'LOP days' && n(v) > 0 ? MAROON : INK });
    doc.text(k, x + sw / 2, top + 32, { size: 7.5, align: 'center', color: MUTED });
  });
  top += 62;

  // earnings & deductions tables
  const earnings: [string, unknown][] = [
    ['Basic', i.basic], ['House Rent Allowance', i.hra], ['Conveyance', i.conveyance], ['Special Allowance', i.special_allowance], ['Other Allowance', i.other_allowance],
    ...(n(i.bonus) ? [['Bonus', i.bonus] as [string, unknown]] : []), ...(n(i.incentive) ? [['Incentive', i.incentive] as [string, unknown]] : []),
    ...(n(i.arrears) ? [['Arrears', i.arrears] as [string, unknown]] : []),
  ];
  const deductions: [string, unknown][] = [
    ['Provident Fund (Employee)', i.pf], ['Professional Tax', i.professional_tax], ['Income Tax (TDS)', i.tds],
    ...(n(i.structure_deduction) ? [['Other Deductions', i.structure_deduction] as [string, unknown]] : []),
    ...(n(i.advance_deduction) ? [['Salary Advance', i.advance_deduction] as [string, unknown]] : []), ...(n(i.other_deduction) ? [['Other Deductions (One-Time)', i.other_deduction] as [string, unknown]] : []),
  ];
  const colW = (R - L - 16) / 2;
  const table = (x: number, title: string, rows: [string, unknown][], total: unknown, totalLabel: string) => {
    doc.rect(x, top, colW, 22, MAROON);
    doc.text(title, x + 10, top + 15, { size: 9, bold: true, color: [1, 1, 1] });
    doc.text('Amount', x + colW - 10, top + 15, { size: 9, bold: true, color: [1, 1, 1], align: 'right' });
    let y = top + 22;
    rows.forEach(([k, v], idx) => {
      if (idx % 2) doc.rect(x, y, colW, 20, [0.99, 0.97, 0.96]);
      doc.text(k, x + 10, y + 14, { size: 9, color: INK, maxWidth: colW - 110 });
      doc.text(money(v), x + colW - 10, y + 14, { size: 9, color: INK, align: 'right' });
      y += 20;
    });
    return { y, draw: (yy: number) => {
      doc.line(x, yy, x + colW, yy, LINE, 0.8);
      doc.text(totalLabel, x + 10, yy + 16, { size: 9.5, bold: true });
      doc.text(money(total), x + colW - 10, yy + 16, { size: 9.5, bold: true, align: 'right' });
    } };
  };
  const a = table(L, 'Earnings', earnings, i.total_earnings, 'Total earnings');
  const b = table(L + colW + 16, 'Deductions', deductions, i.total_deductions, 'Total deductions');
  const bottom = Math.max(a.y, b.y);
  a.draw(bottom);
  b.draw(bottom);
  top = bottom + 40;

  // net pay
  doc.rect(L, top, R - L, 58, SOFT, LINE);
  doc.text('Net pay', L + 14, top + 22, { size: 10, bold: true, color: MUTED });
  doc.text(money(i.net_pay), R - 14, top + 26, { size: 18, bold: true, color: MAROON, align: 'right' });
  doc.text(rupeesInWords(n(i.net_pay)), L + 14, top + 44, { size: 8.5, color: INK, maxWidth: R - L - 28 });
  top += 82;

  if (n(i.lop_days) > 0) {
    top = doc.paragraph(`Loss of pay: ${num(i.lop_days)} day(s) = absent ${num(i.absent_days)} + unpaid leave ${num(i.unpaid_leave_days)} + missing check-out ${num(i.incomplete_days)} + late arrivals ${num(i.late_lop_days)}.`, L, top, R - L, { size: 8, color: MUTED });
  }
  if (i.notes) top = doc.paragraph(`Note: ${i.notes}`, L, top + 4, R - L, { size: 8, color: MUTED });
  doc.line(L, doc.height - 60, R, doc.height - 60, LINE);
  doc.text('This is a computer-generated payslip and does not need a signature.', L, doc.height - 44, { size: 7.5, color: MUTED });
  doc.text(`Generated by Aarna CRM`, R, doc.height - 44, { size: 7.5, color: MUTED, align: 'right' });
}

export async function payslipPdf(itemIds: number[]): Promise<{ name: string; data: Buffer }[]> {
  const company = await Settings.allSettings();
  const out: { name: string; data: Buffer }[] = [];
  for (const id of itemIds) {
    const i = await one(`SELECT pi.*, pr.period_month FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.id = :id`, { id });
    if (!i) continue;
    const e = (await one('SELECT * FROM employees WHERE id = :id', { id: i.employee_id })) ?? {};
    const ym = String(i.period_month).slice(0, 7);
    const doc = new PdfDoc({ title: `Payslip ${monthLabel(ym)} - ${i.employee_name}`, author: company.company_name || 'Aarna CRM' });
    drawPayslip(doc, i, e, company);
    out.push({ name: `payslip-${ym}-${String(i.employee_code).replace(/[^A-Za-z0-9-]/g, '')}.pdf`, data: doc.toBuffer() });
  }
  return out;
}
