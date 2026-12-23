import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser } from '../core/context.js';
import { all, insert, one, run, transaction, value, type Params } from '../core/db.js';
import { todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import { HANDLED, type Req } from '../core/http.js';
import { notify, usersWith } from '../core/notifier.js';
import * as V from '../core/validator.js';
import * as Exporter from '../services/exporter.js';
import { employeeForUser, isMonth, monthBounds, monthLabel } from '../services/hr.js';
import * as ListQuery from '../services/listQuery.js';
import { computeRun, payableEmployees, payslipPdf, recomputeItem, structureFor, syncLedgerForPayroll } from '../services/payroll.js';
import { zip } from '../services/zip.js';

/** Payroll runs (draft → approved → paid), payslips and salary reports. Salary data never leaves without payroll permissions. */
const me = () => currentUser()!;
const n = (v: unknown) => Number(v ?? 0);
const MONEY_COLS = ['days_in_month', 'employed_days', 'present_days', 'paid_leave_days', 'unpaid_leave_days', 'absent_days', 'incomplete_days', 'off_days', 'late_count', 'late_lop_days', 'lop_days', 'paid_days',
  'monthly_gross', 'basic', 'hra', 'conveyance', 'special_allowance', 'other_allowance', 'bonus', 'incentive', 'arrears', 'pf', 'professional_tax', 'tds', 'structure_deduction', 'advance_deduction', 'other_deduction',
  'total_earnings', 'total_deductions', 'net_pay'];
const presentItem = (r: Record<string, unknown>) => {
  const o: Record<string, unknown> = { ...r, id: n(r.id), run_id: n(r.run_id), employee_id: n(r.employee_id) };
  for (const k of MONEY_COLS) if (k in o) o[k] = n(o[k]);
  return o;
};
const presentRun = (r: Record<string, unknown>) => ({
  ...r, id: n(r.id), employees: n(r.employees), total_gross: n(r.total_gross), total_deductions: n(r.total_deductions), total_net: n(r.total_net),
  month: String(r.period_month).slice(0, 7), label: monthLabel(String(r.period_month).slice(0, 7)), paid_count: n(r.paid_count), pending_count: n(r.pending_count),
});

const RUN_SELECT = `SELECT r.*, cu.name AS created_by_name, au.name AS approved_by_name,
    (SELECT COUNT(*) FROM payroll_items i WHERE i.run_id = r.id AND i.payment_status = 'paid') AS paid_count,
    (SELECT COUNT(*) FROM payroll_items i WHERE i.run_id = r.id AND i.payment_status = 'pending') AS pending_count
  FROM payroll_runs r LEFT JOIN users cu ON cu.id = r.created_by LEFT JOIN users au ON au.id = r.approved_by`;

async function findRun(id: number) {
  const r = await one(`${RUN_SELECT} WHERE r.id = :id`, { id });
  if (!r) throw HttpError.notFound('Payroll');
  return r;
}

/** GET /admin/payroll-runs */
export async function runs(req: Req) {
  const where: string[] = [];
  const params: Params = {};
  const y = req.query('year');
  if (/^\d{4}$/.test(y)) {
    where.push("to_char(r.period_month, 'YYYY') = :y");
    params.y = y;
  }
  return ListQuery.paginate(req, RUN_SELECT, where, params, 'r.period_month DESC', presentRun);
}

/** POST /admin/payroll-runs — {month: 'YYYY-MM'}: prepares a draft from attendance, leave and salary structures. */
export async function generate(req: Req) {
  const d = V.check(await req.json(), { month: 'required|string:7', notes: 'string:500' });
  const month = String(d.month);
  if (!isMonth(month)) throw HttpError.validation({ month: 'Choose a month.' });
  if (month > todayIst().slice(0, 7)) throw HttpError.validation({ month: 'Payroll can’t be prepared for a future month.' });
  if (await value('SELECT 1 FROM payroll_runs WHERE period_month = :m', { m: `${month}-01` })) throw HttpError.validation({ month: `Payroll for ${monthLabel(month)} already exists. Open it to recalculate.` });
  const id = await insert('payroll_runs', { period_month: `${month}-01`, days_in_month: monthBounds(month).days, notes: d.notes ?? null, created_by: me().id });
  const { skipped } = await computeRun(id);
  await Audit.log('created', 'payroll', String(id), `Prepared Payroll For ${monthLabel(month)}`);
  return { id, skipped };
}

/** GET /admin/payroll-runs/{id} — run, payslips, employees without a salary structure, and things to check. */
export async function showRun(req: Req) {
  const r = await findRun(Number(req.params.id));
  const month = String(r.period_month).slice(0, 7);
  const items = await all('SELECT * FROM payroll_items WHERE run_id = :id ORDER BY employee_name', { id: r.id });
  const skipped = [];
  for (const e of await payableEmployees(month)) {
    if (!items.some((i) => n(i.employee_id) === n(e.id)) && !(await structureFor(n(e.id), month))) skipped.push({ id: n(e.id), name: e.name, employee_code: e.employee_code });
  }
  const { from, to } = monthBounds(month);
  const checks = {
    pending_leave: n(await value(`SELECT COUNT(*) FROM leave_requests WHERE status = 'pending' AND from_date <= :t AND to_date >= :f`, { f: from, t: to })),
    pending_corrections: n(await value(`SELECT COUNT(*) FROM attendance_corrections WHERE status = 'pending' AND work_date BETWEEN :f AND :t`, { f: from, t: to })),
    missing_checkouts: items.reduce((a, i) => a + n(i.incomplete_days), 0),
  };
  return { run: presentRun(r), items: items.map(presentItem), skipped, checks };
}

/** POST /admin/payroll-runs/{id}/recalculate — refresh a draft from the latest attendance, leave and structures. */
export async function recalculate(req: Req) {
  const r = await findRun(Number(req.params.id));
  if (r.status !== 'draft') throw new HttpError(422, 'Only A Draft Payroll Can Be Recalculated. Reopen It First.');
  const { skipped } = await computeRun(n(r.id));
  await Audit.log('updated', 'payroll', String(r.id), `Recalculated Payroll For ${monthLabel(String(r.period_month).slice(0, 7))}`);
  return { ok: true, skipped };
}

/** PATCH /admin/payroll-items/{id} — adjustments (draft) and on-hold / notes. */
export async function updateItem(req: Req) {
  const id = Number(req.params.id);
  const i = await one('SELECT pi.*, pr.status AS run_status, pr.period_month FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.id = :id', { id });
  if (!i) throw HttpError.notFound('Payslip');
  const d = V.check(await req.json(), { bonus: 'money', incentive: 'money', arrears: 'money', advance_deduction: 'money', other_deduction: 'money', notes: 'string:500', payment_status: 'in:pending,on_hold' });
  const amounts = ['bonus', 'incentive', 'arrears', 'advance_deduction', 'other_deduction'].filter((k) => k in d);
  if (amounts.length && i.run_status !== 'draft') throw new HttpError(422, 'Amounts Can Be Changed Only While The Payroll Is A Draft. Reopen It First.');
  if (d.payment_status && i.payment_status === 'paid') throw new HttpError(422, 'This Salary Is Already Paid. Undo The Payment First.');
  if (d.payment_status && i.run_status === 'draft') throw new HttpError(422, 'Approve The Payroll Before Holding Or Releasing Payments.');
  const patch: Record<string, unknown> = {};
  for (const k of [...amounts, 'notes', 'payment_status']) if (k in d) patch[k] = d[k] ?? (amounts.includes(k) ? 0 : null);
  if (!Object.keys(patch).length) return { ok: true };
  await run(`UPDATE payroll_items SET ${Object.keys(patch).map((k) => `${k} = :${k}`).join(', ')} WHERE id = :__id`, { ...patch, __id: id });
  if (amounts.length) await recomputeItem(id);
  await Audit.log('updated', 'payroll', String(i.run_id), `Adjusted Payslip Of ${i.employee_name} (${monthLabel(String(i.period_month).slice(0, 7))})`,
    Object.fromEntries(Object.keys(patch).map((k) => [k, amounts.includes(k) ? ['•••', '•••'] : [i[k] ?? null, patch[k]]])) as Record<string, [unknown, unknown]>);
  return { ok: true, item: presentItem((await one('SELECT * FROM payroll_items WHERE id = :id', { id }))!) };
}

/** POST /admin/payroll-runs/{id}/approve */
export async function approve(req: Req) {
  const r = await findRun(Number(req.params.id));
  if (r.status !== 'draft') throw new HttpError(422, `This Payroll Is Already ${r.status}.`);
  if (!n(r.employees)) throw new HttpError(422, 'There Are No Payslips In This Payroll.');
  await run(`UPDATE payroll_runs SET status = 'approved', approved_by = :u, approved_at = NOW() WHERE id = :id`, { u: me().id, id: r.id });
  const label = monthLabel(String(r.period_month).slice(0, 7));
  await Audit.log('approved', 'payroll', String(r.id), `Approved Payroll For ${label} (${r.employees} Employees)`);
  await notify(await usersWith('payroll.manage'), 'payroll_approved', `Payroll Approved: ${label}`, `${r.employees} Payslips Ready For Payment`, `/admin/payroll/${r.id}`, { exclude: me().id });
  const users = (await all('SELECT e.user_id FROM payroll_items i JOIN employees e ON e.id = i.employee_id WHERE i.run_id = :id AND e.user_id IS NOT NULL', { id: r.id })).map((x) => n(x.user_id));
  await notify(users, 'payslip_ready', `Your Payslip For ${label} Is Ready`, 'Download It From My Workspace › Payslips.', '/admin/me?tab=payslips', { exclude: me().id });
  return { ok: true };
}

/** POST /admin/payroll-runs/{id}/reopen — back to draft (only while nothing has been paid). */
export async function reopen(req: Req) {
  const r = await findRun(Number(req.params.id));
  if (r.status === 'draft') return { ok: true };
  if (n(r.paid_count) > 0) throw new HttpError(422, 'Salaries Have Been Paid From This Payroll. Undo Those Payments First.');
  await run(`UPDATE payroll_runs SET status = 'draft', approved_by = NULL, approved_at = NULL, paid_at = NULL WHERE id = :id`, { id: r.id });
  await run(`UPDATE payroll_items SET payment_status = 'pending' WHERE run_id = :id`, { id: r.id });
  await Audit.log('reopened', 'payroll', String(r.id), `Reopened Payroll For ${monthLabel(String(r.period_month).slice(0, 7))}`);
  return { ok: true };
}

/** DELETE /admin/payroll-runs/{id} — drafts only. */
export async function destroyRun(req: Req) {
  const r = await findRun(Number(req.params.id));
  if (r.status !== 'draft') throw new HttpError(422, 'Only A Draft Payroll Can Be Deleted.');
  await run('DELETE FROM payroll_runs WHERE id = :id', { id: r.id });
  await Audit.log('deleted', 'payroll', String(r.id), `Deleted Draft Payroll For ${monthLabel(String(r.period_month).slice(0, 7))}`);
  return { ok: true };
}

async function refreshRunStatus(runId: number) {
  const pending = n(await value(`SELECT COUNT(*) FROM payroll_items WHERE run_id = :id AND payment_status <> 'paid'`, { id: runId }));
  await run(`UPDATE payroll_runs SET status = CASE WHEN :p = 0 THEN 'paid' ELSE 'approved' END, paid_at = CASE WHEN :p = 0 THEN NOW() ELSE NULL END WHERE id = :id AND status <> 'draft'`, { p: pending, id: runId });
}

const PAY_RULES = { paid_on: 'required|date', payment_method: 'required|in:cash,upi,bank_transfer,cheque,card,other', payment_reference: 'string:120' };

async function payItems(ids: number[], d: Record<string, unknown>) {
  let count = 0;
  let total = 0;
  for (const id of ids) {
    const i = await one(`SELECT pi.*, pr.status AS run_status FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.id = :id`, { id });
    if (!i || i.payment_status !== 'pending' || i.run_status === 'draft') continue;
    await run(`UPDATE payroll_items SET payment_status = 'paid', paid_on = :d, payment_method = :m, payment_reference = :r WHERE id = :id`, { d: d.paid_on, m: d.payment_method, r: d.payment_reference ?? null, id });
    await syncLedgerForPayroll(id, me().id);
    count++;
    total += n(i.net_pay);
  }
  return { count, total };
}

/** POST /admin/payroll-items/{id}/pay — {paid_on, payment_method, payment_reference} */
export async function payItem(req: Req) {
  const id = Number(req.params.id);
  const i = await one(`SELECT pi.*, pr.status AS run_status, pr.period_month FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.id = :id`, { id });
  if (!i) throw HttpError.notFound('Payslip');
  if (i.run_status === 'draft') throw new HttpError(422, 'Approve The Payroll Before Recording Payments.');
  if (i.payment_status !== 'pending') throw new HttpError(422, i.payment_status === 'paid' ? 'This Salary Is Already Paid.' : 'This Salary Is On Hold. Release It First.');
  const d = V.check(await req.json(), PAY_RULES);
  await transaction(async () => {
    await payItems([id], d);
    await refreshRunStatus(n(i.run_id));
  });
  await Audit.log('paid', 'payroll', String(i.run_id), `Recorded Salary Payment To ${i.employee_name} For ${monthLabel(String(i.period_month).slice(0, 7))}`);
  return { ok: true };
}

/** POST /admin/payroll-runs/{id}/pay-all — pays every pending payslip (on-hold ones are skipped). */
export async function payAll(req: Req) {
  const r = await findRun(Number(req.params.id));
  if (r.status === 'draft') throw new HttpError(422, 'Approve The Payroll Before Recording Payments.');
  const d = V.check(await req.json(), PAY_RULES);
  const ids = (await all(`SELECT id FROM payroll_items WHERE run_id = :id AND payment_status = 'pending'`, { id: r.id })).map((x) => n(x.id));
  const res = await transaction(async () => {
    const out = await payItems(ids, d);
    await refreshRunStatus(n(r.id));
    return out;
  });
  await Audit.log('paid', 'payroll', String(r.id), `Recorded ${res.count} Salary Payment(s) For ${monthLabel(String(r.period_month).slice(0, 7))}`);
  return { ok: true, paid: res.count };
}

/** POST /admin/payroll-items/{id}/unpay — undo a recorded payment (also removes the Accounts entry). */
export async function unpayItem(req: Req) {
  const id = Number(req.params.id);
  const i = await one(`SELECT pi.*, pr.period_month FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.id = :id`, { id });
  if (!i) throw HttpError.notFound('Payslip');
  if (i.payment_status !== 'paid') return { ok: true };
  await transaction(async () => {
    await run(`UPDATE payroll_items SET payment_status = 'pending', paid_on = NULL, payment_method = NULL, payment_reference = NULL WHERE id = :id`, { id });
    await syncLedgerForPayroll(id, me().id);
    await refreshRunStatus(n(i.run_id));
  });
  await Audit.log('updated', 'payroll', String(i.run_id), `Undid Salary Payment To ${i.employee_name} For ${monthLabel(String(i.period_month).slice(0, 7))}`);
  return { ok: true };
}

// ------------------------------------------------------------------ payslips
function sendFile(req: Req, data: Buffer, name: string, type: string, inline = false) {
  req.res.writeHead(200, {
    'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-store, private',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`, 'X-Content-Type-Options': 'nosniff',
  });
  req.res.end(data);
  return HANDLED;
}

/** GET /admin/payroll-items/{id}/payslip.pdf — payroll.view, or your own payslip once the payroll is approved. */
export async function payslip(req: Req) {
  const id = Number(req.params.id);
  const i = await one(`SELECT pi.employee_id, pi.employee_name, pr.status AS run_status, pr.period_month FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.id = :id`, { id });
  if (!i) throw HttpError.notFound('Payslip');
  if (!can(me(), 'payroll.view')) {
    const e = await employeeForUser(me().id);
    if (!e || n(e.id) !== n(i.employee_id) || i.run_status === 'draft') throw HttpError.notFound('Payslip');
  }
  const [file] = await payslipPdf([id]);
  await Audit.log('downloaded', 'payslips', String(id), `Downloaded Payslip Of ${i.employee_name} (${monthLabel(String(i.period_month).slice(0, 7))})`);
  return sendFile(req, file.data, file.name, 'application/pdf', req.query('inline') === '1');
}

/** GET /admin/payroll-runs/{id}/payslips.zip — every payslip of a run as PDFs in one ZIP. */
export async function payslipsZip(req: Req) {
  const r = await findRun(Number(req.params.id));
  const ids = (await all('SELECT id FROM payroll_items WHERE run_id = :id ORDER BY employee_name', { id: r.id })).map((x) => n(x.id));
  if (!ids.length) throw new HttpError(422, 'There Are No Payslips In This Payroll.');
  const files = await payslipPdf(ids);
  const month = String(r.period_month).slice(0, 7);
  await Audit.log('downloaded', 'payslips', null, `Downloaded ${files.length} Payslips For ${monthLabel(month)}`);
  return sendFile(req, zip(files), `payslips-${month}.zip`, 'application/zip');
}

const REPORT_COLS: [string, (i: Record<string, unknown>) => unknown][] = [
  ['Employee ID', (i) => i.employee_code], ['Employee', (i) => i.employee_name], ['Department', (i) => i.department], ['Designation', (i) => i.designation],
  ['Days In Month', (i) => n(i.days_in_month)], ['Paid Days', (i) => n(i.paid_days)], ['LOP Days', (i) => n(i.lop_days)], ['Present', (i) => n(i.present_days)],
  ['Paid Leave', (i) => n(i.paid_leave_days)], ['Unpaid Leave', (i) => n(i.unpaid_leave_days)], ['Late Arrivals', (i) => n(i.late_count)],
  ['Monthly Gross', (i) => n(i.monthly_gross)], ['Basic', (i) => n(i.basic)], ['HRA', (i) => n(i.hra)], ['Conveyance', (i) => n(i.conveyance)], ['Special Allowance', (i) => n(i.special_allowance)],
  ['Other Allowance', (i) => n(i.other_allowance)], ['Bonus', (i) => n(i.bonus)], ['Incentive', (i) => n(i.incentive)], ['Arrears', (i) => n(i.arrears)], ['Total Earnings', (i) => n(i.total_earnings)],
  ['PF', (i) => n(i.pf)], ['Professional Tax', (i) => n(i.professional_tax)], ['TDS', (i) => n(i.tds)], ['Other Deductions', (i) => n(i.structure_deduction) + n(i.other_deduction)],
  ['Advance', (i) => n(i.advance_deduction)], ['Total Deductions', (i) => n(i.total_deductions)], ['Net Pay', (i) => n(i.net_pay)],
  ['Payment', (i) => String(i.payment_status)], ['Paid On', (i) => i.paid_on], ['Method', (i) => i.payment_method], ['Reference', (i) => i.payment_reference],
];

/** GET /admin/payroll-runs/{id}/export?format=csv|xlsx — monthly payroll report. */
export async function exportRun(req: Req) {
  const r = await findRun(Number(req.params.id));
  const items = await all('SELECT * FROM payroll_items WHERE run_id = :id ORDER BY employee_name', { id: r.id });
  const rows = items.map((i) => REPORT_COLS.map((c) => c[1](i)));
  const sum = (k: string) => items.reduce((a, i) => a + n(i[k]), 0);
  rows.push(REPORT_COLS.map(([h]) => (h === 'Employee ID' ? 'TOTAL' : h === 'Total earnings' ? sum('total_earnings') : h === 'Total deductions' ? sum('total_deductions') : h === 'Net pay' ? sum('net_pay') : '')));
  const month = String(r.period_month).slice(0, 7);
  await Audit.log('exported', 'payroll', String(r.id), `Exported Payroll Report For ${monthLabel(month)}`);
  Exporter.send(req.res, req.query('format', 'csv'), `payroll-${month}`, REPORT_COLS.map((c) => c[0]), rows);
  return HANDLED;
}

/** GET /admin/payslips?month=&employee=&department=&payment=&q= — every payslip across runs (payroll.view). */
export async function payslips(req: Req) {
  const where: string[] = [];
  const params: Params = {};
  if (isMonth(req.query('month'))) {
    where.push('r.period_month = :m');
    params.m = `${req.query('month')}-01`;
  }
  const y = req.query('year');
  if (/^\d{4}$/.test(y)) {
    where.push("to_char(r.period_month, 'YYYY') = :y");
    params.y = y;
  }
  ListQuery.intFilter(req, 'employee', 'i.employee_id', where, params);
  ListQuery.intFilter(req, 'department', 'e.department_id', where, params);
  ListQuery.enumFilter(req, 'payment', 'i.payment_status', ['pending', 'paid', 'on_hold'], where, params);
  ListQuery.enumFilter(req, 'run_status', 'r.status', ['draft', 'approved', 'paid'], where, params);
  ListQuery.search(req, ['i.employee_name', 'i.employee_code'], where, params);
  return ListQuery.paginate(req, `SELECT i.*, r.period_month, r.status AS run_status FROM payroll_items i JOIN payroll_runs r ON r.id = i.run_id JOIN employees e ON e.id = i.employee_id`,
    where, params, 'r.period_month DESC, i.employee_name', (row) => ({ ...presentItem(row), month: String(row.period_month).slice(0, 7) }));
}

/** GET /admin/employees/{id}/salary-history[?format=csv|xlsx] — payslips and structures of one employee (payroll.view). */
export async function salaryHistory(req: Req) {
  const id = Number(req.params.id);
  const e = await one('SELECT id, employee_code, name FROM employees WHERE id = :id AND deleted_at IS NULL', { id });
  if (!e) throw HttpError.notFound('Employee');
  const items = await all(`SELECT i.*, r.period_month, r.status AS run_status FROM payroll_items i JOIN payroll_runs r ON r.id = i.run_id WHERE i.employee_id = :id ORDER BY r.period_month DESC`, { id });
  const format = req.query('format');
  if (format) {
    const cols = REPORT_COLS.filter(([h]) => !['Employee ID', 'Employee', 'Department', 'Designation'].includes(h));
    await Audit.log('exported', 'payroll', null, `Exported Salary History Of ${e.name}`);
    Exporter.send(req.res, format, `salary-history-${e.employee_code}`, ['Month', 'Payroll Status', ...cols.map((c) => c[0])],
      items.map((i) => [String(i.period_month).slice(0, 7), i.run_status, ...cols.map((c) => c[1](i))]));
    return HANDLED;
  }
  const structures = await all('SELECT * FROM salary_structures WHERE employee_id = :id AND deleted_at IS NULL ORDER BY effective_from DESC', { id });
  return {
    employee: { ...e, id: n(e.id) },
    items: items.map((i) => ({ ...presentItem(i), month: String(i.period_month).slice(0, 7) })),
    structures: structures.map((s) => ({ ...s, id: n(s.id), basic: n(s.basic), hra: n(s.hra), conveyance: n(s.conveyance), special_allowance: n(s.special_allowance), other_allowance: n(s.other_allowance),
      professional_tax: n(s.professional_tax), tds: n(s.tds), other_deduction: n(s.other_deduction), monthly_gross: n(s.basic) + n(s.hra) + n(s.conveyance) + n(s.special_allowance) + n(s.other_allowance) })),
    totals: { net: items.reduce((a, i) => a + n(i.net_pay), 0), earnings: items.reduce((a, i) => a + n(i.total_earnings), 0) },
  };
}

/** GET /admin/me/payslips — your payslips from approved payrolls. */
export async function myPayslips() {
  const e = await employeeForUser(me().id);
  if (!e) return { items: [] };
  const items = await all(`SELECT i.id, i.net_pay, i.total_earnings, i.total_deductions, i.paid_days, i.lop_days, i.payment_status, i.paid_on, r.period_month
      FROM payroll_items i JOIN payroll_runs r ON r.id = i.run_id WHERE i.employee_id = :e AND r.status <> 'draft' ORDER BY r.period_month DESC`, { e: e.id });
  return { items: items.map((i) => ({ ...presentItem(i), month: String(i.period_month).slice(0, 7), label: monthLabel(String(i.period_month).slice(0, 7)) })) };
}

