import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser, type AdminUser } from '../core/context.js';
import { all, insert, one, run, transaction, value, type Params, type Row } from '../core/db.js';
import { todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import { HANDLED, type Req } from '../core/http.js';
import { notify, usersWith } from '../core/notifier.js';
import * as V from '../core/validator.js';
import * as Exporter from '../services/exporter.js';
import {
  addDays, assertMonthOpen, employedOn, employeeForUser, evaluate, hrConfig, isMonth, leaveBalance, leaveDaysByMonth, leaveTypes, monthBounds, monthLabel, monthSummaries, workingDays,
} from '../services/hr.js';
import * as ListQuery from '../services/listQuery.js';

/** Attendance, leave and the employee self-service workspace ("My workspace"). */
const me = () => currentUser()!;
const n = (v: unknown) => Number(v ?? 0);
const nowTs = async () => String(await value(`SELECT to_char(NOW(), 'YYYY-MM-DD HH24:MI:SS')`));

async function myEmployee(): Promise<Row> {
  const e = await employeeForUser(me().id);
  if (!e) throw new HttpError(404, 'Your Login Isn’t Linked To An Employee Profile. Ask HR To Link It In Employees.', {}, 'no_employee');
  if (e.status === 'exited' && e.exit_date && String(e.exit_date) < todayIst()) throw new HttpError(403, 'Your Employment Has Ended.', {}, 'exited');
  return e;
}

const publicEmployee = (e: Row) => ({
  id: n(e.id), employee_code: e.employee_code, name: e.name, email: e.email, phone: e.phone, department_name: e.department_name, designation: e.designation,
  manager_name: e.manager_name, employment_type: e.employment_type, joining_date: e.joining_date, exit_date: e.exit_date, status: e.status, work_location: e.work_location,
});

/** Users who may decide this employee's leave: the reporting manager's login and everyone with leave.approve. */
async function leaveApprovers(employee: Row): Promise<number[]> {
  const ids = new Set(await usersWith('leave.approve'));
  if (employee.manager_id) {
    const m = await value<number>('SELECT user_id FROM employees WHERE id = :id', { id: employee.manager_id });
    if (m) ids.add(Number(m));
  }
  if (employee.user_id) ids.delete(Number(employee.user_id));
  return [...ids];
}

async function canDecideLeave(u: AdminUser, employee: Row): Promise<boolean> {
  if (Number(employee.user_id) === u.id) return false;
  if (can(u, 'leave.approve')) return true;
  if (!employee.manager_id) return false;
  return Number(await value('SELECT user_id FROM employees WHERE id = :id', { id: employee.manager_id })) === u.id;
}

// ------------------------------------------------------------------ my workspace
/** GET /admin/me — who I am as an employee, today's attendance and what's waiting for me. */
export async function myOverview() {
  const u = me();
  const e = await employeeForUser(u.id);
  const cfg = await hrConfig();
  const today = todayIst();
  const pendingLeave = can(u, 'leave.approve') || e
    ? Number(await value(`SELECT COUNT(*) FROM leave_requests r JOIN employees x ON x.id = r.employee_id WHERE r.status = 'pending' AND x.user_id IS DISTINCT FROM :u
        AND (:all OR x.manager_id = :me)`, { u: u.id, all: can(u, 'leave.approve'), me: e?.id ?? 0 }))
    : 0;
  const pendingCorrections = can(u, 'attendance.manage') ? Number(await value(`SELECT COUNT(*) FROM attendance_corrections WHERE status = 'pending'`)) : 0;
  const todayRow = e ? await one('SELECT * FROM attendance WHERE employee_id = :e AND work_date = :d', { e: e.id, d: today }) : null;
  const holiday = await value<string>('SELECT name FROM holidays WHERE holiday_date = :d', { d: today });
  return {
    employee: e ? publicEmployee(e) : null,
    today: { date: today, record: todayRow, holiday, weekly_off: cfg.weeklyOff.includes(new Date(`${today}T00:00:00Z`).getUTCDay()) },
    office: { start: cfg.workStart, end: cfg.workEnd, grace: cfg.grace, full_day_hours: cfg.fullDayMinutes / 60, half_day_hours: cfg.halfDayMinutes / 60 },
    pending: { leave: pendingLeave, corrections: pendingCorrections },
  };
}

/** POST /admin/me/check-in */
export async function checkIn() {
  const e = await myEmployee();
  const today = todayIst();
  if (!employedOn(e, today)) throw new HttpError(422, 'You Are Not Employed On This Date.');
  await assertMonthOpen(today);
  const row = await one('SELECT * FROM attendance WHERE employee_id = :e AND work_date = :d', { e: e.id, d: today });
  if (row?.check_in) throw new HttpError(422, `You Already Checked In At ${String(row.check_in).slice(11, 16)}.`, {}, 'already');
  if (row?.status === 'on_leave' && Number(row.leave_days) >= 1) throw new HttpError(422, 'You Are On Approved Leave Today. Cancel The Leave First If You Are Working.', {}, 'on_leave');
  const at = await nowTs();
  const ev = evaluate(at, null, await hrConfig());
  if (row) await run('UPDATE attendance SET check_in = :t, late_minutes = :l, updated_by = :u WHERE id = :id', { t: at, l: ev.late_minutes, u: me().id, id: row.id });
  else await insert('attendance', { employee_id: e.id, work_date: today, check_in: at, status: 'incomplete', late_minutes: ev.late_minutes, source: 'self', updated_by: me().id });
  await Audit.log('check_in', 'attendance', String(e.id), `${e.name} Checked in at ${at.slice(11, 16)}${ev.late_minutes ? ` (${ev.late_minutes} min late)` : ''}`);
  return { ok: true, check_in: at, late_minutes: ev.late_minutes };
}

/** POST /admin/me/check-out */
export async function checkOut() {
  const e = await myEmployee();
  const today = todayIst();
  // Late shift: allow checking out of yesterday's open day until 6 am.
  let row = await one('SELECT * FROM attendance WHERE employee_id = :e AND work_date = :d', { e: e.id, d: today });
  if (!row?.check_in && Number(String(await nowTs()).slice(11, 13)) < 6) row = await one('SELECT * FROM attendance WHERE employee_id = :e AND work_date = :d AND check_out IS NULL AND check_in IS NOT NULL', { e: e.id, d: addDays(today, -1) });
  if (!row?.check_in) throw new HttpError(422, 'You Haven’t Checked In Today.', {}, 'not_in');
  if (row.check_out) throw new HttpError(422, `You Already Checked Out At ${String(row.check_out).slice(11, 16)}.`, {}, 'already');
  await assertMonthOpen(String(row.work_date));
  const at = await nowTs();
  const ev = evaluate(String(row.check_in), at, await hrConfig());
  await run('UPDATE attendance SET check_out = :t, work_minutes = :w, status = :s, updated_by = :u WHERE id = :id',
    { t: at, w: ev.work_minutes, s: row.status === 'on_leave' ? 'on_leave' : ev.status, u: me().id, id: row.id });
  await Audit.log('check_out', 'attendance', String(e.id), `${e.name} Checked Out at ${at.slice(11, 16)} (${Math.floor((ev.work_minutes ?? 0) / 60)} h ${(ev.work_minutes ?? 0) % 60} min)`);
  return { ok: true, check_out: at, work_minutes: ev.work_minutes, status: ev.status };
}

/** GET /admin/me/attendance?month=YYYY-MM */
export async function myAttendance(req: Req) {
  const e = await myEmployee();
  const month = isMonth(req.query('month')) ? req.query('month') : todayIst().slice(0, 7);
  const summary = (await monthSummaries(month, [n(e.id)])).get(n(e.id)) ?? null;
  const { from, to } = monthBounds(month);
  const corrections = await all(`SELECT c.*, u.name AS reviewed_by_name FROM attendance_corrections c LEFT JOIN users u ON u.id = c.reviewed_by
      WHERE c.employee_id = :e AND c.work_date BETWEEN :f AND :t ORDER BY c.created_at DESC`, { e: e.id, f: from, t: to });
  return { month, label: monthLabel(month), summary, corrections: corrections.map((c) => ({ ...c, id: n(c.id) })) };
}

const hhmm = (s: unknown) => (typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : null);

/** POST /admin/me/corrections — {work_date, check_in: 'HH:MM'?, check_out: 'HH:MM'?, reason}: forgotten check-in / check-out. */
export async function requestCorrection(req: Req) {
  const e = await myEmployee();
  const body = await req.json();
  const d = V.check(body, { work_date: 'required|date', reason: 'required|string:500' });
  const ci = hhmm(body.check_in);
  const co = hhmm(body.check_out);
  if (!ci && !co) throw HttpError.validation({ check_in: 'Enter The Check-In Time, The Check-Out Time, Or Both (HH:MM).' });
  const date = String(d.work_date);
  if (date > todayIst()) throw HttpError.validation({ work_date: 'You Can’t Correct A Future Date.' });
  if (date < addDays(todayIst(), -45)) throw HttpError.validation({ work_date: 'Corrections Can Be Requested For The Last 45 Days Only.' });
  if (!employedOn(e, date)) throw HttpError.validation({ work_date: 'You Weren’t Employed On This Date.' });
  await assertMonthOpen(date);
  const existing = await one('SELECT check_in, check_out FROM attendance WHERE employee_id = :e AND work_date = :d', { e: e.id, d: date });
  const checkIn = ci ? `${date} ${ci}:00` : null;
  const checkOut = co ? `${date} ${co}:00` : null;
  const effIn = checkIn ?? existing?.check_in ?? null;
  if (checkOut && effIn && checkOut < String(effIn)) throw HttpError.validation({ check_out: 'Check-Out Must Be After Check-In.' });
  if (await value(`SELECT 1 FROM attendance_corrections WHERE employee_id = :e AND work_date = :d AND status = 'pending'`, { e: e.id, d: date })) {
    throw HttpError.validation({ work_date: 'You Already Have A Pending Correction For This Date.' });
  }
  const id = await insert('attendance_corrections', { employee_id: e.id, work_date: date, check_in: checkIn, check_out: checkOut, reason: d.reason, created_by: me().id });
  await Audit.log('created', 'attendance_corrections', String(id), `${e.name} Requested An Attendance Correction For ${date}`);
  await notify(await usersWith('attendance.manage'), 'attendance_correction', `Attendance Correction: ${e.name}`, `${date} · ${[ci && `in ${ci}`, co && `out ${co}`].filter(Boolean).join(', ')}`, '/admin/attendance?tab=corrections', { exclude: me().id });
  return { id };
}

/** POST /admin/me/corrections/{id}/cancel */
export async function cancelCorrection(req: Req) {
  const e = await myEmployee();
  const r = await run(`UPDATE attendance_corrections SET status = 'cancelled' WHERE id = :id AND employee_id = :e AND status = 'pending'`, { id: Number(req.params.id), e: e.id });
  if (!r.affectedRows) throw HttpError.notFound('Pending Correction');
  return { ok: true };
}

// ------------------------------------------------------------------ attendance (managers)
/** GET /admin/attendance/today — who is in, late, on leave or not yet in. */
export async function today() {
  const d = todayIst();
  const cfg = await hrConfig();
  const rows = await all(`SELECT e.id, e.employee_code, e.name, e.designation, dp.name AS department_name, a.check_in, a.check_out, a.status, a.late_minutes, a.work_minutes, a.leave_days
      FROM employees e LEFT JOIN departments dp ON dp.id = e.department_id LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date = :d
      WHERE e.deleted_at IS NULL AND e.joining_date <= :d AND (e.exit_date IS NULL OR e.exit_date >= :d) ORDER BY e.name`, { d });
  const holiday = await value<string>('SELECT name FROM holidays WHERE holiday_date = :d', { d });
  const off = holiday ? 'holiday' : cfg.weeklyOff.includes(new Date(`${d}T00:00:00Z`).getUTCDay()) ? 'weekly_off' : null;
  const people = rows.map((r) => {
    const state = r.status === 'on_leave' && Number(r.leave_days) >= 1 ? 'on_leave' : r.check_out ? 'checked_out' : r.check_in ? 'checked_in' : off ?? 'not_in';
    return { ...r, id: n(r.id), late_minutes: n(r.late_minutes), state };
  });
  const count = (s: string) => people.filter((p) => p.state === s).length;
  return {
    date: d, holiday, off, people,
    counts: { total: people.length, checked_in: count('checked_in'), checked_out: count('checked_out'), on_leave: count('on_leave'), not_in: count('not_in'), late: people.filter((p) => p.late_minutes > 0).length },
  };
}

async function registerData(req: Req) {
  const month = isMonth(req.query('month')) ? req.query('month') : todayIst().slice(0, 7);
  const where = ['e.deleted_at IS NULL', 'e.joining_date <= :t', '(e.exit_date IS NULL OR e.exit_date >= :f)'];
  const { from, to, days } = monthBounds(month);
  const params: Params = { f: from, t: to };
  ListQuery.intFilter(req, 'department', 'e.department_id', where, params);
  ListQuery.search(req, ['e.name', 'e.employee_code'], where, params);
  const emps = await all(`SELECT e.id, e.employee_code, e.name, e.designation, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id
      WHERE ${where.join(' AND ')} ORDER BY e.name`, params);
  const sums = await monthSummaries(month, emps.map((e) => n(e.id)));
  const holidays = await all('SELECT holiday_date, name FROM holidays WHERE holiday_date BETWEEN :f AND :t ORDER BY holiday_date', { f: from, t: to });
  return {
    month, label: monthLabel(month), days, holidays,
    employees: emps.map((e) => ({ id: n(e.id), employee_code: e.employee_code, name: e.name, designation: e.designation, department_name: e.department_name, summary: sums.get(n(e.id)) ?? null })),
  };
}

/** GET /admin/attendance/register?month=&department=&q= — monthly register (employees × days) with totals. */
export async function register(req: Req) {
  return registerData(req);
}

/** GET /admin/attendance/register/export — attendance summary for the month (CSV / Excel). */
export async function exportRegister(req: Req) {
  const data = await registerData(req);
  const headers = ['Employee ID', 'Employee', 'Department', 'Employed Days', 'Present', 'Half Days', 'Absent', 'Missing Check-Out', 'Paid Leave', 'Unpaid Leave', 'Weekly Off / Holiday', 'Late Arrivals', 'Late Minutes', 'Hours Worked'];
  const rows = data.employees.map((e) => {
    const s = e.summary;
    return [e.employee_code, e.name, e.department_name, s?.employed_days ?? 0, s?.present ?? 0, s?.half_days ?? 0, s?.absent ?? 0, s?.incomplete ?? 0, s?.paid_leave ?? 0, s?.unpaid_leave ?? 0, s?.off ?? 0, s?.late_count ?? 0, s?.late_minutes ?? 0, Math.round(((s?.work_minutes ?? 0) / 60) * 10) / 10];
  });
  await Audit.log('exported', 'attendance', null, `Exported Attendance Summary For ${data.label}`);
  Exporter.send(req.res, req.query('format', 'csv'), `attendance-${data.month}`, headers, rows);
  return HANDLED;
}

/** GET /admin/attendance-corrections?status=&q= */
export async function corrections(req: Req) {
  const where: string[] = ['e.deleted_at IS NULL'];
  const params: Params = {};
  const st = req.query('status');
  if (['pending', 'approved', 'rejected', 'cancelled'].includes(st)) {
    where.push('c.status = :st');
    params.st = st;
  }
  ListQuery.search(req, ['e.name', 'e.employee_code', 'c.reason'], where, params);
  return ListQuery.paginate(req, `SELECT c.*, e.name AS employee_name, e.employee_code, a.check_in AS current_check_in, a.check_out AS current_check_out, u.name AS reviewed_by_name
      FROM attendance_corrections c JOIN employees e ON e.id = c.employee_id LEFT JOIN attendance a ON a.employee_id = c.employee_id AND a.work_date = c.work_date
      LEFT JOIN users u ON u.id = c.reviewed_by`, where, params, `CASE c.status WHEN 'pending' THEN 0 ELSE 1 END, c.created_at DESC`, (r) => ({ ...r, id: n(r.id), employee_id: n(r.employee_id) }));
}

/** POST /admin/attendance-corrections/{id}/decide — {decision: approve | reject, note} */
export async function decideCorrection(req: Req) {
  const id = Number(req.params.id);
  const d = V.check(await req.json(), { decision: 'required|in:approve,reject', note: 'string:255' });
  const c = await one(`SELECT c.*, e.name AS employee_name, e.user_id FROM attendance_corrections c JOIN employees e ON e.id = c.employee_id WHERE c.id = :id`, { id });
  if (!c) throw HttpError.notFound('Correction');
  if (c.status !== 'pending') throw new HttpError(422, `This Request Is Already ${c.status}.`);
  if (Number(c.user_id) === me().id) throw new HttpError(422, 'You Can’t Approve Your Own Correction.');
  if (d.decision === 'approve') {
    await assertMonthOpen(String(c.work_date));
    await transaction(async () => {
      const row = await one('SELECT * FROM attendance WHERE employee_id = :e AND work_date = :d', { e: c.employee_id, d: c.work_date });
      if (row?.status === 'on_leave' && Number(row.leave_days) >= 1) throw new HttpError(422, 'This Day Is A Full-Day Approved Leave. Cancel The Leave First.');
      const checkIn = c.check_in ?? row?.check_in ?? null;
      const checkOut = c.check_out ?? row?.check_out ?? null;
      const ev = evaluate(checkIn, checkOut, await hrConfig());
      const status = row?.status === 'on_leave' ? 'on_leave' : ev.status;
      const note = `Correction: ${c.reason}`.slice(0, 255);
      if (row) await run('UPDATE attendance SET check_in = :i, check_out = :o, status = :s, late_minutes = :l, work_minutes = :w, source = :src, note = :n, updated_by = :u WHERE id = :id',
        { i: checkIn, o: checkOut, s: status, l: ev.late_minutes, w: ev.work_minutes, src: row.source === 'leave' ? 'leave' : 'correction', n: note, u: me().id, id: row.id });
      else await insert('attendance', { employee_id: c.employee_id, work_date: c.work_date, check_in: checkIn, check_out: checkOut, status, late_minutes: ev.late_minutes, work_minutes: ev.work_minutes, source: 'correction', note, updated_by: me().id });
      await run(`UPDATE attendance_corrections SET status = 'approved', reviewed_by = :u, reviewed_at = NOW(), review_note = :n WHERE id = :id`, { u: me().id, n: d.note ?? null, id });
    });
  } else {
    await run(`UPDATE attendance_corrections SET status = 'rejected', reviewed_by = :u, reviewed_at = NOW(), review_note = :n WHERE id = :id`, { u: me().id, n: d.note ?? null, id });
  }
  await Audit.log(d.decision === 'approve' ? 'approved' : 'rejected', 'attendance_corrections', String(id), `${d.decision === 'approve' ? 'Approved' : 'Rejected'} Attendance Correction For ${c.employee_name} On ${c.work_date}`);
  if (c.user_id) await notify(Number(c.user_id), 'attendance_correction', `Attendance Correction ${d.decision === 'approve' ? 'approved' : 'rejected'}`, `${c.work_date}${d.note ? ` · ${d.note}` : ''}`, '/admin/me?tab=attendance', { exclude: me().id });
  return { ok: true };
}

// ------------------------------------------------------------------ leave
async function validateAndCreateLeave(employee: Row, body: Record<string, unknown>) {
  const d = V.check(body, { leave_type_id: 'required|int', from_date: 'required|date', to_date: 'date', half_day: 'bool', reason: 'required|string:500' });
  const from = String(d.from_date);
  const to = String(d.to_date ?? d.from_date);
  const half = !!d.half_day;
  const type = (await leaveTypes()).find((t) => t.id === Number(d.leave_type_id));
  if (!type) throw HttpError.validation({ leave_type_id: 'Choose A Leave Type.' });
  if (to < from) throw HttpError.validation({ to_date: 'The End Date Must Be On Or After The Start Date.' });
  if (half && from !== to) throw HttpError.validation({ half_day: 'A Half Day Must Be A Single Date.' });
  if (from < addDays(todayIst(), -60)) throw HttpError.validation({ from_date: 'Leave Can Be Applied Up To 60 Days Back.' });
  if (to > addDays(from, 59)) throw HttpError.validation({ to_date: 'Apply For At Most 60 Days At A Time.' });
  if (!employedOn(employee, from) || !employedOn(employee, to)) throw HttpError.validation({ from_date: 'These Dates Are Outside The Employment Period.' });
  const byMonth = await leaveDaysByMonth(from, to, half);
  const days = [...byMonth.values()].reduce((a, b) => a + b, 0);
  if (!days) throw HttpError.validation({ from_date: 'These Dates Are Weekly Offs Or Holidays — No Leave Is Needed.' });
  for (const m of byMonth.keys()) await assertMonthOpen(`${m}-01`);
  const overlap = await one(`SELECT from_date, to_date FROM leave_requests WHERE employee_id = :e AND status IN ('pending','approved') AND from_date <= :t AND to_date >= :f`, { e: employee.id, f: from, t: to });
  if (overlap) throw HttpError.validation({ from_date: `You Already Have Leave From ${overlap.from_date} To ${overlap.to_date} Overlapping These Dates.` });
  await checkBalance(employee, type, byMonth);
  const id = await insert('leave_requests', { employee_id: employee.id, leave_type_id: type.id, from_date: from, to_date: to, half_day: half ? 1 : 0, days, reason: d.reason, created_by: me().id });
  await Audit.log('created', 'leave_requests', String(id), `${employee.name} Applied For ${days} Day(s) Of ${type.name} (${from}${to !== from ? ` to ${to}` : ''})`);
  await notify(await leaveApprovers(employee), 'leave_applied', `Leave Request: ${employee.name}`, `${type.name} · ${days} day(s) · ${from}${to !== from ? ` → ${to}` : ''}`, '/admin/leave?status=pending', { exclude: me().id });
  return { id, days };
}

async function checkBalance(employee: Row, type: Awaited<ReturnType<typeof leaveTypes>>[number], byMonth: Map<string, number>, excludeId?: number) {
  if (!type.is_paid || type.monthly_credit <= 0) return;
  const cache = new Map<number, Awaited<ReturnType<typeof leaveBalance>>>();
  for (const [m, need] of byMonth) {
    const year = Number(m.slice(0, 4));
    if (!cache.has(year)) cache.set(year, await leaveBalance(employee, type, year, excludeId));
    const bal = cache.get(year)!.find((b) => b.month === m)!;
    if (need > bal.available) {
      throw HttpError.validation({ leave_type_id: `Only ${bal.available} Day(s) Of ${type.name} Left For ${monthLabel(m)} (${type.monthly_credit} Credited A Month${type.carry_forward ? '' : ', Unused Credit Lapses at Month End'}). Apply The Remaining Days As Unpaid Leave.` });
    }
  }
}

/** POST /admin/me/leave */
export async function applyMyLeave(req: Req) {
  return validateAndCreateLeave(await myEmployee(), await req.json());
}

/** POST /admin/leave-requests — {employee_id, …} applied on someone's behalf (leave.approve). */
export async function applyLeaveFor(req: Req) {
  const body = await req.json();
  const e = await one('SELECT * FROM employees WHERE id = :id AND deleted_at IS NULL', { id: Number(body.employee_id) });
  if (!e) throw HttpError.validation({ employee_id: 'Choose An Employee.' });
  return validateAndCreateLeave(e, body);
}

/** GET /admin/me/leave?year= */
export async function myLeave(req: Req) {
  const e = await myEmployee();
  const year = /^\d{4}$/.test(req.query('year')) ? Number(req.query('year')) : Number(todayIst().slice(0, 4));
  const types = await leaveTypes();
  const balances = [];
  for (const t of types.filter((x) => x.monthly_credit > 0)) balances.push({ type: t, months: await leaveBalance(e, t, year) });
  const requests = await all(`SELECT r.*, t.name AS type_name, t.code AS type_code, u.name AS decided_by_name FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
      LEFT JOIN users u ON u.id = r.decided_by WHERE r.employee_id = :e ORDER BY r.from_date DESC LIMIT 100`, { e: e.id });
  return { year, types, balances, requests: requests.map((r) => ({ ...r, id: n(r.id), days: n(r.days), half_day: !!Number(r.half_day) })) };
}

/** GET /admin/leave-requests?status=&employee=&type=&month=&q= — all (leave.view_all) or my direct reports + me. */
export async function leaveRequests(req: Req) {
  const u = me();
  const self = await employeeForUser(u.id);
  const where = ['e.deleted_at IS NULL'];
  const params: Params = {};
  if (!can(u, 'leave.view_all') && !can(u, 'leave.approve')) {
    where.push('(e.manager_id = :mine OR e.id = :mine)');
    params.mine = self?.id ?? 0;
  }
  const st = req.query('status');
  if (['pending', 'approved', 'rejected', 'cancelled'].includes(st)) {
    where.push('r.status = :st');
    params.st = st;
  }
  ListQuery.intFilter(req, 'employee', 'r.employee_id', where, params);
  ListQuery.intFilter(req, 'type', 'r.leave_type_id', where, params);
  ListQuery.intFilter(req, 'department', 'e.department_id', where, params);
  if (isMonth(req.query('month'))) {
    const { from, to } = monthBounds(req.query('month'));
    where.push('r.from_date <= :mt AND r.to_date >= :mf');
    Object.assign(params, { mf: from, mt: to });
  }
  ListQuery.search(req, ['e.name', 'e.employee_code', 'r.reason'], where, params);
  const page = await ListQuery.paginate(req, `SELECT r.*, e.name AS employee_name, e.employee_code, e.user_id, e.manager_id, d.name AS department_name, t.name AS type_name, t.code AS type_code, t.is_paid, u.name AS decided_by_name
      FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.leave_type_id LEFT JOIN departments d ON d.id = e.department_id
      LEFT JOIN users u ON u.id = r.decided_by`, where, params, `CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.from_date DESC, r.id DESC`, (r) => r);
  const items = [];
  for (const r of page.items) {
    items.push({ ...r, id: n(r.id), employee_id: n(r.employee_id), days: n(r.days), half_day: !!Number(r.half_day), is_paid: !!Number(r.is_paid),
      can_decide: r.status === 'pending' && (await canDecideLeave(u, r as Row)), user_id: undefined, manager_id: undefined });
  }
  return { ...page, items };
}

/** Writes (or removes) the attendance rows that an approved leave covers. */
async function applyLeaveToAttendance(r: Row, approve: boolean) {
  const cfg = await hrConfig();
  if (approve) {
    const dates = await workingDays(String(r.from_date), String(r.to_date), cfg);
    for (const d of Number(r.half_day) ? dates.slice(0, 1) : dates) {
      await run(`INSERT INTO attendance (employee_id, work_date, status, leave_id, leave_days, source, updated_by) VALUES (:e, :d, 'on_leave', :l, :ld, 'leave', :u)
          ON CONFLICT (employee_id, work_date) DO UPDATE SET status = 'on_leave', leave_id = EXCLUDED.leave_id, leave_days = EXCLUDED.leave_days, source = 'leave', updated_by = EXCLUDED.updated_by`,
        { e: r.employee_id, d, l: r.id, ld: Number(r.half_day) ? 0.5 : 1, u: me().id });
    }
  } else {
    await run(`DELETE FROM attendance WHERE leave_id = :l AND check_in IS NULL`, { l: r.id });
    for (const a of await all('SELECT * FROM attendance WHERE leave_id = :l', { l: r.id })) {
      const ev = evaluate(a.check_in, a.check_out, cfg);
      await run(`UPDATE attendance SET status = :s, leave_id = NULL, leave_days = 0, source = 'manual', late_minutes = :lm, work_minutes = :w, updated_by = :u WHERE id = :id`,
        { s: ev.status, lm: ev.late_minutes, w: ev.work_minutes, u: me().id, id: a.id });
    }
  }
}

/** POST /admin/leave-requests/{id}/decide — {decision: approve | reject, note} */
export async function decideLeave(req: Req) {
  const id = Number(req.params.id);
  const d = V.check(await req.json(), { decision: 'required|in:approve,reject', note: 'string:255' });
  const r = await one(`SELECT r.*, e.name AS employee_name, e.user_id, e.manager_id, e.joining_date, e.exit_date, t.name AS type_name FROM leave_requests r
      JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.leave_type_id WHERE r.id = :id`, { id });
  if (!r) throw HttpError.notFound('Leave Request');
  if (r.status !== 'pending') throw new HttpError(422, `This Request Is Already ${r.status}.`);
  if (!(await canDecideLeave(me(), r))) throw HttpError.forbidden();
  const months = await leaveDaysByMonth(String(r.from_date), String(r.to_date), !!Number(r.half_day));
  if (d.decision === 'approve') {
    for (const m of months.keys()) await assertMonthOpen(`${m}-01`);
    const type = (await leaveTypes(false)).find((t) => t.id === Number(r.leave_type_id))!;
    const emp = await one('SELECT * FROM employees WHERE id = :id', { id: r.employee_id });
    await checkBalance(emp!, type, months, id);
    await transaction(async () => {
      await run(`UPDATE leave_requests SET status = 'approved', decided_by = :u, decided_at = NOW(), decision_note = :n WHERE id = :id`, { u: me().id, n: d.note ?? null, id });
      await applyLeaveToAttendance(r, true);
    });
  } else {
    await run(`UPDATE leave_requests SET status = 'rejected', decided_by = :u, decided_at = NOW(), decision_note = :n WHERE id = :id`, { u: me().id, n: d.note ?? null, id });
  }
  await Audit.log(d.decision === 'approve' ? 'approved' : 'rejected', 'leave_requests', String(id), `${d.decision === 'approve' ? 'Approved' : 'Rejected'} ${r.type_name} For ${r.employee_name} (${r.from_date} To ${r.to_date})`);
  if (r.user_id) await notify(Number(r.user_id), 'leave_decided', `Leave ${d.decision === 'approve' ? 'approved' : 'rejected'}`, `${r.type_name} · ${r.from_date}${r.to_date !== r.from_date ? ` → ${r.to_date}` : ''}${d.note ? ` · ${d.note}` : ''}`, '/admin/me?tab=leave', { exclude: me().id });
  return { ok: true };
}

/** POST /admin/leave-requests/{id}/cancel — the employee (pending, or approved and not started) or an approver. */
export async function cancelLeave(req: Req) {
  const id = Number(req.params.id);
  const r = await one(`SELECT r.*, e.name AS employee_name, e.user_id, e.manager_id, t.name AS type_name FROM leave_requests r JOIN employees e ON e.id = r.employee_id
      JOIN leave_types t ON t.id = r.leave_type_id WHERE r.id = :id`, { id });
  if (!r) throw HttpError.notFound('Leave Request');
  const own = Number(r.user_id) === me().id;
  const approver = await canDecideLeave(me(), r);
  if (!own && !approver) throw HttpError.forbidden();
  if (!['pending', 'approved'].includes(r.status)) throw new HttpError(422, `This Request Is Already ${r.status}.`);
  if (own && !approver && r.status === 'approved' && String(r.from_date) <= todayIst()) throw new HttpError(422, 'This Leave Has Started. Ask Your Manager Or HR To Cancel It.');
  const months = await leaveDaysByMonth(String(r.from_date), String(r.to_date), !!Number(r.half_day));
  for (const m of months.keys()) await assertMonthOpen(`${m}-01`);
  await transaction(async () => {
    await run(`UPDATE leave_requests SET status = 'cancelled', decided_by = COALESCE(decided_by, :u), decided_at = COALESCE(decided_at, NOW()) WHERE id = :id`, { u: me().id, id });
    if (r.status === 'approved') await applyLeaveToAttendance(r, false);
  });
  await Audit.log('cancelled', 'leave_requests', String(id), `Cancelled ${r.type_name} For ${r.employee_name} (${r.from_date} To ${r.to_date})`);
  if (!own && r.user_id) await notify(Number(r.user_id), 'leave_decided', 'Leave Cancelled', `${r.type_name} · ${r.from_date}`, '/admin/me?tab=leave');
  return { ok: true };
}

/** POST /admin/me/leave/{id}/cancel */
export const cancelMyLeave = cancelLeave;

/** GET /admin/leave-balances?year=&department=&q= — paid-leave balance of every employee (leave.view_all). */
export async function leaveBalances(req: Req) {
  const year = /^\d{4}$/.test(req.query('year')) ? Number(req.query('year')) : Number(todayIst().slice(0, 4));
  const where = ['e.deleted_at IS NULL', `e.joining_date <= :ye`, `(e.exit_date IS NULL OR e.exit_date >= :ys)`];
  const params: Params = { ys: `${year}-01-01`, ye: `${year}-12-31` };
  ListQuery.intFilter(req, 'department', 'e.department_id', where, params);
  ListQuery.search(req, ['e.name', 'e.employee_code'], where, params);
  const emps = await all(`SELECT e.*, d.name AS department_name FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE ${where.join(' AND ')} ORDER BY e.name`, params);
  const types = (await leaveTypes()).filter((t) => t.monthly_credit > 0);
  const month = todayIst().slice(0, 7);
  const unpaid = await all(`SELECT r.employee_id, SUM(r.days) AS d FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id
      WHERE t.is_paid = 0 AND r.status = 'approved' AND r.from_date BETWEEN :ys AND :ye GROUP BY 1`, params);
  const rows = [];
  for (const e of emps) {
    const out: Record<string, unknown> = { id: n(e.id), employee_code: e.employee_code, name: e.name, department_name: e.department_name, unpaid_days: n(unpaid.find((u) => n(u.employee_id) === n(e.id))?.d) };
    for (const t of types) {
      const months = await leaveBalance(e, t, year);
      const cur = months.find((m) => m.month === month);
      out[t.code] = {
        credited: months.filter((m) => m.month <= month || year < Number(month.slice(0, 4))).reduce((a, m) => a + m.credited, 0),
        entitlement: months.reduce((a, m) => a + m.credited, 0),
        used: months.reduce((a, m) => a + m.used, 0), pending: months.reduce((a, m) => a + m.pending, 0),
        lapsed: months.reduce((a, m) => a + m.lapsed, 0), available_now: String(year) === month.slice(0, 4) ? cur?.available ?? 0 : 0,
      };
    }
    rows.push(out);
  }
  return { year, types, employees: rows };
}

