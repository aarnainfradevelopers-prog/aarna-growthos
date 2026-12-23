import { all, inClause, one, type Row } from '../core/db.js';
import { todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import * as Settings from './settings.js';

/**
 * Employee, attendance and leave rules shared by the HR screens, payroll and payslips.
 * Dates are 'YYYY-MM-DD' strings and times 'YYYY-MM-DD HH:MM:SS' (IST), as stored.
 */

// ------------------------------------------------------------------ dates
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
export const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export function monthBounds(ym: string) {
  const from = `${ym}-01`;
  const next = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 1)).toISOString().slice(0, 10);
  const to = addDays(next, -1);
  return { from, to, days: Number(to.slice(8, 10)) };
}
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthLabel = (ym: string) => `${MONTHS_LONG[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};
const timePart = (ts: string) => minutesOf(String(ts).slice(11, 16));
const r2 = (n: number) => Math.round(n * 100) / 100;

// ------------------------------------------------------------------ configuration
export interface HrConfig {
  workStart: string; workEnd: string; grace: number; fullDayMinutes: number; halfDayMinutes: number; weeklyOff: number[];
  latesPerHalfDay: number; pfRate: number; pfCap: number;
}
export async function hrConfig(): Promise<HrConfig> {
  const s = await Settings.allSettings();
  const num = (k: string, d: number) => (Number.isFinite(Number(s[k])) && s[k] !== '' && s[k] !== undefined ? Number(s[k]) : d);
  return {
    workStart: /^\d{2}:\d{2}$/.test(s.hr_work_start ?? '') ? s.hr_work_start : '09:30',
    workEnd: /^\d{2}:\d{2}$/.test(s.hr_work_end ?? '') ? s.hr_work_end : '18:30',
    grace: num('hr_grace_minutes', 15),
    fullDayMinutes: num('hr_full_day_hours', 8) * 60,
    halfDayMinutes: num('hr_half_day_hours', 4) * 60,
    weeklyOff: String(s.hr_weekly_off ?? '0').split(',').map((x) => Number(x.trim())).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6),
    latesPerHalfDay: num('hr_lates_per_half_day', 3),
    pfRate: num('hr_pf_rate', 12),
    pfCap: num('hr_pf_wage_cap', 15000),
  };
}

export async function holidaysBetween(from: string, to: string): Promise<Map<string, string>> {
  const rows = await all('SELECT holiday_date, name FROM holidays WHERE holiday_date BETWEEN :f AND :t', { f: from, t: to });
  return new Map(rows.map((r) => [String(r.holiday_date), String(r.name)]));
}

/** Working days (not weekly off, not a holiday) in a range. */
export async function workingDays(from: string, to: string, cfg?: HrConfig, holidays?: Map<string, string>): Promise<string[]> {
  const c = cfg ?? (await hrConfig());
  const h = holidays ?? (await holidaysBetween(from, to));
  return datesBetween(from, to).filter((d) => !c.weeklyOff.includes(weekday(d)) && !h.has(d));
}

// ------------------------------------------------------------------ attendance rules
/** Status, late minutes and worked minutes from check-in / check-out. */
export function evaluate(checkIn: string | null, checkOut: string | null, cfg: HrConfig, day?: string) {
  if (!checkIn) return { status: checkOut ? 'incomplete' : 'absent', late_minutes: 0, work_minutes: null as number | null };
  const startLate = timePart(checkIn) - minutesOf(cfg.workStart);
  const late_minutes = startLate > cfg.grace ? startLate : 0;
  if (!checkOut) return { status: 'incomplete', late_minutes, work_minutes: null as number | null };
  const work_minutes = Math.max(0, Math.round((Date.parse(checkOut.replace(' ', 'T') + 'Z') - Date.parse(checkIn.replace(' ', 'T') + 'Z')) / 60000));
  const status = work_minutes >= cfg.fullDayMinutes ? 'present' : work_minutes >= cfg.halfDayMinutes ? 'half_day' : 'absent';
  void day;
  return { status, late_minutes, work_minutes };
}

/** Attendance and leave can't change in a month whose payroll is approved or paid. */
export async function assertMonthOpen(date: string, what = 'attendance or leave'): Promise<void> {
  const run = await one(`SELECT status FROM payroll_runs WHERE period_month = :m`, { m: `${String(date).slice(0, 7)}-01` });
  if (run && run.status !== 'draft') throw new HttpError(422, `Payroll For ${monthLabel(String(date).slice(0, 7))} Is ${run.status}. Reopen it in Payroll before changing ${what} In That Month.`, {}, 'payroll_locked');
}

export async function employeeForUser(userId: number): Promise<Row | null> {
  return one(`SELECT e.*, d.name AS department_name, m.name AS manager_name, m.user_id AS manager_user_id FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN employees m ON m.id = e.manager_id
      WHERE e.user_id = :u AND e.deleted_at IS NULL`, { u: userId });
}

export const employedOn = (e: Row, d: string) => String(e.joining_date) <= d && (!e.exit_date || String(e.exit_date) >= d);

// ------------------------------------------------------------------ month summary
export interface DayCell { date: string; code: string; check_in?: string | null; check_out?: string | null; late_minutes?: number; work_minutes?: number | null; leave?: string | null; leave_days?: number; holiday?: string | null }
export interface MonthSummary {
  employee_id: number; employed_days: number; present: number; half_days: number; absent: number; incomplete: number; paid_leave: number; unpaid_leave: number;
  off: number; future: number; late_count: number; late_minutes: number; work_minutes: number; days: DayCell[];
}

/**
 * Day-by-day attendance for a month. Codes: present, half_day, absent, incomplete (missing check-out, or check-in),
 * in (checked in today), leave, weekly_off, holiday, future, na (not employed).
 * Half a day of leave + a check-in counts the other half as present; without a check-in it is absent.
 */
export async function monthSummaries(ym: string, employeeIds?: number[]): Promise<Map<number, MonthSummary>> {
  const { from, to } = monthBounds(ym);
  const cfg = await hrConfig();
  const holidays = await holidaysBetween(from, to);
  const today = todayIst();
  if (employeeIds && !employeeIds.length) return new Map();
  const [inSql, inParams] = employeeIds ? inClause('emp', employeeIds) : ['', {}];
  const emps = await all(`SELECT e.id, e.joining_date, e.exit_date FROM employees e WHERE e.deleted_at IS NULL AND e.joining_date <= :t AND (e.exit_date IS NULL OR e.exit_date >= :f) ${employeeIds ? `AND e.id IN ${inSql}` : ''}`,
    { f: from, t: to, ...inParams });
  const rows = await all(`SELECT a.*, lt.is_paid, lt.code AS leave_code FROM attendance a LEFT JOIN leave_requests lr ON lr.id = a.leave_id LEFT JOIN leave_types lt ON lt.id = lr.leave_type_id
      WHERE a.work_date BETWEEN :f AND :t ${employeeIds ? `AND a.employee_id IN ${inSql}` : ''}`, { f: from, t: to, ...inParams });
  const byKey = new Map(rows.map((r) => [`${r.employee_id}|${r.work_date}`, r]));
  const out = new Map<number, MonthSummary>();
  for (const e of emps) {
    const s: MonthSummary = { employee_id: Number(e.id), employed_days: 0, present: 0, half_days: 0, absent: 0, incomplete: 0, paid_leave: 0, unpaid_leave: 0, off: 0, future: 0, late_count: 0, late_minutes: 0, work_minutes: 0, days: [] };
    for (const d of datesBetween(from, to)) {
      if (!employedOn(e, d)) {
        s.days.push({ date: d, code: 'na' });
        continue;
      }
      s.employed_days++;
      const a = byKey.get(`${e.id}|${d}`);
      const offDay = cfg.weeklyOff.includes(weekday(d)) ? 'weekly_off' : holidays.has(d) ? 'holiday' : null;
      const cell: DayCell = { date: d, code: 'absent', holiday: holidays.get(d) ?? null };
      if (a) {
        Object.assign(cell, { check_in: a.check_in, check_out: a.check_out, late_minutes: Number(a.late_minutes), work_minutes: a.work_minutes === null ? null : Number(a.work_minutes) });
        s.work_minutes += Number(a.work_minutes ?? 0);
        if (Number(a.late_minutes) > 0 && a.check_in) {
          s.late_count++;
          s.late_minutes += Number(a.late_minutes);
        }
      }
      if (a?.status === 'on_leave') {
        const days = Number(a.leave_days) || 1;
        cell.code = 'leave';
        cell.leave = a.leave_code;
        cell.leave_days = days;
        if (Number(a.is_paid)) s.paid_leave += days;
        else s.unpaid_leave += days;
        if (days < 1) {
          if (a.check_in) s.present += 1 - days;
          else if (d <= today) s.absent += 1 - days;
          else s.future += 1 - days;
        }
      } else if (offDay && !(a && a.check_in)) {
        cell.code = offDay;
        s.off++;
      } else if (a) {
        if (a.status === 'incomplete') {
          cell.code = d === today ? 'in' : 'incomplete';
          if (d === today) s.present++;
          else s.incomplete++;
        } else {
          cell.code = a.status;
          if (a.status === 'present') s.present++;
          else if (a.status === 'half_day') {
            s.present += 0.5;
            s.absent += 0.5;
            s.half_days++;
          } else s.absent++;
        }
      } else if (d > today || (d === today)) {
        cell.code = 'future';
        s.future++;
      } else {
        s.absent++;
      }
      s.days.push(cell);
    }
    out.set(Number(e.id), s);
  }
  return out;
}

// ------------------------------------------------------------------ leave
export interface LeaveType { id: number; code: string; name: string; is_paid: boolean; monthly_credit: number; carry_forward: boolean }
export async function leaveTypes(activeOnly = true): Promise<LeaveType[]> {
  return (await all(`SELECT * FROM leave_types ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY is_paid DESC, id`)).map((t) => ({
    id: Number(t.id), code: t.code, name: t.name, is_paid: !!Number(t.is_paid), monthly_credit: Number(t.monthly_credit), carry_forward: !!Number(t.carry_forward),
  }));
}

/** Leave days (working days only; half day = 0.5) per month 'YYYY-MM'. */
export async function leaveDaysByMonth(from: string, to: string, halfDay: boolean): Promise<Map<string, number>> {
  const days = await workingDays(from, to);
  const out = new Map<string, number>();
  if (halfDay) {
    if (days.length) out.set(days[0].slice(0, 7), 0.5);
    return out;
  }
  for (const d of days) out.set(d.slice(0, 7), (out.get(d.slice(0, 7)) ?? 0) + 1);
  return out;
}

/** `available` is what can still be taken for that month (also for past months, e.g. a late application); `lapsed` is unused credit of a finished month. */
export interface MonthBalance { month: string; credited: number; used: number; pending: number; available: number; lapsed: number }

/**
 * Balance of one credited leave type for a year, month by month. Credits are earned for every month the employee is
 * employed in. Without carry-forward each month's credit can only be used in that month and the rest lapses at month end;
 * with carry-forward it accumulates within the calendar year. Approved and pending requests both count as used.
 */
export async function leaveBalance(employee: Row, type: LeaveType, year: number, excludeRequestId?: number): Promise<MonthBalance[]> {
  const reqs = await all(`SELECT id, from_date, to_date, half_day, status FROM leave_requests WHERE employee_id = :e AND leave_type_id = :t AND status IN ('pending','approved')
      AND to_date >= :f AND from_date <= :to ${excludeRequestId ? 'AND id <> :x' : ''}`, { e: employee.id, t: type.id, f: `${year}-01-01`, to: `${year}-12-31`, x: excludeRequestId ?? 0 });
  const used = new Map<string, number>();
  const pending = new Map<string, number>();
  for (const r of reqs) {
    for (const [m, n] of await leaveDaysByMonth(String(r.from_date), String(r.to_date), !!Number(r.half_day))) {
      if (!m.startsWith(String(year))) continue;
      used.set(m, (used.get(m) ?? 0) + n);
      if (r.status === 'pending') pending.set(m, (pending.get(m) ?? 0) + n);
    }
  }
  const thisMonth = todayIst().slice(0, 7);
  const out: MonthBalance[] = [];
  let carry = 0;
  for (let i = 1; i <= 12; i++) {
    const m = `${year}-${String(i).padStart(2, '0')}`;
    const { from, to } = monthBounds(m);
    const employed = String(employee.joining_date) <= to && (!employee.exit_date || String(employee.exit_date) >= from);
    const credited = employed ? type.monthly_credit : 0;
    const u = used.get(m) ?? 0;
    const pool = (type.carry_forward ? carry : 0) + credited;
    const available = Math.max(0, r2(pool - u));
    const lapsed = !type.carry_forward && m < thisMonth ? available : 0;
    carry = type.carry_forward ? available : 0;
    out.push({ month: m, credited, used: u, pending: pending.get(m) ?? 0, available, lapsed });
  }
  return out;
}
