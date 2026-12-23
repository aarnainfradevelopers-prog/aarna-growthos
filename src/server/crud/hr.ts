import { one, value } from '../core/db.js';
import { todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import { assertMonthOpen, evaluate, hrConfig } from '../services/hr.js';
import * as Settings from '../services/settings.js';
import { requireRef, type Resource } from './engine.js';

/** Employee & payroll resources (list / search / filters / export / CRUD through the engine). */
const inList = (v: readonly string[]) => `in:${v.join(',')}`;
const label = (s: string | null | undefined) => (s ? s.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : '');
export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'contract', 'intern'] as const;
export const EMPLOYEE_STATUS = ['active', 'on_notice', 'exited'] as const;
export const ATTENDANCE_STATUS = ['present', 'half_day', 'absent', 'on_leave', 'incomplete'] as const;
const SALARY_FIELDS = ['pan_no', 'uan_no', 'bank_name', 'bank_account_no', 'bank_ifsc'];

export const departments: Resource = {
  name: 'departments', table: 'departments', label: 'Department',
  perms: { view: 'employees.view', create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage' },
  select: `SELECT t.*, (SELECT COUNT(*) FROM employees e WHERE e.department_id = t.id AND e.deleted_at IS NULL AND e.status <> 'exited') AS employees FROM departments t`,
  fields: { name: 'string:80', description: 'string:255', is_active: 'bool' },
  required: ['name'],
  search: ['t.name'],
  sorts: { name: 't.name ASC', size: 'employees DESC' },
  defaultSort: 't.name ASC',
  numbers: ['employees'],
  title: (r) => String(r.name ?? ''),
  createdBy: false,
  lookup: { label: 't.name' },
  unique: { uq_departments_name: ['name', 'A Department With This Name Already Exists.'] },
  guardDelete: async (r) => (Number(r.employees) > 0 ? 'Move The Employees In This Department First.' : null),
  exportCols: [['Department', (r) => r.name], ['Employees', (r) => Number(r.employees)], ['Description', (r) => r.description]],
};

async function nextEmployeeCode(): Promise<string> {
  const prefix = (await Settings.setting('employee_prefix', 'EMP-')).trim() || 'EMP-';
  const last = await value<string>(`SELECT employee_code FROM employees WHERE employee_code LIKE :p ORDER BY length(employee_code) DESC, employee_code DESC LIMIT 1`, { p: `${prefix}%` });
  const n = last ? Number(String(last).slice(prefix.length)) || 0 : 0;
  return `${prefix}${String(n + 1).padStart(4, '0')}`;
}

export const employees: Resource = {
  name: 'employees', table: 'employees', label: 'Employee',
  perms: { view: 'employees.view', create: 'employees.manage', edit: 'employees.manage', delete: 'employees.manage' },
  select: `SELECT t.*, d.name AS department_name, m.name AS manager_name, u.email AS user_email, r.name AS user_role,
      (SELECT COUNT(*) FROM payroll_items pi WHERE pi.employee_id = t.id) AS payslips
    FROM employees t LEFT JOIN departments d ON d.id = t.department_id LEFT JOIN employees m ON m.id = t.manager_id
    LEFT JOIN users u ON u.id = t.user_id LEFT JOIN roles r ON r.id = u.role_id`,
  fields: {
    name: 'string:120', email: 'email', phone: 'phone', gender: inList(['female', 'male', 'other']), date_of_birth: 'date', department_id: 'int', designation: 'string:80',
    manager_id: 'int', employment_type: inList(EMPLOYMENT_TYPES), joining_date: 'date', exit_date: 'date', status: inList(EMPLOYEE_STATUS), work_location: 'string:120',
    address: 'string:255', emergency_contact: 'string:160', user_id: 'int', notes: 'text:3000',
    pan_no: 'string:10', uan_no: 'string:12', bank_name: 'string:80', bank_account_no: 'string:30', bank_ifsc: 'string:11',
  },
  required: ['name', 'joining_date'],
  search: ['t.name', 't.employee_code', 't.email', 't.phone', 't.designation'],
  filters: {
    department: { col: 't.department_id', kind: 'int' }, status: { col: 't.status', kind: 'enum', values: EMPLOYEE_STATUS },
    type: { col: 't.employment_type', kind: 'enum', values: EMPLOYMENT_TYPES }, manager: { col: 't.manager_id', kind: 'int' },
    login: { col: 't.user_id', kind: 'sql', sql: (v) => (v === 'yes' ? ['t.user_id IS NOT NULL', {}] : v === 'no' ? ['t.user_id IS NULL', {}] : null) },
    joined: { col: 't.joining_date', kind: 'range' },
  },
  sorts: { name: 't.name ASC', code: 't.employee_code ASC', joined: 't.joining_date DESC', department: 'd.name ASC NULLS LAST, t.name' },
  defaultSort: 't.name ASC',
  numbers: ['payslips'],
  title: (r) => `${r.employee_code ?? ''} ${r.name ?? ''}`.trim(),
  lookup: { label: `t.name || ' · ' || t.employee_code`, sub: 't.designation', where: "t.status <> 'exited'" },
  unique: { uq_employees_user: ['user_id', 'This Login Is Already Linked To Another Employee.'], uq_employees_code: ['name', 'Employee ID Clash — Try Again.'] },
  restricted: { view: 'payroll.view', edit: 'payroll.manage', fields: SALARY_FIELDS },
  prepare: async (d, ctx) => {
    if (d.department_id) await requireRef('department_id', 'departments', d.department_id, 'department');
    if (d.manager_id) {
      if (ctx.before && Number(d.manager_id) === Number(ctx.before.id)) throw HttpError.validation({ manager_id: 'An Employee Can’t Report To Themselves.' });
      await requireRef('manager_id', 'employees', d.manager_id, 'employee');
    }
    if (d.user_id && !(await value('SELECT 1 FROM users WHERE id = :id AND deleted_at IS NULL', { id: d.user_id }))) throw HttpError.validation({ user_id: 'Choose An Existing Login.' });
    if (d.pan_no) {
      d.pan_no = String(d.pan_no).toUpperCase();
      if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(d.pan_no)) throw HttpError.validation({ pan_no: 'Enter A Valid PAN, Like ABCDE1234F.' });
    }
    if (d.bank_ifsc) {
      d.bank_ifsc = String(d.bank_ifsc).toUpperCase();
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(d.bank_ifsc)) throw HttpError.validation({ bank_ifsc: 'Enter A Valid IFSC, Like HDFC0001234.' });
    }
    if (d.bank_account_no && !/^\d{6,20}$/.test(String(d.bank_account_no))) throw HttpError.validation({ bank_account_no: 'Account Numbers Have 6 To 20 Digits.' });
    if (d.uan_no && !/^\d{12}$/.test(String(d.uan_no))) throw HttpError.validation({ uan_no: 'A UAN Has 12 Digits.' });
    const join = d.joining_date ?? ctx.before?.joining_date;
    const exit = 'exit_date' in d ? d.exit_date : ctx.before?.exit_date;
    if (exit && join && String(exit) < String(join)) throw HttpError.validation({ exit_date: 'The Exit Date Can’t Be Before The Joining Date.' });
    if (exit && !d.status && (!ctx.before || ctx.before.status === 'active')) d.status = String(exit) <= todayIst() ? 'exited' : 'on_notice';
    if (!ctx.before) d.employee_code = await nextEmployeeCode();
    return d;
  },
  guardDelete: async (r) => (Number(r.payslips) > 0 ? 'This Employee Has Payroll History. Set An Exit Date Instead Of Deleting.' : null),
  exportCols: [
    ['Employee ID', (r) => r.employee_code], ['Name', (r) => r.name], ['Department', (r) => r.department_name], ['Designation', (r) => r.designation],
    ['Type', (r) => label(r.employment_type)], ['Joined', (r) => r.joining_date], ['Exit', (r) => r.exit_date], ['Status', (r) => label(r.status)],
    ['Reports To', (r) => r.manager_name], ['Email', (r) => r.email], ['Phone', (r) => r.phone], ['Login', (r) => r.user_email], ['Location', (r) => r.work_location],
  ],
};

export const holidays: Resource = {
  name: 'holidays', table: 'holidays', label: 'Holiday',
  perms: { view: null, create: 'attendance.manage', edit: 'attendance.manage', delete: 'attendance.manage' },
  select: 'SELECT t.* FROM holidays t',
  softDelete: false, createdBy: false,
  fields: { holiday_date: 'date', name: 'string:120' },
  required: ['holiday_date', 'name'],
  search: ['t.name'],
  filters: { year: { col: 't.holiday_date', kind: 'sql', sql: (v) => (/^\d{4}$/.test(v) ? ["to_char(t.holiday_date, 'YYYY') = :__x_y", { __x_y: v }] : null) } },
  sorts: { date: 't.holiday_date ASC', latest: 't.holiday_date DESC' },
  defaultSort: 't.holiday_date ASC',
  title: (r) => `${r.name ?? ''} (${r.holiday_date ?? ''})`,
  unique: { uq_holidays_date: ['holiday_date', 'There Is Already A Holiday On This Date.'] },
  prepare: async (d, ctx) => {
    const date = d.holiday_date ?? ctx.before?.holiday_date;
    if (date) await assertMonthOpen(String(date), 'holidays');
    if (ctx.before && d.holiday_date) await assertMonthOpen(String(ctx.before.holiday_date), 'holidays');
    return d;
  },
  guardDelete: async (r) => {
    await assertMonthOpen(String(r.holiday_date), 'holidays');
    return null;
  },
  exportCols: [['Date', (r) => r.holiday_date], ['Holiday', (r) => r.name]],
};

const money = 'money';
export const salaryStructures: Resource = {
  name: 'salary-structures', table: 'salary_structures', label: 'Salary Structure',
  perms: { view: 'payroll.view', create: 'payroll.manage', edit: 'payroll.manage', delete: 'payroll.manage', export: 'payroll.view' },
  select: `SELECT t.*, e.name AS employee_name, e.employee_code, d.name AS department_name,
      (t.basic + t.hra + t.conveyance + t.special_allowance + t.other_allowance) AS monthly_gross,
      (SELECT COUNT(*) FROM payroll_items pi JOIN payroll_runs pr ON pr.id = pi.run_id WHERE pi.structure_id = t.id AND pr.status <> 'draft') AS used_in_payroll,
      NOT EXISTS (SELECT 1 FROM salary_structures s2 WHERE s2.employee_id = t.employee_id AND s2.deleted_at IS NULL AND s2.effective_from > t.effective_from AND s2.effective_from <= ist_today()) AND t.effective_from <= ist_today() AS is_current
    FROM salary_structures t JOIN employees e ON e.id = t.employee_id LEFT JOIN departments d ON d.id = e.department_id`,
  where: ['e.deleted_at IS NULL'],
  fields: {
    employee_id: 'int', effective_from: 'date', basic: money, hra: money, conveyance: money, special_allowance: money, other_allowance: money,
    pf_applicable: 'bool', professional_tax: money, tds: money, other_deduction: money, notes: 'string:255',
  },
  required: ['employee_id', 'effective_from', 'basic'],
  search: ['e.name', 'e.employee_code'],
  filters: {
    employee: { col: 't.employee_id', kind: 'int' }, department: { col: 'e.department_id', kind: 'int' },
    current: { col: 't.id', kind: 'sql', sql: (v) => (v === '1' ? ['NOT EXISTS (SELECT 1 FROM salary_structures s2 WHERE s2.employee_id = t.employee_id AND s2.deleted_at IS NULL AND s2.effective_from > t.effective_from AND s2.effective_from <= ist_today()) AND t.effective_from <= ist_today()', {}] : null) },
  },
  sorts: { employee: 'e.name ASC, t.effective_from DESC', latest: 't.effective_from DESC', gross: 'monthly_gross DESC' },
  defaultSort: 'e.name ASC, t.effective_from DESC',
  numbers: ['basic', 'hra', 'conveyance', 'special_allowance', 'other_allowance', 'professional_tax', 'tds', 'other_deduction', 'monthly_gross', 'used_in_payroll'],
  title: (r) => `${r.employee_name ?? `employee #${r.employee_id}`} from ${r.effective_from ?? ''}`,
  maskAudit: true,
  unique: { uq_salary_structures: ['effective_from', 'This Employee Already Has A Salary Structure Starting On This Date.'] },
  prepare: async (d, ctx) => {
    if (d.employee_id) await requireRef('employee_id', 'employees', d.employee_id, 'employee');
    if (ctx.before && Number(ctx.before.used_in_payroll) > 0) throw new HttpError(422, 'This Structure Was Used In An Approved Payroll. Add A New Structure With A Later Start Date Instead.', {}, 'in_use');
    if (ctx.before && d.employee_id && Number(d.employee_id) !== Number(ctx.before.employee_id)) throw HttpError.validation({ employee_id: 'A Structure Can’t Move To Another Employee.' });
    return d;
  },
  guardDelete: async (r) => (Number(r.used_in_payroll) > 0 ? 'This Structure Was Used In An Approved Payroll And Is Kept For The Record.' : null),
  exportCols: [
    ['Employee ID', (r) => r.employee_code], ['Employee', (r) => r.employee_name], ['Effective From', (r) => r.effective_from], ['Basic', (r) => Number(r.basic)], ['HRA', (r) => Number(r.hra)],
    ['Conveyance', (r) => Number(r.conveyance)], ['Special Allowance', (r) => Number(r.special_allowance)], ['Other Allowance', (r) => Number(r.other_allowance)],
    ['Monthly Gross', (r) => Number(r.monthly_gross)], ['PF', (r) => (Number(r.pf_applicable) ? 'Yes' : 'No')], ['Professional Tax', (r) => Number(r.professional_tax)],
    ['TDS', (r) => Number(r.tds)], ['Other Deduction', (r) => Number(r.other_deduction)],
  ],
};

/** Manual attendance entries and corrections by managers (self check-in/out is in controllers/attendance.ts). */
export const attendance: Resource = {
  name: 'attendance', table: 'attendance', label: 'Attendance Entry',
  perms: { view: 'attendance.view_all', create: 'attendance.manage', edit: 'attendance.manage', delete: 'attendance.manage', export: 'attendance.view_all' },
  select: `SELECT t.*, e.name AS employee_name, e.employee_code, d.name AS department_name, lt.name AS leave_name, ub.name AS updated_by_name
    FROM attendance t JOIN employees e ON e.id = t.employee_id LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN leave_requests lr ON lr.id = t.leave_id LEFT JOIN leave_types lt ON lt.id = lr.leave_type_id LEFT JOIN users ub ON ub.id = t.updated_by`,
  where: ['e.deleted_at IS NULL'],
  softDelete: false, createdBy: false,
  fields: { employee_id: 'int', work_date: 'date', check_in: 'datetime', check_out: 'datetime', status: inList(['present', 'half_day', 'absent']), note: 'string:255' },
  required: ['employee_id', 'work_date'],
  search: ['e.name', 'e.employee_code', 't.note'],
  filters: {
    employee: { col: 't.employee_id', kind: 'int' }, department: { col: 'e.department_id', kind: 'int' }, status: { col: 't.status', kind: 'enum', values: ATTENDANCE_STATUS },
    late: { col: 't.late_minutes', kind: 'sql', sql: (v) => (v === '1' ? ['t.late_minutes > 0', {}] : null) },
    dated: { col: 't.work_date', kind: 'range' },
    day: { col: 't.work_date', kind: 'sql', sql: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? ['t.work_date = :__x_d', { __x_d: v }] : null) },
  },
  sorts: { latest: 't.work_date DESC, e.name', oldest: 't.work_date ASC, e.name', employee: 'e.name, t.work_date DESC', late: 't.late_minutes DESC, t.work_date DESC' },
  defaultSort: 't.work_date DESC, e.name',
  numbers: ['late_minutes', 'work_minutes', 'leave_days'],
  title: (r) => `${r.employee_name ?? `employee #${r.employee_id}`} on ${r.work_date ?? ''}`,
  unique: { uq_attendance_day: ['work_date', 'This Employee Already Has Attendance For This Date. Edit That Entry Instead.'] },
  prepare: async (d, ctx) => {
    if (ctx.before?.source === 'leave') throw new HttpError(422, 'This Day Comes From An Approved Leave. Cancel The Leave To Change It.', {}, 'leave');
    const employeeId = d.employee_id ?? ctx.before?.employee_id;
    const date = String(d.work_date ?? ctx.before?.work_date);
    const e = await one('SELECT joining_date, exit_date FROM employees WHERE id = :id AND deleted_at IS NULL', { id: employeeId });
    if (!e) throw HttpError.validation({ employee_id: 'Choose An Existing Employee.' });
    if (date < String(e.joining_date) || (e.exit_date && date > String(e.exit_date))) throw HttpError.validation({ work_date: 'The Employee Wasn’t Employed On This Date.' });
    if (date > todayIst()) throw HttpError.validation({ work_date: 'Attendance Can’t Be Recorded For A Future Date.' });
    await assertMonthOpen(date);
    if (ctx.before && d.work_date && String(d.work_date) !== String(ctx.before.work_date)) await assertMonthOpen(String(ctx.before.work_date));
    const checkIn = 'check_in' in d ? d.check_in : ctx.before?.check_in ?? null;
    const checkOut = 'check_out' in d ? d.check_out : ctx.before?.check_out ?? null;
    if (checkIn && String(checkIn).slice(0, 10) !== date) throw HttpError.validation({ check_in: 'Check-In Must Be On The Attendance Date.' });
    if (checkOut && checkIn && String(checkOut) < String(checkIn)) throw HttpError.validation({ check_out: 'Check-Out Must Be After Check-In.' });
    if (checkOut && String(checkOut).slice(0, 10) > String(addOne(date))) throw HttpError.validation({ check_out: 'Check-Out Must Be On The Same Or The Next Day.' });
    const ev = evaluate(checkIn, checkOut, await hrConfig());
    const explicit = 'status' in d && d.status ? d.status : null;
    Object.assign(d, { late_minutes: ev.late_minutes, work_minutes: ev.work_minutes, status: explicit ?? (checkIn || checkOut ? ev.status : 'absent'), source: 'manual', updated_by: ctx.user.id, leave_id: null, leave_days: 0 });
    return d;
  },
  guardDelete: async (r) => {
    if (r.source === 'leave') return 'This Day Comes From An Approved Leave. Cancel The Leave Instead.';
    await assertMonthOpen(String(r.work_date));
    return null;
  },
  exportCols: [
    ['Date', (r) => r.work_date], ['Employee ID', (r) => r.employee_code], ['Employee', (r) => r.employee_name], ['Department', (r) => r.department_name],
    ['Check-In', (r) => (r.check_in ? String(r.check_in).slice(11, 16) : '')], ['Check-Out', (r) => (r.check_out ? String(r.check_out).slice(11, 16) : '')],
    ['Hours', (r) => (r.work_minutes === null ? '' : Math.round((Number(r.work_minutes) / 60) * 100) / 100)], ['Late (min)', (r) => Number(r.late_minutes)],
    ['Status', (r) => label(r.status)], ['Leave', (r) => r.leave_name], ['Source', (r) => label(r.source)], ['Note', (r) => r.note],
  ],
};
const addOne = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export const leaveTypesResource: Resource = {
  name: 'leave-types', table: 'leave_types', label: 'Leave Type',
  perms: { view: null, create: 'hr.settings', edit: 'hr.settings', delete: 'hr.settings' },
  select: `SELECT t.*, (SELECT COUNT(*) FROM leave_requests r WHERE r.leave_type_id = t.id) AS requests FROM leave_types t`,
  softDelete: false, createdBy: false,
  fields: { code: 'string:10', name: 'string:60', is_paid: 'bool', monthly_credit: 'money', carry_forward: 'bool', is_active: 'bool' },
  required: ['code', 'name'],
  search: ['t.name', 't.code'],
  sorts: { order: 't.is_paid DESC, t.id' }, defaultSort: 't.is_paid DESC, t.id',
  numbers: ['monthly_credit', 'requests'],
  title: (r) => String(r.name ?? ''),
  unique: { leave_types_code_key: ['code', 'This Code Is Already Used.'] },
  prepare: (d) => {
    if (d.code) d.code = String(d.code).toUpperCase();
    if (d.monthly_credit !== undefined && d.monthly_credit !== null && Number(d.monthly_credit) > 5) throw HttpError.validation({ monthly_credit: 'Credit At Most 5 Days A Month.' });
    return d;
  },
  guardDelete: async (r) => (Number(r.requests) > 0 ? 'Leave Has Been Applied With This Type; Deactivate It Instead.' : null),
  exportCols: [['Code', (r) => r.code], ['Leave Type', (r) => r.name], ['Paid', (r) => (Number(r.is_paid) ? 'Yes' : 'No')], ['Credit / Month', (r) => Number(r.monthly_credit)], ['Carry Forward', (r) => (Number(r.carry_forward) ? 'Yes' : 'No')]],
};

export const HR_RESOURCES = [departments, employees, holidays, salaryStructures, attendance, leaveTypesResource];
