// End-to-end API test against a real, EMPTY PostgreSQL database.
//   TEST_DATABASE_URL=postgresql://user@localhost:5432/crm_test npm test
// The database is set up from database/aarna_crm.sql, then every CRM module is exercised through the HTTP API:
// sign-in, permissions, CRUD with search/filters, pipeline moves, quotations, bookings → payments → ledger, reports.
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.env.AARNA_DIST || path.join(root, 'dist-server');
const url = process.env.TEST_DATABASE_URL;
if (!url) {
  console.log('Set TEST_DATABASE_URL to an empty PostgreSQL database to run the integration tests.');
  process.exit(0);
}
Object.assign(process.env, { STORAGE_DIR: path.join((await import('node:os')).tmpdir(), `aarna-test-storage-${process.pid}`), DATABASE_URL: url, DATABASE_SSL: process.env.DATABASE_SSL || 'disable', SESSION_COOKIE_SECURE: 'false', NODE_ENV: 'test', AARNA_ROOT: root });

execFileSync(process.execPath, [path.join(dist, 'bin', 'setup-db.js')], { stdio: 'inherit', env: process.env });

const require = createRequire(import.meta.url);
const db = require(path.join(dist, 'core', 'db.js'));
const { hashPassword } = require(path.join(dist, 'core', 'password.js'));
const { handle } = require(path.join(dist, 'app.js'));

const server = http.createServer((req, res) => handle(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let passed = 0;
const step = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n`, e);
    process.exitCode = 1;
    throw e;
  }
};

function client() {
  let cookie = '';
  let csrf = '';
  const call = async (method, p, body) => {
    const res = await fetch(base + '/api' + p, {
      method,
      headers: { 'content-type': 'application/json', origin: base, cookie, ...(csrf ? { 'x-csrf-token': csrf } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data };
  };
  return {
    async login(email, password) {
      const r = await call('POST', '/admin/auth/login', { email, password });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      csrf = r.data.csrf;
      return r.data;
    },
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b ?? {}),
    patch: (p, b) => call('PATCH', p, b),
    put: (p, b) => call('PUT', p, b),
    cookie: () => cookie,
    csrf: () => csrf,
    del: (p) => call('DELETE', p),
  };
}
const ok = (r, code = 200) => {
  assert.equal(r.status, code, `expected ${code}, got ${r.status}: ${JSON.stringify(r.data)}`);
  return r.data;
};

const PASS = 'Correct-Horse-42-battery';
const roleId = async (slug) => Number(await db.value('SELECT id FROM roles WHERE slug = :s', { s: slug }));
await db.insert('users', { name: 'Owner', email: 'owner@test.local', role_id: await roleId('super_admin'), password_hash: await hashPassword(PASS) });

const admin = client();
const ids = {};
try {
  await step('health and sign-in', async () => {
    const health = await admin.get('/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.database, 'connected');
    assert.equal(health.data.schema, 'crm-10', 'the database comes from database/aarna_crm.sql');
    assert.equal((await admin.get('/admin/leads')).status, 401);
    const me = await admin.login('owner@test.local', PASS);
    assert.equal(me.user.role, 'super_admin');
    assert.ok(me.user.permissions.includes('audit.view'));
  });

  await step('starts empty: no website data, only starting configuration', async () => {
    for (const m of ['leads', 'customers', 'projects', 'properties', 'bookings', 'tasks', 'visits', 'quotations', 'ledger']) {
      assert.equal(ok(await admin.get(`/admin/${m}`)).total, 0, m);
    }
    const opts = ok(await admin.get('/admin/options'));
    assert.equal(opts.stages.length, 8);
    assert.ok(opts.sources.length > 5);
  });

  await step('team management and users', async () => {
    ids.team = ok(await admin.post('/admin/teams', { name: 'North Sales' })).id;
    ids.exec = ok(await admin.post('/admin/users', { name: 'Ravi Exec', email: 'ravi@test.local', password: PASS, role_id: await roleId('sales_executive'), team_id: ids.team })).id;
    ids.acct = ok(await admin.post('/admin/users', { name: 'Asha Accounts', email: 'asha@test.local', password: PASS, role_id: await roleId('accountant') })).id;
    const users = ok(await admin.get('/admin/users?q=ravi'));
    assert.equal(users.total, 1);
    assert.equal(users.items[0].team_name, 'North Sales');
    assert.equal((await admin.post('/admin/users', { name: 'Dup', email: 'ravi@test.local', password: PASS, role_id: await roleId('admin') })).status, 422);
  });

  await step('property inventory: projects and units', async () => {
    ids.project = ok(await admin.post('/admin/projects', { name: 'Green Meadows', code: 'gm', project_type: 'plotted', city: 'Hyderabad', status: 'active' })).id;
    const u1 = ok(await admin.post('/admin/properties', { project_id: ids.project, unit_no: 'A-101', property_type: 'plot', area: 200, area_unit: 'sqyd', base_price: 4000000 }));
    ids.unit = u1.id;
    assert.equal(u1.item.status, 'available');
    ok(await admin.post('/admin/properties', { project_id: ids.project, unit_no: 'A-102', property_type: 'plot', area: 250, area_unit: 'sqyd', base_price: 5000000 }));
    const dup = await admin.post('/admin/properties', { project_id: ids.project, unit_no: 'a-101', property_type: 'plot' });
    assert.equal(dup.status, 422);
    assert.ok(dup.data.fields.unit_no);
    assert.equal(ok(await admin.get(`/admin/properties?project=${ids.project}&sort=price_desc`)).items[0].unit_no, 'A-102');
    assert.equal(ok(await admin.get('/admin/projects')).items[0].code, 'GM');
    assert.equal((await admin.del(`/admin/projects/${ids.project}`)).status, 422); // still has units
  });

  await step('lead management: create, validate, search, filter, assign', async () => {
    const r = ok(await admin.post('/admin/leads', { name: 'Kiran Rao', phone: '9876543210', email: 'kiran@example.com', project_id: ids.project, budget_min: 3000000, budget_max: 4500000, assigned_to: ids.exec, priority: 'high' }));
    ids.lead = r.id;
    assert.equal(r.item.stage_name, 'New');
    const bad = await admin.post('/admin/leads', { name: 'X', phone: '98765 43210' });
    assert.equal(bad.status, 422); // same phone
    assert.equal((await admin.post('/admin/leads', { name: '', phone: '' })).status, 422);
    ok(await admin.post('/admin/leads', { name: 'Meena', phone: '9123456780' }));
    assert.equal(ok(await admin.get('/admin/leads?q=kiran')).total, 1);
    assert.equal(ok(await admin.get('/admin/leads?priority=high')).total, 1);
    assert.equal(ok(await admin.get(`/admin/leads?assigned=${ids.exec}`)).total, 1);
    const lookup = ok(await admin.get('/admin/leads/lookup?q=mee'));
    assert.equal(lookup.options[0].label, 'Meena');
  });

  await step('role scoping: a sales executive sees only their own leads', async () => {
    const ravi = client();
    await ravi.login('ravi@test.local', PASS);
    const mine = ok(await ravi.get('/admin/leads'));
    assert.equal(mine.total, 1);
    assert.equal(mine.items[0].name, 'Kiran Rao');
    assert.equal((await ravi.get('/admin/users')).status, 403);
    assert.equal((await ravi.get('/admin/audit-logs')).status, 403);
    const other = ok(await admin.get('/admin/leads?q=meena')).items[0].id;
    assert.equal((await ravi.get(`/admin/leads/${other}`)).status, 404);
    assert.equal((await ravi.post('/admin/leads', { name: 'Hand-off', phone: '9000000001', assigned_to: ids.acct })).status, 403);
    const own = ok(await ravi.post('/admin/leads', { name: 'Self lead', phone: '9000000002' }));
    assert.equal(own.item.assigned_to, ids.exec);
    const notes = ok(await ravi.get('/admin/notifications'));
    assert.ok(notes.unread >= 1, 'assignment notification');
    ok(await ravi.post('/admin/notifications/read', { ids: 'all' }));
    assert.equal(ok(await ravi.get('/admin/notifications')).unread, 0);
  });

  await step('lead pipeline: board, stage moves, lost reason, activity', async () => {
    const board = ok(await admin.get('/admin/pipeline'));
    assert.equal(board.stages[0].name, 'New');
    const stages = ok(await admin.get('/admin/options')).stages;
    const qualified = stages.find((s) => s.name === 'Qualified').id;
    const lost = stages.find((s) => s.kind === 'lost').id;
    ok(await admin.post(`/admin/leads/${ids.lead}/stage`, { stage_id: qualified }));
    const meena = ok(await admin.get('/admin/leads?q=meena')).items[0].id;
    assert.equal((await admin.post(`/admin/leads/${meena}/stage`, { stage_id: lost })).status, 422);
    ok(await admin.post(`/admin/leads/${meena}/stage`, { stage_id: lost, lost_reason: 'Budget too low' }));
    ok(await admin.post(`/admin/leads/${ids.lead}/activities`, { type: 'call', body: 'Discussed corner plots.' }));
    const detail = ok(await admin.get(`/admin/leads/${ids.lead}`));
    assert.equal(detail.item.stage_name, 'Qualified');
    assert.ok(detail.activities.some((a) => a.type === 'call'));
    assert.ok(detail.activities.some((a) => a.type === 'stage_change'));
    assert.equal(ok(await admin.get('/admin/leads?kind=lost')).total, 1);
  });

  await step('site visits and tasks & follow-ups', async () => {
    const v = ok(await admin.post('/admin/visits', { lead_id: ids.lead, project_id: ids.project, property_id: ids.unit, scheduled_at: '2030-01-05 11:00', assigned_to: ids.exec }));
    ok(await admin.patch(`/admin/visits/${v.id}`, { status: 'completed', outcome: 'interested', feedback: 'Liked A-101' }));
    assert.equal(ok(await admin.get('/admin/visits?status=completed')).total, 1);
    assert.equal((await admin.post('/admin/visits', { project_id: ids.project, scheduled_at: '2030-01-05 11:00' })).status, 422);
    const t = ok(await admin.post('/admin/tasks', { title: 'Send price sheet', due_at: '2020-01-01 10:00', lead_id: ids.lead, task_type: 'whatsapp', assigned_to: ids.exec }));
    assert.equal(ok(await admin.get('/admin/tasks?due=overdue')).total, 1);
    const done = ok(await admin.patch(`/admin/tasks/${t.id}`, { status: 'done' }));
    assert.ok(done.item.completed_at);
    assert.equal(ok(await admin.get('/admin/tasks?due=overdue')).total, 0);
  });

  await step('customers: convert a lead and manage customers', async () => {
    const c = ok(await admin.post(`/admin/leads/${ids.lead}/convert`));
    ids.customer = c.customer_id;
    assert.equal(c.existing, false);
    assert.equal(ok(await admin.post(`/admin/leads/${ids.lead}/convert`)).existing, true);
    ok(await admin.patch(`/admin/customers/${ids.customer}`, { pan_no: 'abcde1234f', city: 'Hyderabad' }));
    const cust = ok(await admin.get(`/admin/customers/${ids.customer}`));
    assert.equal(cust.item.pan_no, 'ABCDE1234F');
    assert.equal((await admin.patch(`/admin/customers/${ids.customer}`, { pan_no: 'bad' })).status, 422);
  });

  await step('pricing & quotations: components, computed totals, numbering', async () => {
    ok(await admin.post('/admin/pricing-items', { name: 'Corner premium', charge_type: 'fixed', amount: 200000, project_id: ids.project }));
    assert.equal((await admin.post('/admin/pricing-items', { name: 'GST', charge_type: 'percent', amount: 150 })).status, 422);
    const q = ok(await admin.post('/admin/quotations', {
      lead_id: ids.lead, customer_id: ids.customer, property_id: ids.unit, discount: 100000, tax_rate: '5',
      items: [{ description: 'Plot 200 sq yd × 20,000', quantity: 200, unit_price: 20000 }, { description: 'Corner premium', quantity: 1, unit_price: 200000 }],
    }));
    ids.quote = q.id;
    const detail = ok(await admin.get(`/admin/quotations/${q.id}`));
    assert.match(detail.item.quote_no, /^QT-\d{4}-0001$/i);
    assert.equal(detail.item.subtotal, 4200000);
    assert.equal(detail.item.tax_amount, 205000);
    assert.equal(detail.item.total, 4305000);
    assert.equal(detail.items.length, 2);
    ok(await admin.patch(`/admin/quotations/${q.id}`, { status: 'accepted', items: [{ description: 'Plot', quantity: 1, unit_price: 4000000 }], discount: 0 }));
    assert.equal(ok(await admin.get(`/admin/quotations/${q.id}`)).item.total, 4200000);
    assert.equal((await admin.post('/admin/quotations', { lead_id: ids.lead, items: [] })).status, 422);
  });

  await step('sales & bookings: unit, lead stage and payment schedule follow the booking', async () => {
    const b = ok(await admin.post('/admin/bookings', { customer_id: ids.customer, property_id: ids.unit, lead_id: ids.lead, quotation_id: ids.quote, agreement_value: 4200000, booking_date: '2026-10-01' }));
    ids.booking = b.id;
    assert.match(b.item.booking_no, /^BK-\d{4}-0001$/i);
    assert.equal(ok(await admin.get(`/admin/properties/${ids.unit}`)).item.status, 'booked');
    assert.equal(ok(await admin.get(`/admin/leads/${ids.lead}`)).item.stage_kind, 'won');
    assert.equal((await admin.post('/admin/bookings', { customer_id: ids.customer, property_id: ids.unit, agreement_value: 1 })).status, 422);
    const p1 = ok(await admin.post('/admin/payments', { booking_id: b.id, milestone: 'Booking amount', amount: 500000, due_date: '2026-10-01' }));
    ok(await admin.post('/admin/payments', { booking_id: b.id, milestone: 'Registration', amount: 3700000, due_date: '2020-01-01' }));
    ok(await admin.patch(`/admin/payments/${p1.id}`, { status: 'paid', method: 'upi', reference: 'UTR123', paid_on: '2026-10-02' }));
    const bk = ok(await admin.get(`/admin/bookings/${b.id}`));
    assert.equal(bk.item.paid_amount, 500000);
    assert.equal(bk.item.pending_amount, 3700000);
    assert.equal(bk.payments.length, 2);
    assert.equal(ok(await admin.get('/admin/payments?due=overdue')).total, 1);
    assert.equal((await admin.del(`/admin/bookings/${b.id}`)).status, 422); // money received
  });

  await step('accounts: payments post to the ledger; manual entries; category rules', async () => {
    const led = ok(await admin.get('/admin/ledger?type=income'));
    assert.equal(led.total, 1);
    assert.equal(led.items[0].amount, 500000);
    assert.equal((await admin.patch(`/admin/ledger/${led.items[0].id}`, { amount: 1 })).status, 422);
    ok(await admin.post('/admin/ledger', { entry_date: '2026-10-03', entry_type: 'expense', category: 'marketing', amount: 25000, party: 'Ad agency' }));
    assert.equal((await admin.post('/admin/ledger', { entry_date: '2026-10-03', entry_type: 'expense', category: 'customer_payment', amount: 5 })).status, 422);
    const acct = client();
    await acct.login('asha@test.local', PASS);
    assert.equal(ok(await acct.get('/admin/ledger')).total, 2);
    assert.equal((await acct.get('/admin/leads')).status, 403);
  });

  await step('cancelling a booking releases the unit', async () => {
    assert.equal((await admin.patch(`/admin/bookings/${ids.booking}`, { status: 'cancelled' })).status, 422);
    ok(await admin.patch(`/admin/bookings/${ids.booking}`, { status: 'cancelled', cancel_reason: 'Customer withdrew' }));
    assert.equal(ok(await admin.get(`/admin/properties/${ids.unit}`)).item.status, 'available');
  });

  await step('availability: reservations, holds, booking rules, live summary, history and audit', async () => {
    const units = ok(await admin.get(`/admin/properties?project=${ids.project}&sort=unit`)).items;
    const a101 = units.find((u) => u.unit_no === 'A-101').id;
    const a102 = units.find((u) => u.unit_no === 'A-102').id;
    const buyer2 = ok(await admin.post('/admin/customers', { name: 'Second Buyer', phone: '9555512345' })).id;
    // Only managers may change availability; sales executives may not.
    const ravi = client();
    await ravi.login('ravi@test.local', PASS);
    assert.equal((await ravi.post(`/admin/availability/${a102}/status`, { status: 'on_hold', note: 'x' })).status, 403);
    assert.equal((await ravi.post('/admin/availability/bulk', { ids: [a102], status: 'on_hold', note: 'x' })).status, 403);
    assert.equal(ok(await ravi.get('/admin/availability')).summary.total, 2);
    // Status can't be edited through the inventory form.
    assert.equal((await admin.patch(`/admin/properties/${a102}`, { status: 'sold' })).status, 422);
    // Reserve for buyer 2: nobody else can book it; buyer 2 can, and the reservation converts.
    assert.equal((await admin.post(`/admin/availability/${a102}/reserve`, {})).status, 422);
    assert.equal((await admin.post(`/admin/availability/${a102}/reserve`, { customer_id: buyer2, reserved_until: '2020-01-01 10:00' })).status, 422);
    const r = ok(await admin.post(`/admin/availability/${a102}/reserve`, { customer_id: buyer2, note: 'Token cheque received' }));
    assert.equal(r.item.status, 'reserved');
    assert.equal(r.item.reserved_customer_name, 'Second Buyer');
    const blocked = await admin.post('/admin/bookings', { customer_id: ids.customer, property_id: a102, agreement_value: 5000000 });
    assert.equal(blocked.status, 422);
    assert.match(blocked.data.fields.property_id, /reserved for Second Buyer/i);
    const b2 = ok(await admin.post('/admin/bookings', { customer_id: buyer2, property_id: a102, agreement_value: 5000000 }));
    let unit = ok(await admin.get(`/admin/availability/${a102}`));
    assert.equal(unit.item.status, 'booked');
    assert.equal(unit.item.reserved_customer_id, null);
    assert.equal(unit.item.booking_no, b2.item.booking_no);
    // Duplicate booking and manual changes on a booked unit are refused.
    assert.equal((await admin.post('/admin/bookings', { customer_id: buyer2, property_id: a102, agreement_value: 1 })).status, 422);
    assert.equal((await admin.post(`/admin/availability/${a102}/status`, { status: 'available' })).status, 422);
    // Registration marks it sold.
    ok(await admin.patch(`/admin/bookings/${b2.id}`, { status: 'registered' }));
    unit = ok(await admin.get(`/admin/availability/${a102}`));
    assert.equal(unit.item.status, 'sold');
    assert.deepEqual(unit.history.slice(0, 3).map((h) => h.source), ['sale', 'booking', 'reservation']);
    // On hold needs a reason and blocks bookings until a manager makes the unit available again.
    assert.equal((await admin.post(`/admin/availability/${a101}/status`, { status: 'on_hold' })).status, 422);
    ok(await admin.post(`/admin/availability/${a101}/status`, { status: 'on_hold', note: 'Legal check' }));
    assert.match((await admin.post('/admin/bookings', { customer_id: ids.customer, property_id: a101, agreement_value: 1 })).data.fields.property_id, /on hold/i);
    ok(await admin.post(`/admin/availability/${a101}/status`, { status: 'available' }));
    // Expired reservations are released automatically.
    ok(await admin.post(`/admin/availability/${a101}/reserve`, { lead_id: ids.lead, reserved_until: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 16).replace('T', ' ') }));
    await db.run("UPDATE properties SET reserved_until = NOW() - INTERVAL '1 minute' WHERE id = :id", { id: a101 });
    const list = ok(await admin.get(`/admin/availability?project=${ids.project}`));
    assert.equal(list.items.find((u) => u.id === a101).status, 'available');
    assert.deepEqual([list.summary.total, list.summary.available, list.summary.sold, list.summary.reserved], [2, 1, 1, 0]);
    assert.equal(ok(await admin.get(`/admin/availability/${a101}`)).history[0].source, 'expiry');
    // Filters: status, price range, size range; summary ignores the status filter.
    const f = ok(await admin.get('/admin/availability?status=sold&min_price=4500000&min_area=240'));
    assert.deepEqual(f.items.map((u) => u.unit_no), ['A-102']);
    assert.equal(f.summary.total, 1);
    assert.equal(ok(await admin.get('/admin/availability?max_price=100')).items.length, 0);
    // Assign a sales executive; bulk hold skips sold units.
    assert.equal(ok(await admin.post(`/admin/availability/${a101}/assign`, { assigned_to: ids.exec })).item.assigned_name, 'Ravi Exec');
    const bulk = ok(await admin.post('/admin/availability/bulk', { ids: [a101, a102], status: 'on_hold', note: 'Price revision' }));
    assert.equal(bulk.changed, 1);
    assert.deepEqual(bulk.skipped, ['A-102']);
    ok(await admin.post(`/admin/availability/${a101}/status`, { status: 'available' }));
    // Every change is in the audit log.
    assert.ok(ok(await admin.get('/admin/audit-logs?module=availability')).total >= 8);
    const v1 = ok(await admin.get('/admin/availability/version')).version;
    ok(await admin.post(`/admin/availability/${a101}/status`, { status: 'on_hold', note: 'Site work' }));
    assert.notEqual(ok(await admin.get('/admin/availability/version')).version, v1);
    ok(await admin.post(`/admin/availability/${a101}/status`, { status: 'available' }));
  });

  await step('employees, attendance, leave policy, payroll, payslips and salary security', async () => {
    const ist = new Date(Date.now() + 5.5 * 3600e3);
    const today = ist.toISOString().slice(0, 10);
    const pm = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1));
    const month = pm.toISOString().slice(0, 7);
    const days = new Date(Date.UTC(pm.getUTCFullYear(), pm.getUTCMonth() + 1, 0)).getUTCDate();
    const joined = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
    const dates = Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
    const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
    const holiday = dates.find((d) => d.endsWith('-10') && dow(d) !== 0) ?? dates.find((d) => d.endsWith('-11'));
    const wd = dates.filter((d) => dow(d) !== 0 && d !== holiday);
    const later = wd.filter((d) => d >= new Date(Date.parse(`${today}T00:00:00Z`) - 40 * 864e5).toISOString().slice(0, 10));

    // Employees, departments, structure (salary values never reach the audit log).
    const dept = ok(await admin.post('/admin/departments', { name: 'Sales' })).id;
    const empA = ok(await admin.post('/admin/employees', { name: 'Ravi Exec', user_id: ids.exec, department_id: dept, designation: 'Sales Executive', joining_date: joined, bank_account_no: '123456789012', bank_ifsc: 'HDFC0001234', pan_no: 'abcde1234f' }));
    assert.match(empA.item.employee_code, /^EMP-0001$/i);
    const empB = ok(await admin.post('/admin/employees', { name: 'Neha Junior', department_id: dept, manager_id: empA.id, joining_date: joined })).id;
    assert.equal((await admin.post('/admin/employees', { name: 'X', user_id: ids.exec, joining_date: joined })).status, 422);
    const st = ok(await admin.post('/admin/salary-structures', { employee_id: empA.id, effective_from: joined, basic: 30000, hra: 12000, special_allowance: 8000, pf_applicable: true, professional_tax: 200, tds: 1000 })).id;
    ok(await admin.patch(`/admin/salary-structures/${st}`, { tds: 1100 }));
    ok(await admin.patch(`/admin/salary-structures/${st}`, { tds: 1000 }));
    const log = ok(await admin.get('/admin/audit-logs?module=salary-structures')).items[0];
    assert.deepEqual(log.changes.tds, ['•••', '•••']);
    // A sales manager sees the directory but no bank/PAN, and can't change them; an executive can't see payroll at all.
    ok(await admin.post('/admin/users', { name: 'Maya Manager', email: 'maya@test.local', password: PASS, role_id: await roleId('sales_manager') }));
    const maya = client();
    await maya.login('maya@test.local', PASS);
    const seen = ok(await maya.get(`/admin/employees/${empA.id}`)).item;
    assert.equal(seen.bank_account_no, undefined);
    assert.equal(seen.pan_no, undefined);
    assert.equal((await maya.patch(`/admin/employees/${empA.id}`, { bank_account_no: '999999999999' })).status, 403);
    assert.equal((await maya.get('/admin/salary-structures')).status, 403);
    const ravi = client();
    await ravi.login('ravi@test.local', PASS);
    assert.equal((await ravi.get('/admin/payroll-runs')).status, 403);
    assert.equal((await ravi.get('/admin/employees')).status, 403);

    // Self-service check-in / check-out.
    assert.equal(ok(await ravi.get('/admin/me')).employee.employee_code, 'EMP-0001');
    ok(await ravi.post('/admin/me/check-in'));
    assert.equal((await ravi.post('/admin/me/check-in')).status, 422);
    ok(await ravi.post('/admin/me/check-out'));
    assert.equal((await maya.post('/admin/me/check-in')).status, 404); // no employee profile

    // Last month: holiday, presence, absence, lates, a half day, a forgotten check-out fixed by a correction.
    ok(await admin.post('/admin/holidays', { holiday_date: holiday, name: 'Festival' }));
    const absentDay = wd[0], lateDays = wd.slice(1, 4), halfDay = wd[4], plDay = wd[5], lopDay = wd[6];
    const fixDay = later.filter((d) => ![absentDay, ...lateDays, halfDay, plDay, lopDay].includes(d)).at(-1);
    for (const d of wd) {
      if ([absentDay, plDay, lopDay].includes(d)) continue;
      const ci = lateDays.includes(d) ? '10:15' : '09:30';
      const co = d === halfDay ? '14:00' : '18:30';
      ok(await admin.post('/admin/attendance', { employee_id: empA.id, work_date: d, check_in: `${d} ${ci}`, ...(d === fixDay ? {} : { check_out: `${d} ${co}` }) }));
    }
    const corr = ok(await ravi.post('/admin/me/corrections', { work_date: fixDay, check_out: '18:30', reason: 'Forgot to check out' })).id;
    assert.equal((await ravi.post(`/admin/attendance-corrections/${corr}/decide`, { decision: 'approve' })).status, 403);
    ok(await admin.post(`/admin/attendance-corrections/${corr}/decide`, { decision: 'approve' }));

    // Leave policy: 1 paid leave a month, unused credit doesn't carry over; extra days must be unpaid.
    const types = ok(await ravi.get('/admin/me/leave')).types;
    const PL = types.find((t) => t.code === 'PL').id, LOP = types.find((t) => t.code === 'LOP').id;
    const pl = ok(await ravi.post('/admin/me/leave', { leave_type_id: PL, from_date: plDay, reason: 'Family function' })).id;
    const second = await ravi.post('/admin/me/leave', { leave_type_id: PL, from_date: lopDay, reason: 'Second' });
    assert.equal(second.status, 422);
    assert.match(second.data.fields.leave_type_id, /Only 0 day/i);
    const lop = ok(await ravi.post('/admin/me/leave', { leave_type_id: LOP, from_date: lopDay, reason: 'Personal' })).id;
    assert.equal((await ravi.post(`/admin/leave-requests/${pl}/decide`, { decision: 'approve' })).status, 403); // own leave
    ok(await admin.post(`/admin/leave-requests/${pl}/decide`, { decision: 'approve' }));
    ok(await admin.post(`/admin/leave-requests/${lop}/decide`, { decision: 'approve' }));
    const bal = ok(await ravi.get(`/admin/me/leave?year=${month.slice(0, 4)}`)).balances[0].months;
    assert.deepEqual(bal.find((m) => m.month === month), { month, credited: 1, used: 1, pending: 0, available: 0, lapsed: 0 });
    const twoAgo = joined.slice(0, 7);
    if (twoAgo.slice(0, 4) === month.slice(0, 4)) assert.equal(bal.find((m) => m.month === twoAgo).lapsed, 1); // unused credit lapsed, not carried
    // The reporting manager approves the junior's leave.
    const bl = ok(await admin.post('/admin/leave-requests', { employee_id: empB, leave_type_id: PL, from_date: wd[8], reason: 'Exam' })).id;
    assert.equal(ok(await ravi.get('/admin/leave-requests?status=pending')).items.find((x) => x.id === bl).can_decide, true);
    ok(await ravi.post(`/admin/leave-requests/${bl}/decide`, { decision: 'approve' }));

    // Register summary.
    const reg = ok(await admin.get(`/admin/attendance/register?month=${month}`)).employees.find((e) => e.id === empA.id).summary;
    assert.equal(reg.absent, 1.5);
    assert.equal(reg.half_days, 1);
    assert.equal(reg.late_count, 3);
    assert.equal(reg.paid_leave, 1);
    assert.equal(reg.unpaid_leave, 1);
    assert.equal(reg.incomplete, 0);
    assert.equal(reg.off, days - wd.length);

    // Payroll: LOP = absent 1 + half day 0.5 + 3 lates 0.5 + unpaid 1 = 3 days.
    const runId = ok(await admin.post('/admin/payroll-runs', { month })).id;
    let pr = ok(await admin.get(`/admin/payroll-runs/${runId}`));
    assert.deepEqual(pr.skipped.map((x) => x.name), ['Neha Junior']);
    let item = pr.items[0];
    const paid = days - 3;
    const r2 = (x) => Math.round(x * 100) / 100;
    assert.equal(item.lop_days, 3);
    assert.equal(item.paid_days, paid);
    assert.equal(item.basic, r2((30000 * paid) / days));
    assert.equal(item.pf, 1800);
    const earn = r2(r2((30000 * paid) / days) + r2((12000 * paid) / days) + r2((8000 * paid) / days));
    assert.equal(item.total_earnings, earn);
    assert.equal(item.net_pay, r2(earn - 1800 - 200 - 1000));
    item = ok(await admin.patch(`/admin/payroll-items/${item.id}`, { bonus: 5000 })).item;
    assert.equal(item.net_pay, r2(earn + 5000 - 3000));
    assert.equal((await ravi.get(`/admin/payroll-items/${item.id}/payslip.pdf`)).status, 404); // draft: not visible yet
    ok(await admin.post(`/admin/payroll-runs/${runId}/approve`));
    // Approved month is locked for attendance and leave.
    const locked = await admin.post('/admin/attendance', { employee_id: empA.id, work_date: absentDay, check_in: `${absentDay} 09:30` });
    assert.equal(locked.status, 422);
    assert.equal(locked.data.code, 'payroll_locked');
    assert.equal((await admin.patch(`/admin/payroll-items/${item.id}`, { bonus: 1 })).status, 422);
    // Employee sees and downloads only their own approved payslip.
    assert.equal(ok(await ravi.get('/admin/me/payslips')).items.length, 1);
    const pdf = await fetch(`${base}/api/admin/payroll-items/${item.id}/payslip.pdf`, { headers: { cookie: ravi.cookie() } });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    if (process.env.PAYSLIP_OUT) (await import('node:fs')).writeFileSync(process.env.PAYSLIP_OUT, bytes);
    const zipRes = await fetch(`${base}/api/admin/payroll-runs/${runId}/payslips.zip`, { headers: { cookie: admin.cookie() } });
    assert.equal(Buffer.from(await zipRes.arrayBuffer()).subarray(0, 2).toString(), 'PK');
    assert.match(String((await admin.get(`/admin/payroll-runs/${runId}/export?format=csv`)).data), /EMP-0001/i);
    // Payment posts a salary expense to Accounts (read-only there) and completes the run.
    ok(await admin.post(`/admin/payroll-runs/${runId}/pay-all`, { paid_on: today, payment_method: 'bank_transfer', payment_reference: 'NEFT-1' }));
    assert.equal(ok(await admin.get(`/admin/payroll-runs/${runId}`)).run.status, 'paid');
    const exp = ok(await admin.get('/admin/ledger?category=salaries')).items[0];
    assert.equal(exp.amount, item.net_pay);
    assert.equal((await admin.patch(`/admin/ledger/${exp.id}`, { amount: 1 })).status, 422);
    assert.equal((await admin.post(`/admin/payroll-runs/${runId}/reopen`)).status, 422);
    ok(await admin.post(`/admin/payroll-items/${item.id}/unpay`));
    assert.equal(ok(await admin.get('/admin/ledger?category=salaries')).total, 0);
    ok(await admin.post(`/admin/payroll-runs/${runId}/reopen`));
    const hist = ok(await admin.get(`/admin/employees/${empA.id}/salary-history`));
    assert.equal(hist.items.length, 1);
    assert.equal(hist.structures.length, 1);
    assert.ok(ok(await admin.get('/admin/audit-logs?module=payroll')).total >= 4);
    // HR settings: validated, permission-gated.
    assert.equal((await ravi.put('/admin/hr-settings', { settings: { hr_work_start: '10:00' } })).status, 403);
    assert.equal((await admin.put('/admin/hr-settings', { settings: { hr_half_day_hours: '9' } })).status, 422);
    assert.equal(ok(await admin.put('/admin/hr-settings', { settings: { hr_grace_minutes: '10' } })).settings.hr_grace_minutes, '10');
  });

  await step('dashboard, reports & analytics, team performance, exports', async () => {
    const d = ok(await admin.get('/admin/dashboard'));
    for (const k of ['leads', 'sales', 'inventory', 'tasks', 'visits', 'team']) assert.ok(k in d, k);
    for (const t of ['lead-sources', 'pipeline', 'sales-by-project', 'sales-by-rep', 'collections', 'inventory', 'visits', 'tasks']) {
      const r = ok(await admin.get(`/admin/reports/${t}?range=365d`));
      assert.ok(r.columns.length && Array.isArray(r.rows), t);
    }
    ok(await admin.post('/admin/targets', { user_id: ids.exec, period_month: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7), target_bookings: 2, target_value: 10000000 }));
    const acc = ok(await admin.get('/admin/accounts/summary?range=all'));
    assert.equal(acc.expense, 25000);
    const perf = ok(await admin.get('/admin/team-performance'));
    assert.equal(perf.members.find((m) => m.user_id === ids.exec).target_bookings, 2);
    const csv = await admin.get('/admin/leads/export?format=csv');
    assert.equal(csv.status, 200);
    assert.match(String(csv.data), /Kiran Rao/i);
  });

  await step('roles & permissions: custom role, matrix, enforcement', async () => {
    const r = ok(await admin.post('/admin/roles', { name: 'Site coordinator', permissions: ['visits.view', 'visits.create', 'visits.edit'] }));
    ok(await admin.post('/admin/users', { name: 'Sita', email: 'sita@test.local', password: PASS, role_id: r.id }));
    const sita = client();
    const me = await sita.login('sita@test.local', PASS);
    assert.deepEqual(me.user.permissions.sort(), ['visits.create', 'visits.edit', 'visits.view']);
    assert.equal((await sita.get('/admin/visits')).status, 200);
    assert.equal((await sita.get('/admin/bookings')).status, 403);
    assert.equal((await admin.patch(`/admin/roles/${await roleId('super_admin')}`, { permissions: [] })).status, 422);
    assert.equal((await admin.del(`/admin/roles/${r.id}`)).status, 422); // still has a user
  });

  await step('settings and pipeline configuration', async () => {
    ok(await admin.patch('/admin/stages/1', { probability: 15 }));
    ok(await admin.post('/admin/lead-sources', { name: 'Property expo' }));
    const saved = ok(await admin.put('/admin/settings', { settings: { company_name: 'Test Realty', default_tax_rate: '18' } }));
    assert.equal(saved.settings.company_name, 'Test Realty');
    assert.equal((await admin.put('/admin/settings', { settings: { company_gstin: 'bad' } })).status, 422);
    assert.equal((await fetch(base + '/api/admin/settings', { method: 'PUT' })).status, 401);
  });

  await step('audit logs record changes', async () => {
    const logs = ok(await admin.get('/admin/audit-logs?q=booking'));
    assert.ok(logs.total > 0);
  });

  await step('soft delete hides records and keeps relationships intact', async () => {
    const meena = ok(await admin.get('/admin/leads?q=meena')).items[0].id;
    ok(await admin.del(`/admin/leads/${meena}`));
    assert.equal((await admin.get(`/admin/leads/${meena}`)).status, 404);
    assert.equal(ok(await admin.get('/admin/leads?q=meena')).total, 0);
  });

  await step('channel partners: registration, approval, hierarchy, referrals, commissions, payouts and accounts', async () => {
    const exec = client(); await exec.login('ravi@test.local', PASS);
    // A sales executive registers a partner: it starts pending, gets a partner ID and cannot be tagged yet.
    const top = ok(await exec.post('/admin/partners', { name: 'Suresh Varma', firm_name: 'Varma Realty', partner_type: 'firm', phone: '9811100001', city: 'Hyderabad', commission_rate: 2, override_rate: 0.5 }));
    assert.match(top.item.partner_code, /^CP-\d{4}-0001$/);
    assert.equal(top.item.status, 'pending');
    assert.ok(!('bank_ifsc' in top.item), 'bank details are hidden without commissions.view');
    assert.equal((await exec.post(`/admin/partners/${top.id}/status`, { status: 'approved' })).status, 403, 'executives cannot approve');
    assert.equal((await exec.post('/admin/partners', { name: 'Dup', phone: '9811100001' })).status, 422, 'one partner per phone');
    // Approval needs KYC verification and a PAN or RERA number.
    let r = await admin.post(`/admin/partners/${top.id}/status`, { status: 'approved' });
    assert.equal(r.status, 422);
    ok(await admin.patch(`/admin/partners/${top.id}`, { pan_no: 'abcde1234f', bank_account_name: 'Varma Realty', bank_account_no: '50100012345678', bank_ifsc: 'hdfc0001234' }));
    assert.equal((await admin.patch(`/admin/partners/${top.id}`, { pan_no: 'BAD' })).status, 422);
    ok(await admin.patch(`/admin/partners/${top.id}`, { commission_rate: 40 }));
    assert.equal((await admin.patch(`/admin/partners/${top.id}`, { commission_rate: 40.5 })).status, 422, 'commission is capped at 40%');
    ok(await admin.patch(`/admin/partners/${top.id}`, { commission_rate: 2 }));
    ok(await admin.post(`/admin/partners/${top.id}/verify`, { verified: true }));
    ok(await admin.post(`/admin/partners/${top.id}/status`, { status: 'approved' }));
    const sub = ok(await admin.post('/admin/partners', { name: 'Anil Sub', phone: '9811100002', parent_id: top.id, commission_rate: 1.5, rera_number: 'TS-AG-123' }));
    ok(await admin.post(`/admin/partners/${sub.id}/verify`, { verified: true }));
    ok(await admin.post(`/admin/partners/${sub.id}/status`, { status: 'approved' }));
    assert.equal((await admin.patch(`/admin/partners/${top.id}`, { parent_id: sub.id })).status, 422, 'no loops in the hierarchy');
    assert.equal((await admin.post(`/admin/partners/${sub.id}/status`, { status: 'suspended' })).status, 422, 'a reason is required');
    const tree = ok(await admin.get('/admin/partners/tree')).partners;
    assert.equal(tree.find((x) => x.id === sub.id).parent_id, top.id);
    const detail = ok(await admin.get(`/admin/partners/${top.id}`));
    assert.equal(detail.item.bank_ifsc, 'HDFC0001234');
    assert.equal(detail.sub_partners_list.length, 1);
    // Lookup lists only approved partners — to every user who can view partners.
    const look = ok(await exec.get('/admin/partners/lookup?q=anil')).options;
    assert.equal(look.length, 1);

    // Referral: tag the sub-partner on a lead; ownership is protected.
    const lead = ok(await exec.post('/admin/leads', { name: 'Partner Buyer', phone: '9822200001', partner_id: sub.id }));
    assert.equal(lead.item.partner_id, sub.id);
    assert.ok(ok(await admin.get(`/admin/leads?partner=${sub.id}`)).items.some((l) => l.id === lead.id));
    assert.ok(ok(await admin.get('/admin/leads?partner=any')).items.every((l) => l.partner_id));
    r = await exec.patch(`/admin/leads/${lead.id}`, { partner_id: top.id });
    assert.equal(r.status, 422, 'a protected referral cannot be moved by an executive');
    assert.equal((await exec.post('/admin/leads', { name: 'X', phone: '9822200002', partner_id: 999999 })).status, 422);

    // Booking from the referred lead carries the partner and creates commissions: direct 1.5% + override 0.5% upline.
    const pj = ok(await admin.post('/admin/projects', { name: 'Partner Park', code: 'pp', project_type: 'plotted', city: 'Hyderabad', status: 'active' })).id;
    const unit = ok(await admin.post('/admin/properties', { project_id: pj, unit_no: 'P-1', property_type: 'plot', base_price: 6000000 })).id;
    const cust = ok(await admin.post('/admin/customers', { name: 'Partner Buyer', phone: '9822200001' })).id;
    const b = ok(await admin.post('/admin/bookings', { customer_id: cust, property_id: unit, lead_id: lead.id, agreement_value: 6000000 }));
    assert.equal(b.item.partner_id, sub.id);
    let ks = ok(await admin.get(`/admin/partner-commissions?q=${encodeURIComponent(b.item.booking_no)}`)).items;
    const direct = ks.find((k) => k.partner_id === sub.id && k.level === 0);
    const over = ks.find((k) => k.partner_id === top.id && k.level === 1);
    assert.equal(direct.amount, 90000);
    assert.equal(over.amount, 30000);
    assert.equal(direct.status, 'pending');
    // Value change recalculates pending commissions.
    ok(await admin.patch(`/admin/bookings/${b.id}`, { agreement_value: 6500000 }));
    ks = ok(await admin.get(`/admin/partner-commissions?partner=${sub.id}`)).items;
    assert.equal(ks[0].amount, 97500);
    // Approval waits for the agreement (default eligibility), then goes through.
    let ap = ok(await admin.post('/admin/partner-commissions/approve', { ids: [direct.id, over.id] }));
    assert.equal(ap.approved, 0);
    assert.equal(ap.skipped.length, 2);
    ok(await admin.patch(`/admin/bookings/${b.id}`, { status: 'agreement_signed' }));
    ap = ok(await admin.post('/admin/partner-commissions/approve', { ids: [direct.id, over.id] }));
    assert.equal(ap.approved, 2);
    // Approved amounts are frozen.
    ok(await admin.patch(`/admin/bookings/${b.id}`, { agreement_value: 7000000 }));
    assert.equal(ok(await admin.get(`/admin/partner-commissions?partner=${sub.id}`)).items[0].amount, 97500);
    // Payout with TDS posts one expense to Accounts.
    assert.equal((await admin.post('/admin/partner-payouts', { partner_id: top.id, commission_ids: [direct.id], method: 'bank_transfer' })).status, 422, 'commissions must belong to the partner');
    const pay = ok(await admin.post('/admin/partner-payouts', { partner_id: sub.id, commission_ids: [direct.id], method: 'bank_transfer', tds_rate: 5, reference: 'UTR123' }));
    const po = ok(await admin.get(`/admin/partner-payouts/${pay.id}`));
    assert.equal(po.item.gross_amount, 97500);
    assert.equal(po.item.tds_amount, 4875);
    assert.equal(po.item.net_amount, 92625);
    assert.equal(po.items.length, 1);
    const led = ok(await admin.get('/admin/ledger?category=commission')).items;
    assert.ok(led.some((e) => Number(e.amount) === 97500));
    assert.equal((await admin.post('/admin/partner-payouts', { partner_id: sub.id, commission_ids: [direct.id], method: 'cash' })).status, 422, 'no double payment');
    assert.equal((await admin.del(`/admin/bookings/${b.id}`)).status, 422, 'a booking with paid commission cannot be deleted');
    // Reversing the payout puts the commission back to approved and removes the ledger entry.
    ok(await admin.del(`/admin/partner-payouts/${pay.id}`));
    assert.equal(ok(await admin.get(`/admin/partner-commissions?partner=${sub.id}`)).items[0].status, 'approved');
    assert.ok(!ok(await admin.get('/admin/ledger?category=commission')).items.some((e) => Number(e.amount) === 97500));
    // Cancelling the booking cancels unpaid commissions.
    ok(await admin.patch(`/admin/bookings/${b.id}`, { status: 'cancelled', cancel_reason: 'Buyer withdrew' }));
    ks = ok(await admin.get(`/admin/partner-commissions?q=${encodeURIComponent(b.item.booking_no)}`)).items;
    assert.ok(ks.every((k) => k.status === 'cancelled'));
    // Summary and permissions.
    const sum = ok(await admin.get('/admin/partners/summary'));
    assert.equal(sum.partners.approved, 2);
    assert.equal(sum.eligibility, 'agreement_signed');
    assert.equal((await exec.get('/admin/partner-commissions')).status, 403);
    assert.equal((await exec.get('/admin/partners')).status, 200);
    assert.equal((await admin.del(`/admin/partners/${top.id}`)).status, 422, 'sub-partners still report to this partner');
    ok(await admin.put('/admin/settings', { settings: { commission_eligibility: 'registered', partner_referral_days: '60' } }));
    assert.equal((await admin.put('/admin/settings', { settings: { commission_eligibility: 'whenever' } })).status, 422);
  });

  await step('site visit images: upload, gallery, own vs all access, secure files, filters, edit & delete', async () => {
    const fs = await import('node:fs');
    // When the optional `sharp` package is installed the server decodes and re-encodes every photo to WebP (with a
    // thumbnail), so generate real images; otherwise tiny header stubs exercise the pure-JS header parser.
    let sharp = null;
    try { sharp = (await import('sharp')).default; } catch { /* optional */ }
    const png = async (w, h) => {
      if (sharp) return sharp({ create: { width: w, height: h, channels: 3, background: { r: 100, g: 50, b: 50 } } }).png().toBuffer();
      const b = Buffer.alloc(64); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b;
    };
    const jpeg = async (w, h) => {
      if (sharp) return sharp({ create: { width: w, height: h, channels: 3, background: { r: 50, g: 100, b: 50 } } }).jpeg().toBuffer();
      return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    };
    const mk = async (name, email, role) => { ok(await admin.post('/admin/users', { name, email, password: PASS, role_id: await roleId(role) })); const c = client(); await c.login(email, PASS); return c; };
    const asha = await mk('Asha Marketing', 'asha.m@test.local', 'marketing');
    const vikas = await mk('Vikas Marketing', 'vikas.m@test.local', 'marketing');
    const boss = await mk('Mira Management', 'mira@test.local', 'management');
    const mgr = await mk('Manoj Manager', 'manoj@test.local', 'sales_manager');
    const exec = client(); await exec.login('ravi@test.local', PASS);
    // binary upload helper (image bytes followed by thumbnail bytes)
    const upload = async (c, albumId, main, thumb, name = 'IMG_0001.jpg') => {
      const body = thumb ? Buffer.concat([main, thumb]) : main;
      const r = await fetch(`${base}/api/admin/visit-albums/${albumId}/photos`, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream', origin: base, cookie: c.cookie(), 'x-csrf-token': c.csrf(), 'x-main-length': String(main.length), 'x-file-name': encodeURIComponent(name), 'x-original-bytes': '4200000' } });
      return { status: r.status, data: await r.json() };
    };
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 29.5 * 3600e3).toISOString().slice(0, 10);

    // Marketing: create, with validation
    assert.equal((await asha.post('/admin/visit-albums', { project_id: ids.project, visit_date: tomorrow, description: 'Walkthrough' })).status, 422);
    assert.equal((await asha.post('/admin/visit-albums', { project_id: 999999, visit_date: today, description: 'x' })).status, 422);
    const a1 = ok(await asha.post('/admin/visit-albums', { project_id: ids.project, visit_date: today, customer_name: 'Rohit Shah', description: 'Showed east-facing plots and the clubhouse.' }));
    assert.equal(a1.employee_name, 'Asha Marketing', 'the employee is always the signed-in uploader');
    assert.equal(a1.can_edit, true);
    let r = await upload(asha, a1.id, await jpeg(2048, 1536), await png(480, 360));
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual([r.data.width, r.data.height], [2048, 1536]);
    const p1 = r.data.id;
    const p2 = (await upload(asha, a1.id, await png(1200, 900), null, 'gate.png')).data.id;
    r = await upload(asha, a1.id, Buffer.from('<script>alert(1)</script>'), null);
    assert.equal(r.status, 422, 'non-images are refused by content, whatever the name');
    const a2 = ok(await vikas.post('/admin/visit-albums', { project_id: ids.project, visit_date: '2026-09-15', description: 'Model villa visit' }));
    await upload(vikas, a2.id, await jpeg(800, 600), null);

    // Own vs all
    let g = ok(await asha.get('/admin/visit-albums'));
    assert.deepEqual(g.items.map((x) => x.id), [a1.id]);
    assert.equal(g.items[0].photos.length, 2);
    assert.equal(g.access.view_all, false);
    assert.equal(g.me.name, 'Asha Marketing');
    assert.equal((await vikas.get(`/admin/visit-albums/${a1.id}`)).status, 404);
    assert.equal((await vikas.patch(`/admin/visit-albums/${a1.id}`, { description: 'hijack' })).status, 404);
    const img = (c, id, v) => fetch(`${base}/api/admin/visit-photos/${id}/${v}`, { headers: { cookie: c.cookie() } });
    assert.equal((await img(vikas, p1, 'full')).status, 404, 'another employee cannot open the file');
    assert.equal((await fetch(`${base}/api/admin/visit-photos/${p1}/full`)).status, 401, 'never public');
    const full = await img(asha, p1, 'full');
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), sharp ? 'image/webp' : 'image/jpeg');
    assert.match(full.headers.get('cache-control'), /private/i);
    assert.equal((await img(asha, p1, 'thumb')).headers.get('content-type'), sharp ? 'image/webp' : 'image/png');
    assert.equal((await img(asha, p2, 'thumb')).headers.get('content-type'), sharp ? 'image/webp' : 'image/png', 'no thumbnail → the image itself');

    // Management: sees everything, filters, cannot change anything or upload
    g = ok(await boss.get('/admin/visit-albums'));
    assert.equal(g.total, 2);
    assert.equal(g.totals.photos, 3);
    assert.equal(g.employees.length, 2);
    assert.ok(g.items.every((x) => x.can_edit === false));
    assert.equal(ok(await boss.get(`/admin/visit-albums?employee=${a2.created_by}`)).total, 1);
    assert.equal(ok(await boss.get(`/admin/visit-albums?project=${ids.project}&from=2026-09-01&to=2026-09-30`)).items[0].id, a2.id);
    assert.equal(ok(await boss.get('/admin/visit-albums?q=clubhouse')).items[0].id, a1.id);
    assert.equal((await img(boss, p1, 'full')).status, 200);
    assert.equal((await boss.post('/admin/visit-albums', { project_id: ids.project, visit_date: today, description: 'x y z' })).status, 403);
    assert.equal((await boss.del(`/admin/visit-albums/${a1.id}`)).status, 403);
    assert.equal((await exec.get('/admin/visit-albums')).status, 200, 'sales executives can upload their own');
    assert.equal(ok(await exec.get('/admin/visit-albums')).total, 0);

    // Owner edits; manager manages anyone's
    const ed = ok(await asha.patch(`/admin/visit-albums/${a1.id}`, { customer_name: '', description: 'Showed plots P-101 to P-104.' }));
    assert.equal(ed.customer_name, null);
    ok(await mgr.patch(`/admin/visit-albums/${a2.id}`, { description: 'Model villa visit with family' }));
    ok(await asha.del(`/admin/visit-photos/${p2}`));
    assert.equal(ok(await asha.get(`/admin/visit-albums/${a1.id}`)).photos.length, 1);
    const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => /\.(webp|jpg|png)$/.test(String(f)));
    const store = path.join(process.env.STORAGE_DIR, 'site-visit-photos');
    const before = files(store).length;
    ok(await mgr.del(`/admin/visit-albums/${a2.id}`));
    assert.equal(files(store).length, before - (sharp ? 2 : 1), 'deleting an upload removes its files');
    assert.equal((await boss.get(`/admin/visit-albums/${a2.id}`)).status, 404);
    assert.ok(ok(await admin.get('/admin/audit-logs?module=visit_photos')).total >= 5);
  });

  await step('lead integrations: portals, Meta lead ads, WhatsApp, inbox, import, duplicates & merge', async () => {
    // Meta's Graph API is replaced by a recorded-shape double for this test only; every other request is real.
    const graph = new Map();
    const realFetch = globalThis.fetch;
    const graphCalls = [];
    globalThis.fetch = async (input, init) => {
      const u = new URL(String(input));
      if (u.hostname !== 'graph.facebook.com') return realFetch(input, init);
      graphCalls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
      const key = `${init?.method ?? 'GET'} ${u.pathname.replace(/^\/v\d+\.0/i, '')}`;
      const body = graph.get(key);
      if (!body) return new Response(JSON.stringify({ error: { message: `Unsupported request ${key}`, code: 100 } }), { status: 400 });
      return new Response(JSON.stringify(typeof body === 'function' ? body(u) : body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    try {
      const ravi = client();
      await ravi.login('ravi@test.local', PASS);
      assert.equal((await ravi.get('/admin/integrations')).status, 403);
      let list = ok(await admin.get('/admin/integrations')).items;
      assert.equal(list.length, 15);
      assert.ok(list.every((i) => i.status === 'not_configured'), 'nothing is shown as connected before it is');

      // ---- 99acres push URL
      list = ok(await admin.put('/admin/integrations/99acres', { enabled: true, settings: { assign_mode: 'user', assign_user_id: ids.exec } })).items;
      const acres = list.find((i) => i.channel === '99acres');
      assert.equal(acres.status, 'waiting');
      const push = acres.push_url.replace(/^https?:\/\/[^/]+/i, base);
      assert.equal((await fetch(push.replace(/[a-f0-9]{48}$/i, 'f'.repeat(48)), { method: 'POST', body: '{}' })).status, 404);
      assert.match((await (await fetch(push)).json()).message, /ready/i);
      const send = (u, body, type = 'application/json') => fetch(u, { method: 'POST', headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
      let r = await send(push, { lead_id: '99A-1', name: 'Asha Nair', mobile: '98480 11223', email: 'Asha@Example.com', project_name: 'Green Meadows', remarks: 'Needs an east-facing plot', budget: '40 - 55 L' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.created, 1);
      const asha = ok(await admin.get('/admin/leads?q=Asha')).items[0];
      assert.equal(asha.source_name, '99acres');
      assert.equal(asha.assigned_to, ids.exec);
      assert.equal(asha.project_id, ids.project);
      assert.equal(asha.phone, '919848011223');
      assert.equal(asha.budget_min, 4000000);
      assert.equal(asha.budget_max, 5500000);
      assert.equal(asha.origin_channel, '99acres');
      r = await send(push, { lead_id: '99A-1', name: 'Asha Nair', mobile: '9848011223' });
      assert.equal(r.data.already_received, 1, 'the same portal lead id is processed once');
      r = await send(push, { lead_id: '99A-2', name: 'Asha N', mobile: '+91 98480-11223', project_name: 'Another project' });
      assert.equal(r.data.duplicates, 1);
      let lead = ok(await admin.get(`/admin/leads/${asha.id}`));
      assert.equal(lead.item.enquiry_count, 2);
      assert.ok(lead.activities.some((a) => /Repeat enquiry via 99acres/i.test(a.body)));
      assert.ok(ok(await ravi.get('/admin/notifications')).items.some((n) => /Asha/i.test(n.title)));
      assert.equal(ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === '99acres').status, 'receiving');
      r = await send(push, { name: 'No Number' });
      assert.equal(r.status, 422);
      const after = ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === '99acres');
      assert.equal(after.status, 'error', 'a rejected enquiry is reported, not hidden');
      assert.match(after.last_error, /no phone number/i);
      r = await send(push + '?dry_run=1', { name: 'Dry Run', mobile: '9000000001' });
      assert.equal(r.data.created, 1);
      assert.equal(ok(await admin.get('/admin/leads?q=Dry Run')).total, 0, 'a dry run saves nothing');

      // ---- MagicBricks: form-encoded body, custom field mapping, switched off → refused
      list = ok(await admin.put('/admin/integrations/magicbricks', { enabled: false, settings: { field_map: { phone: 'buyerContact', name: 'buyerName' } } })).items;
      const mbUrl = list.find((i) => i.channel === 'magicbricks').push_url.replace(/^https?:\/\/[^/]+/i, base);
      assert.equal((await send(mbUrl, 'buyerName=Rohit+Shah&buyerContact=9123456780', 'application/x-www-form-urlencoded')).status, 403);
      ok(await admin.put('/admin/integrations/magicbricks', { enabled: true }));
      r = await send(mbUrl, 'buyerName=Rohit+Shah&buyerContact=9123456780&propertyType=3+BHK+Flat', 'application/x-www-form-urlencoded');
      assert.equal(r.data.created, 1, JSON.stringify(r.data));
      const rohit = ok(await admin.get('/admin/leads?q=Rohit')).items[0];
      assert.equal(rohit.assigned_to, null);
      assert.equal(rohit.property_type, 'apartment');
      const test = ok(await admin.post('/admin/integrations/parse-test', { channel: 'magicbricks', payload: JSON.stringify({ data: [{ buyerName: 'X Y', buyerContact: '9848011223' }] }) }));
      assert.equal(test.records[0].outcome, 'duplicate');
      assert.equal(test.records[0].used.phone, 'buyercontact');

      // ---- CSV import (portal export)
      const csv = 'Lead ID,Name,Mobile,Email,Project\n'
        + 'H-1,"Kavya, R",9988776655,kavya@example.com,Green Meadows\n'
        + 'H-2,Asha Nair,98480 11223,,\n'
        + 'H-3,Bad Number,12345,,\n';
      const dry = ok(await admin.post('/admin/integrations/import', { channel: 'housing', csv }));
      assert.deepEqual([dry.summary.created, dry.summary.duplicate, dry.summary.failed], [1, 1, 1]);
      assert.equal(ok(await admin.get('/admin/leads?q=Kavya')).total, 0);
      const real = ok(await admin.post('/admin/integrations/import', { channel: 'housing', csv, dry_run: false }));
      assert.deepEqual([real.summary.created, real.summary.duplicate, real.summary.failed], [1, 1, 1]);
      const again = ok(await admin.post('/admin/integrations/import', { channel: 'housing', csv, dry_run: false }));
      assert.equal(again.summary.skipped, 2, 'rows already imported are recognised');
      assert.equal(ok(await admin.get('/admin/leads?q=Kavya')).items[0].source_name, 'Housing.com');

      // ---- Meta app & webhook verification
      const appSecret = 'a'.repeat(32);
      assert.equal((await admin.put('/admin/integrations/meta', { secrets: { app_secret: 'short' } })).status, 422);
      list = ok(await admin.put('/admin/integrations/meta', { settings: { app_id: '1122334455' }, secrets: { app_secret: appSecret } })).items;
      let meta = list.find((i) => i.channel === 'meta');
      assert.equal(meta.secrets.app_secret, '••••aaaa', 'secrets are never returned');
      assert.equal(meta.status, 'not_verified');
      assert.equal((await fetch(`${base}/api/hooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123`)).status, 403);
      const ch = await fetch(`${base}/api/hooks/meta?hub.mode=subscribe&hub.verify_token=${meta.verify_token}&hub.challenge=987654`);
      assert.equal(await ch.text(), '987654');
      meta = ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === 'meta');
      assert.equal(meta.status, 'connected');

      // ---- Facebook Lead Ads: real verification call, signed webhook, lead fetched from the Graph API
      const pageToken = 'EAAB' + 'x'.repeat(60);
      ok(await admin.put('/admin/integrations/facebook', { enabled: true, settings: { page_id: '555666777', assign_mode: 'round_robin', assign_team_id: ids.team }, secrets: { page_token: pageToken } }));
      assert.equal(ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === 'facebook').status, 'not_verified');
      graph.set('GET /555666777', (u) => (u.searchParams.get('fields') === 'id,name' ? { id: '555666777', name: 'Test Realty' } : { id: '555666777', instagram_business_account: { id: '1789', username: 'testrealty' } }));
      graph.set('GET /555666777/subscribed_apps', { data: [{ id: '1122334455', name: 'CRM', subscribed_fields: ['leadgen'] }] });
      assert.equal((await admin.post('/admin/integrations/facebook/verify')).status, 200);
      const fb = ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === 'facebook');
      assert.equal(fb.status, 'connected');
      assert.match(fb.verified_detail, /Test Realty.*Leadgen Webhook Subscribed/i);
      assert.ok(graphCalls.some((c) => c.includes('/555666777')), 'the check really calls the Graph API');
      graph.set('GET /90001', { id: '90001', created_time: '2026-10-30T10:00:00+0000', form_id: '700', platform: 'fb', field_data: [
        { name: 'full_name', values: ['Farah Khan'] }, { name: 'phone_number', values: ['+919700011122'] }, { name: 'email', values: ['farah@example.com'] },
        { name: 'which_project_are_you_interested_in?', values: ['Green Meadows'] }] });
      graph.set('GET /700', { name: 'Diwali Plots Form' });
      const hook = (obj) => {
        const raw = JSON.stringify(obj);
        return fetch(`${base}/api/hooks/meta`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex') }, body: raw });
      };
      const leadgen = (id) => ({ object: 'page', entry: [{ id: '555666777', time: 1, changes: [{ field: 'leadgen', value: { leadgen_id: id, page_id: '555666777', form_id: '700' } }] }] });
      assert.equal((await fetch(`${base}/api/hooks/meta`, { method: 'POST', headers: { 'x-hub-signature-256': 'sha256=00' }, body: JSON.stringify(leadgen('90001')) })).status, 401);
      assert.equal((await hook(leadgen('90001'))).status, 200);
      const farah = ok(await admin.get('/admin/leads?q=Farah')).items[0];
      assert.equal(farah.source_name, 'Facebook');
      assert.equal(farah.project_id, ids.project);
      assert.equal(farah.assigned_to, ids.exec, 'round robin within the team');
      assert.match(farah.origin_detail, /Diwali Plots Form/i);
      await hook(leadgen('90001'));
      assert.equal(ok(await admin.get('/admin/leads?q=Farah')).total, 1, 'a re-delivered webhook is processed once');
      // Instagram lead while Instagram is off → not imported; switched on → filed under Instagram
      graph.set('GET /90002', { id: '90002', form_id: '700', platform: 'ig', field_data: [{ name: 'full_name', values: ['Ira Shah'] }, { name: 'phone_number', values: ['9700033344'] }] });
      await hook(leadgen('90002'));
      assert.equal(ok(await admin.get('/admin/leads?q=Ira Shah')).total, 0);
      ok(await admin.put('/admin/integrations/instagram', { enabled: true }));
      ok(await admin.post('/admin/integrations/instagram/verify'));
      assert.match(ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === 'instagram').verified_detail, /@testrealty/i);
      await hook(leadgen('90002'));
      assert.equal(ok(await admin.get('/admin/leads?q=Ira Shah')).items[0].source_name, 'Instagram');

      // ---- scheduled pull catches leads a webhook missed
      graph.set('GET /555666777/leadgen_forms', { data: [{ id: '700', name: 'Diwali Plots Form', status: 'ACTIVE' }] });
      graph.set('GET /700/leads', { data: [
        { id: '90001', form_id: '700', platform: 'fb', field_data: [{ name: 'full_name', values: ['Farah Khan'] }, { name: 'phone_number', values: ['+919700011122'] }] },
        { id: '90003', form_id: '700', platform: 'fb', field_data: [{ name: 'full_name', values: ['Gopal Rao'] }, { name: 'phone_number', values: ['9700055566'] }] }] });
      const pulled = ok(await admin.post('/admin/integrations/facebook/sync', { days: 7 }));
      assert.equal(pulled.result.created, 1);
      assert.equal(ok(await admin.post('/admin/integrations/facebook/sync', {})).result.created, 0);

      // ---- WhatsApp Business: messages become leads; a same-day conversation is one enquiry
      ok(await admin.put('/admin/integrations/whatsapp', { enabled: true, settings: { phone_number_id: '10203040506', waba_id: '60504030201' }, secrets: { access_token: 'EAAG' + 'y'.repeat(60) } }));
      const wa = (id, text) => ({ object: 'whatsapp_business_account', entry: [{ id: '60504030201', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp', metadata: { phone_number_id: '10203040506' }, contacts: [{ wa_id: '919811122233', profile: { name: 'Neel Desai' } }],
        messages: [{ id, from: '919811122233', type: 'text', text: { body: text } }] } }] }] });
      await hook(wa('wamid.1', 'Hi, is a 2 BHK available?'));
      await hook(wa('wamid.2', 'Also, what is the price?'));
      await hook(wa('wamid.2', 'Also, what is the price?'));
      const neel = ok(await admin.get('/admin/leads?q=Neel')).items[0];
      assert.equal(neel.source_name, 'WhatsApp');
      lead = ok(await admin.get(`/admin/leads/${neel.id}`));
      assert.equal(lead.item.enquiry_count, 1);
      assert.equal(lead.activities.filter((a) => a.type === 'whatsapp').length, 2);
      graph.set('GET /10203040506', { display_phone_number: '+91 40 1234 5678', verified_name: 'Test Realty', quality_rating: 'GREEN' });
      graph.set('GET /60504030201/subscribed_apps', { data: [] });
      graph.set('POST /60504030201/subscribed_apps', { success: true });
      assert.match(ok(await admin.post('/admin/integrations/whatsapp/verify')).detail, /Not Subscribed/i);
      graph.set('GET /60504030201/subscribed_apps', { data: [{ id: '1122334455' }] });
      assert.match(ok(await admin.post('/admin/integrations/whatsapp/subscribe')).detail, /Webhook Subscribed/i);
      // a token Meta rejects is reported, never shown as connected
      graph.set('GET /10203040506', undefined);
      graph.delete('GET /10203040506');
      assert.equal((await admin.post('/admin/integrations/whatsapp/verify')).status, 422);
      assert.equal(ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === 'whatsapp').status, 'error');

      // ---- central inbox
      const inbox = ok(await admin.get('/admin/lead-inbox?perPage=100'));
      assert.ok(inbox.total >= 10);
      assert.ok(inbox.counts.created >= 6 && inbox.counts.duplicate >= 3 && inbox.counts.failed >= 2);
      const failed = inbox.items.find((i) => i.status === 'failed' && i.channel === '99acres');
      assert.equal((await admin.post(`/admin/lead-inbox/${failed.id}/retry`)).status, 422);
      assert.ok(ok(await admin.get(`/admin/lead-inbox/${failed.id}`)).payload);
      assert.equal((await ravi.get('/admin/lead-inbox')).status, 403);

      // ---- duplicates: same person typed in twice by hand (same e-mail, different number)
      ok(await admin.post('/admin/leads', { name: 'Sameer Joshi', phone: '9822001100', email: 'sameer@example.com' }));
      const s2 = ok(await admin.post('/admin/leads', { name: 'Sameer J', phone: '9822001199', email: 'SAMEER@example.com', city: 'Pune' })).id;
      const s1 = ok(await admin.get('/admin/leads?q=9822001100')).items[0].id;
      ok(await admin.post(`/admin/leads/${s2}/activities`, { type: 'call', body: 'Called about villas' }));
      const check = ok(await admin.get('/admin/leads/duplicate-check?phone=9822001100'));
      assert.equal(check.match.id, s1);
      const dups = ok(await admin.get('/admin/leads/duplicates'));
      const pair = dups.groups.find((g) => g.leads.some((l) => l.id === s1) && g.leads.some((l) => l.id === s2));
      assert.equal(pair.reason, 'email');
      assert.equal((await ravi.post('/admin/leads/merge', { keep_id: s1, merge_id: s2 })).status, 403);
      ok(await admin.post('/admin/leads/merge', { keep_id: s1, merge_id: s2 }));
      lead = ok(await admin.get(`/admin/leads/${s1}`));
      assert.equal(lead.item.city, 'Pune');
      assert.ok(lead.activities.some((a) => a.body === 'Called about villas'));
      assert.ok(lead.activities.some((a) => /Merged duplicate lead/i.test(a.body)));
      assert.equal((await admin.get(`/admin/leads/${s2}`)).status, 404);
      ok(await admin.post('/admin/leads', { name: 'Twin One', phone: '9811100001', email: 'twin@example.com' }));
      ok(await admin.post('/admin/leads', { name: 'Twin Two', phone: '9811100002', email: 'twin@example.com' }));
      const t = ok(await admin.get('/admin/leads/duplicates')).groups.find((g) => g.leads.some((l) => l.name === 'Twin One'));
      ok(await admin.post('/admin/leads/duplicates/dismiss', { a: t.leads[0].id, b: t.leads[1].id }));
      assert.ok(!ok(await admin.get('/admin/leads/duplicates')).groups.some((g) => g.leads.some((l) => l.name === 'Twin One')));
      assert.ok(ok(await admin.get('/admin/audit-logs?module=integrations')).total >= 5);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  await step('lead integrations: OPV website (enquiries + listings feed), Square Yards, Google Ads, LinkedIn, campaign report', async () => {
    const send = (u, body, headers = {}) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
    const local = (u) => u.replace(/^https?:\/\/[^/]+/i, base);

    // ---- OPV website: enquiries pushed by the website's server, with UTM attribution; private listings feed
    let list = ok(await admin.put('/admin/integrations/opv', { enabled: true, settings: { publish_listings: true, feed_prices: true } })).items;
    let opv = list.find((i) => i.channel === 'opv');
    assert.equal(opv.status, 'waiting');
    assert.match(opv.push_url, /\/api\/hooks\/web\/opv\/[a-f0-9]{48}$/);
    assert.match(opv.feed_url, /\/api\/feeds\/opv\/[a-f0-9]{48}\/listings$/);
    let r = await send(local(opv.push_url), { name: 'Website Buyer', phone: '9000011111', email: 'web@example.com', project: 'Green Meadows', message: 'Call me after 6', page_url: 'https://www.openplotsandvillas.com/projects/green-meadows', utm_source: 'google', utm_medium: 'organic', utm_campaign: 'Diwali Plots 2026', gclid: 'Cj0KCQ-test' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.created, 1);
    let lead = ok(await admin.get('/admin/leads?q=Website%20Buyer')).items[0];
    assert.equal(lead.source_name, 'OPV Website');
    assert.equal(lead.utm_campaign, 'Diwali Plots 2026');
    assert.equal(lead.click_id, 'Cj0KCQ-test');
    assert.ok(ok(await admin.get('/admin/leads?campaign=Diwali%20Plots%202026')).items.some((l) => l.id === lead.id));
    // A repeat from another campaign keeps the first-touch campaign.
    r = await send(local(opv.push_url), { name: 'Website Buyer', phone: '+91 90000 11111', utm_campaign: 'Retargeting' });
    assert.equal(r.data.duplicates, 1);
    assert.equal(ok(await admin.get(`/admin/leads/${lead.id}`)).item.utm_campaign, 'Diwali Plots 2026');
    assert.equal((await send(local(opv.push_url), { name: 'X', phone: '9000011112' }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })).status, 403, 'browsers on other sites cannot post');
    const feed = await (await fetch(local(opv.feed_url))).json();
    assert.ok(Array.isArray(feed.projects) && feed.projects.length >= 1);
    const withUnits = feed.projects.find((p) => p.units_available > 0);
    assert.ok(withUnits && withUnits.units.every((u) => 'price' in u));
    assert.equal((await fetch(local(opv.feed_url).replace(/[a-f0-9]{48}/, '0'.repeat(48)))).status, 404);
    list = ok(await admin.put('/admin/integrations/opv', { settings: { feed_prices: false } })).items;
    const noPrice = await (await fetch(local(list.find((i) => i.channel === 'opv').feed_url))).json();
    assert.ok(noPrice.projects.every((p) => !('price_from' in p) && p.units.every((u) => !('price' in u))), 'prices hidden when switched off');
    list = ok(await admin.put('/admin/integrations/opv', { settings: { publish_listings: false } })).items;
    assert.equal(list.find((i) => i.channel === 'opv').feed_url, null);
    assert.equal((await fetch(local(opv.feed_url))).status, 404, 'feed off means no feed');

    // ---- Square Yards push
    list = ok(await admin.put('/admin/integrations/squareyards', { enabled: true })).items;
    const sy = list.find((i) => i.channel === 'squareyards');
    r = await send(local(sy.push_url), { data: [{ LeadId: 'SY-77', CustomerName: 'Square Buyer', Mobile: '9000022222', ProjectName: 'Green Meadows', Budget: '60 L' }] });
    assert.equal(r.data.created, 1, JSON.stringify(r.data));
    assert.equal(ok(await admin.get('/admin/leads?q=Square%20Buyer')).items[0].source_name, 'Square Yards');

    // ---- Google Ads lead form webhook
    list = ok(await admin.put('/admin/integrations/google_ads', { enabled: true, settings: { campaign_names: { 1234567: 'Plots Search — Hyderabad' } } })).items;
    let g = list.find((i) => i.channel === 'google_ads');
    assert.equal(g.status, 'waiting');
    assert.match(g.webhook_url, /\/api\/hooks\/google-ads\/[a-f0-9]{48}$/);
    assert.ok(g.google_key && g.google_key.length >= 24);
    const glead = (over = {}) => ({ lead_id: 'GA-LEAD-1', api_version: '1.0', form_id: 9988, campaign_id: 1234567, adgroup_id: 55, creative_id: 66, gcl_id: 'EAIaIQ-test', google_key: g.google_key, is_test: false,
      user_column_data: [{ column_id: 'FULL_NAME', string_value: 'Google Buyer', column_name: 'Full Name' }, { column_id: 'PHONE_NUMBER', string_value: '+919000033333' }, { column_id: 'EMAIL', string_value: 'g@example.com' },
        { column_id: 'what_is_your_budget?', column_name: 'What is your budget?', string_value: '50 L' }], ...over });
    assert.equal((await send(local(g.webhook_url), glead({ google_key: 'wrong' }))).status, 403);
    r = await send(local(g.webhook_url), glead({ is_test: true, lead_id: 'TeSt-1' }));
    assert.equal(r.status, 200);
    g = ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === 'google_ads');
    assert.equal(g.status, 'connected', 'Google’s test data proves the URL and key');
    assert.equal(ok(await admin.get('/admin/leads?q=Google%20Buyer')).items.length, 0, 'test data never becomes a lead');
    r = await send(local(g.webhook_url), glead());
    assert.equal(r.status, 200);
    assert.deepEqual(r.data, {});
    lead = ok(await admin.get('/admin/leads?q=Google%20Buyer')).items[0];
    assert.equal(lead.source_name, 'Google Ads');
    assert.equal(lead.utm_campaign, 'Plots Search — Hyderabad');
    assert.equal(lead.utm_medium, 'cpc');
    assert.equal(lead.click_id, 'EAIaIQ-test');
    assert.equal(Number(lead.budget_max), 5000000);
    await send(local(g.webhook_url), glead()); // Google retries: same lead id is ignored
    assert.equal(ok(await admin.get('/admin/lead-inbox?channel=google_ads&status=created')).total, 1);
    assert.equal(ok(await admin.get('/admin/integrations')).items.find((i) => i.channel === 'google_ads').status, 'receiving');

    // ---- LinkedIn Lead Sync (LinkedIn's API replaced by a recorded-shape double; token refresh included)
    const realFetch = globalThis.fetch;
    const calls = [];
    let tokenOk = false;
    globalThis.fetch = async (input, init) => {
      const u = new URL(String(input));
      if (u.hostname === 'www.linkedin.com' && u.pathname === '/oauth/v2/accessToken') {
        calls.push('refresh');
        tokenOk = true;
        return new Response(JSON.stringify({ access_token: 'B'.repeat(60), expires_in: 5184000 }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (u.hostname !== 'api.linkedin.com') return realFetch(input, init);
      const auth = new Headers(init?.headers).get('authorization');
      assert.equal(new Headers(init?.headers).get('x-restli-protocol-version'), '2.0.0');
      assert.match(new Headers(init?.headers).get('linkedin-version'), /^20\d{4}$/);
      calls.push(u.pathname);
      if (!tokenOk || auth !== `Bearer ${'B'.repeat(60)}`) return new Response(JSON.stringify({ status: 401, message: 'Invalid access token' }), { status: 401 });
      const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
      if (u.pathname === '/rest/adAccounts/50812345') return json({ id: 50812345, name: 'Aarna Infra Ads', status: 'ACTIVE' });
      if (u.pathname === '/rest/adAccounts/50812345/adCampaigns/367378525') return json({ id: 367378525, name: 'Villas — LinkedIn NRI' });
      if (u.pathname === '/rest/leadForms/3162') return json({ id: 3162, name: 'Villa Enquiry', content: { questions: [
        { questionId: 1, name: 'firstName', predefinedField: 'FIRST_NAME' }, { questionId: 2, name: 'lastName', predefinedField: 'LAST_NAME' },
        { questionId: 3, name: 'phone', predefinedField: 'PHONE_NUMBER' }, { questionId: 4, name: 'email', predefinedField: 'EMAIL' },
        { questionId: 5, name: 'budget', question: { localized: { en_US: 'Your budget?' } }, questionDetails: { multipleChoiceQuestionDetails: { options: [{ id: 1, text: { localized: { en_US: '1 Cr' } } }, { id: 2, text: { localized: { en_US: '2 Cr' } } }] } } }] } });
      if (u.pathname === '/rest/leadFormResponses') {
        assert.match(u.search, /owner=\(sponsoredAccount:urn%3Ali%3AsponsoredAccount%3A50812345\)/);
        assert.match(u.search, /leadType=\(leadType:SPONSORED\)/);
        return json({ paging: { start: 0, count: 100, total: 2 }, elements: [
          { id: 'li-resp-1', submittedAt: Date.now() - 3600e3, testLead: false, versionedLeadGenFormUrn: 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:3162,1)', leadMetadata: { sponsoredLeadMetadata: { campaign: 'urn:li:sponsoredCampaign:367378525' } },
            formResponse: { answers: [{ questionId: 1, answerDetails: { textQuestionAnswer: { answer: 'Linked' } } }, { questionId: 2, answerDetails: { textQuestionAnswer: { answer: 'Buyer' } } },
              { questionId: 3, answerDetails: { textQuestionAnswer: { answer: '+91 90000 44444' } } }, { questionId: 4, answerDetails: { textQuestionAnswer: { answer: 'li@example.com' } } },
              { questionId: 5, answerDetails: { multipleChoiceAnswer: { options: [2] } } }] } },
          { id: 'li-resp-test', submittedAt: Date.now() - 1800e3, testLead: true, versionedLeadGenFormUrn: 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:3162,1)', formResponse: { answers: [] } },
        ] });
      }
      return new Response(JSON.stringify({ message: `Unexpected ${u.pathname}` }), { status: 404 });
    };
    try {
      assert.equal((await admin.put('/admin/integrations/linkedin', { settings: { ad_account_id: 'abc' } })).status, 422);
      list = ok(await admin.put('/admin/integrations/linkedin', { enabled: true, settings: { ad_account_id: '50812345', client_id: 'abcd1234efgh' }, secrets: { access_token: 'A'.repeat(60), refresh_token: 'R'.repeat(60), client_secret: 'secretvalue123' } })).items;
      let li = list.find((i) => i.channel === 'linkedin');
      assert.equal(li.status, 'not_verified');
      assert.ok(!JSON.stringify(li).includes('A'.repeat(60)), 'tokens are never sent back');
      const v = ok(await admin.post('/admin/integrations/linkedin/verify'));
      assert.match(v.detail, /Aarna Infra Ads/);
      assert.equal(calls[1], 'refresh', 'an expired token is refreshed with the refresh token');
      const sy2 = ok(await admin.post('/admin/integrations/linkedin/sync', {}));
      assert.equal(sy2.result.created, 1);
      assert.equal(sy2.result.tests, 1);
      lead = ok(await admin.get('/admin/leads?q=Linked%20Buyer')).items[0];
      assert.equal(lead.source_name, 'LinkedIn');
      assert.equal(lead.utm_campaign, 'Villas — LinkedIn NRI');
      assert.equal(lead.phone, '919000044444');
      assert.match(ok(await admin.get(`/admin/leads/${lead.id}`)).item.notes, /Your Budget\?: 2 Cr/i);
      const again = ok(await admin.post('/admin/integrations/linkedin/sync', {}));
      assert.equal(again.result.created, 0, 'pulled leads are never imported twice');
      li = again.items.find((i) => i.channel === 'linkedin');
      assert.equal(li.status, 'connected');
    } finally {
      globalThis.fetch = realFetch;
    }

    // ---- campaign report
    const rep = ok(await admin.get('/admin/reports/lead-campaigns?range=365d'));
    assert.ok(rep.rows.some((x) => x.campaign === 'Plots Search — Hyderabad' && x.leads === 1));
    assert.ok(rep.rows.some((x) => x.campaign === 'Diwali Plots 2026'));
  });

  await step('campaigns & automations: e-mail, WhatsApp, SMS and AI voice campaigns, tracking, opt-outs, schedules, workflows, analytics', async () => {
    const Camp = require(path.join(dist, 'services', 'campaigns.js'));
    const Prov = require(path.join(dist, 'services', 'campaignProviders.js'));
    const Auto = require(path.join(dist, 'services', 'automations.js'));
    const local = (u) => u.replace(/^https?:\/\/[^/]+/i, base);
    const mails = [];
    // The first batch is sent in the background right after "Send"; let it finish, then send anything left.
    const drain = async (id) => { await new Promise((res) => setTimeout(res, 300)); await Camp.processQueue(id); };
    // ---- permissions
    const mk = ok(await admin.post('/admin/users', { name: 'Meera Marketing', email: 'meera@test.local', password: PASS, role_id: await roleId('marketing') })).id;
    const mkt = client(); await mkt.login('meera@test.local', PASS);
    const exec = client(); await exec.login('ravi@test.local', PASS);
    assert.equal((await exec.get('/admin/campaigns')).status, 403, 'sales executives do not run campaigns');
    let setup = ok(await mkt.get('/admin/campaign-setup'));
    assert.equal(setup.email.ready, false, 'no SMTP configured: e-mail is not ready');
    assert.equal(setup.whatsapp.ready, true);

    // ---- templates & validation
    assert.equal((await mkt.post('/admin/campaign-templates', { channel: 'email', name: 'No Body' })).status, 422);
    assert.equal((await mkt.post('/admin/campaign-templates', { channel: 'sms', name: 'No Flow' })).status, 422);
    const tEmail = ok(await mkt.post('/admin/campaign-templates', { channel: 'email', name: 'Diwali Offer', subject: 'Hi {{first_name}}, Diwali Offer At {{project}}', body: 'Dear {{name}},\n\nBook a site visit this week: https://www.openplotsandvillas.com/offers?x=1\n\nTeam {{company}}' })).id;
    const tWa = ok(await mkt.post('/admin/campaign-templates', { channel: 'whatsapp', name: 'WA Offer', provider_ref: 'diwali_offer_2026', language: 'en', variables: ['first_name', 'project'] })).id;
    assert.equal((await mkt.post('/admin/campaign-templates', { channel: 'whatsapp', name: 'Bad', provider_ref: 'Has Spaces' })).status, 422);
    const tSms = ok(await mkt.post('/admin/campaign-templates', { channel: 'sms', name: 'SMS Visit', provider_ref: '65f0a1b2c3d4e5f6a7b8c9d0', dlt_template_id: '1307161234567890123', variables: [{ var: 'var1', field: 'first_name' }, { var: 'var2', field: 'project' }] })).id;
    const tVoice = ok(await mkt.post('/admin/campaign-templates', { channel: 'voice', name: 'Visit Call', body: 'You are calling {{name}} from {{company}} about {{project}}. Offer a site visit this weekend.', voice_settings: { first_sentence: 'Hello {{first_name}}!', max_minutes: 4 } })).id;

    // ---- audience
    await admin.post('/admin/leads', { name: 'Camp One', phone: '9700000001', email: 'one@example.com', city: 'Kompally' });
    await admin.post('/admin/leads', { name: 'Camp Two', phone: '9700000002', email: 'two@example.com', city: 'Kompally' });
    await admin.post('/admin/leads', { name: 'Camp Three', phone: '9700000003', city: 'Kompally' });
    const prev = ok(await mkt.post('/admin/campaign-audiences/preview', { base: 'leads', filters: { cities: ['kompally'] }, channel: 'email' }));
    assert.equal(prev.total, 3);
    assert.equal(prev.with_email, 2);
    const aud = ok(await mkt.post('/admin/campaign-audiences', { name: 'Kompally Leads', base: 'leads', filters: { cities: ['Kompally'], bogus: 1 } }));
    assert.deepEqual(aud.item.filters, { cities: ['Kompally'] });

    // ---- e-mail campaign: not ready → clear error; then with a mail transport
    const cEmail = ok(await mkt.post('/admin/campaigns', { name: 'Diwali E-Mail', channel: 'email', template_id: tEmail, audience_id: aud.id })).id;
    assert.equal((await mkt.post('/admin/campaigns', { name: 'Mismatch', channel: 'sms', template_id: tEmail, audience_id: aud.id })).status, 422, 'template must match the channel');
    let r = await mkt.post(`/admin/campaigns/${cEmail}/send`);
    assert.equal(r.status, 422);
    assert.match(JSON.stringify(r.data), /SMTP/);
    Prov.setMailTransport({ sendMail: async (m) => { mails.push(m); return { messageId: `<m${mails.length}@test>` }; } });
    const sent = ok(await mkt.post(`/admin/campaigns/${cEmail}/send`));
    assert.equal(sent.queued, 2);
    assert.equal(sent.skipped, 1, 'the lead without e-mail is skipped');
    await drain(cEmail);
    assert.equal(mails.length, 2);
    const m1 = mails.find((m) => m.to === 'one@example.com');
    assert.match(m1.subject, /^Hi Camp, Diwali Offer At/);
    assert.match(m1.html, /\/api\/t\/o\/\d+\.[\w-]{22}\.gif/);
    assert.ok(m1.headers['List-Unsubscribe']);
    let detail = ok(await mkt.get(`/admin/campaigns/${cEmail}`));
    assert.equal(detail.item.status, 'completed');
    assert.equal(detail.stats.sent, 2);
    // open, click (signed; tampering refused), unsubscribe
    const pixel = /(\/api\/t\/o\/[^"]+)/.exec(m1.html)[1];
    assert.equal((await fetch(base + pixel)).headers.get('content-type'), 'image/gif');
    const click = /href="([^"]*\/api\/t\/c\/[^"]+)"/.exec(m1.html)[1].replace(/&amp;/g, '&');
    const cr = await fetch(local(click), { redirect: 'manual' });
    assert.equal(cr.status, 302);
    assert.equal(cr.headers.get('location'), 'https://www.openplotsandvillas.com/offers?x=1');
    assert.equal((await fetch(local(click).replace(/u=[^&]+/, 'u=' + encodeURIComponent('https://evil.example')), { redirect: 'manual' })).status, 404, 'no open redirect');
    detail = ok(await mkt.get(`/admin/campaigns/${cEmail}`));
    assert.equal(detail.stats.read, 1);
    assert.equal(detail.stats.clicked, 1);
    const unsub = local(m1.headers['List-Unsubscribe'].slice(1, -1));
    assert.match(await (await fetch(unsub)).text(), /Unsubscribe\?/);
    assert.equal((await fetch(unsub, { method: 'POST' })).status, 200);
    assert.ok(ok(await mkt.get('/admin/contact-optouts?channel=email')).items.some((o) => o.contact === 'one@example.com'));
    const again = ok(await mkt.post('/admin/campaigns', { name: 'Diwali E-Mail 2', channel: 'email', template_id: tEmail, audience_id: aud.id })).id;
    assert.equal(ok(await mkt.post(`/admin/campaigns/${again}/send`)).queued, 1, 'opted-out people are never sent to again');
    // lead timeline shows the message
    const leadOne = ok(await admin.get('/admin/leads?q=Camp%20One')).items[0];
    assert.ok(ok(await admin.get(`/admin/leads/${leadOne.id}`)).activities.some((a) => /E-Mail Sent: Diwali Offer/.test(a.body)));

    // ---- WhatsApp, SMS and voice through their real APIs (replaced here by doubles that check each request)
    const realFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (input, init) => {
      const u = new URL(String(input));
      const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
      if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/10203040506/messages')) {
        const b = JSON.parse(init.body); calls.push(['wa', b]);
        assert.equal(b.type, 'template'); assert.equal(b.template.name, 'diwali_offer_2026');
        if (b.to === '919700000003') return json({ error: { message: 'Recipient phone number not in allowed list', code: 131030 } }, 400);
        return json({ messages: [{ id: `wamid.${b.to}` }] });
      }
      if (u.hostname === 'control.msg91.com' && u.pathname === '/api/v5/flow') {
        const b = JSON.parse(init.body); calls.push(['sms', b, new Headers(init.headers).get('authkey')]);
        return json({ type: 'success', message: `req-${b.recipients[0].mobiles}` });
      }
      if (u.hostname === 'api.bland.ai' && u.pathname === '/v1/me') return json({ billing: { current_balance: 12.5 } });
      if (u.hostname === 'api.bland.ai' && u.pathname === '/v1/calls') {
        const b = JSON.parse(init.body); calls.push(['voice', b, new Headers(init.headers).get('authorization')]);
        return json({ status: 'success', call_id: `call-${b.phone_number}` });
      }
      return realFetch(input, init);
    };
    try {
      const cWa = ok(await mkt.post('/admin/campaigns', { name: 'WA Blast', channel: 'whatsapp', template_id: tWa, audience_id: aud.id })).id;
      ok(await mkt.post(`/admin/campaigns/${cWa}/send`));
      await drain(cWa);
      const waCall = calls.find((c) => c[0] === 'wa' && c[1].to === '919700000001')[1];
      assert.deepEqual(waCall.template.components[0].parameters.map((p) => p.text), ['Camp', '-'], 'WhatsApp refuses empty parameters, so a blank field is sent as -');
      let waStats = ok(await mkt.get(`/admin/campaigns/${cWa}`)).stats;
      assert.equal(waStats.sent, 2);
      assert.equal(waStats.failed, 1, 'a rejected number fails alone; the campaign continues');
      await Camp.whatsappStatuses([{ id: 'wamid.919700000001', status: 'delivered' }, { id: 'wamid.919700000001', status: 'read' }, { id: 'wamid.919700000002', status: 'failed', errors: [{ title: 'Message undeliverable', code: 131026 }] }]);
      await Camp.whatsappInbound('919700000001', 'STOP');
      waStats = ok(await mkt.get(`/admin/campaigns/${cWa}`)).stats;
      assert.equal(waStats.read, 1);
      assert.equal(waStats.replied, 1);
      assert.equal(waStats.failed, 2);
      assert.ok(ok(await mkt.get('/admin/contact-optouts?channel=whatsapp')).items.some((o) => o.contact === '919700000001' && o.source === 'reply'));

      // SMS: MSG91 key, campaign, delivery report webhook
      const cSms = ok(await mkt.post('/admin/campaigns', { name: 'SMS Visit', channel: 'sms', template_id: tSms, audience_id: aud.id })).id;
      assert.equal((await mkt.post(`/admin/campaigns/${cSms}/send`)).status, 422, 'SMS not set up yet');
      assert.equal((await mkt.put('/admin/campaign-setup/sms', { authkey: 'short' })).status, 422);
      setup = ok(await mkt.put('/admin/campaign-setup/sms', { authkey: 'A1b2C3d4E5f6G7h8I9j0K1l2', sender_id: 'aarnai' }));
      assert.equal(setup.sms.ready, true);
      assert.match(setup.sms.report_url, /\/api\/hooks\/msg91\/[a-f0-9]{48}$/);
      ok(await mkt.post(`/admin/campaigns/${cSms}/send`));
      await drain(cSms);
      const smsCall = calls.find((c) => c[0] === 'sms');
      assert.equal(smsCall[2], 'A1b2C3d4E5f6G7h8I9j0K1l2');
      assert.equal(smsCall[1].template_id, '65f0a1b2c3d4e5f6a7b8c9d0');
      assert.equal(smsCall[1].recipients[0].var1, 'Camp');
      const dlr = await fetch(local(setup.sms.report_url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([{ requestId: 'req-919700000002', number: '919700000002', status: '1', desc: 'DELIVERED' }]) });
      assert.equal((await dlr.json()).matched, 1);
      assert.equal(ok(await mkt.get(`/admin/campaigns/${cSms}`)).stats.delivered, 1);
      assert.equal((await fetch(local(setup.sms.report_url).replace(/[a-f0-9]{48}$/, '0'.repeat(48)), { method: 'POST', body: '[]' })).status, 404);

      // AI voice: Bland key check, calls, post-call webhook into the lead timeline
      setup = ok(await mkt.put('/admin/campaign-setup/voice', { api_key: 'org_' + 'k'.repeat(40) }));
      assert.equal(setup.voice.verified, true);
      const cVoice = ok(await mkt.post('/admin/campaigns', { name: 'Weekend Calls', channel: 'voice', template_id: tVoice, audience_id: aud.id })).id;
      ok(await mkt.post(`/admin/campaigns/${cVoice}/send`));
      await drain(cVoice);
      const vCall = calls.find((c) => c[0] === 'voice' && c[1].phone_number === '+919700000002');
      assert.match(vCall[1].task, /You are calling Camp Two/);
      assert.equal(vCall[1].first_sentence, 'Hello Camp!');
      assert.equal(vCall[1].max_duration, 4);
      assert.match(vCall[1].webhook, /\/api\/hooks\/bland\/[a-f0-9]{48}$/);
      const hook = await fetch(local(vCall[1].webhook), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call_id: 'call-+919700000002', completed: true, answered_by: 'human', call_length: 1.5, summary: 'Interested; wants a Saturday visit.', concatenated_transcript: 'AI: Hello… Lead: Yes…', recording_url: 'https://cdn.bland.ai/rec/1.mp3', metadata: vCall[1].metadata }) });
      assert.equal((await hook.json()).matched, true);
      const vStats = ok(await mkt.get(`/admin/campaigns/${cVoice}`)).stats;
      assert.equal(vStats.answered, 1);
      assert.equal(vStats.call_seconds, 90);
      const leadTwo = ok(await admin.get('/admin/leads?q=Camp%20Two')).items[0];
      assert.ok(ok(await admin.get(`/admin/leads/${leadTwo.id}`)).activities.some((a) => /Answered \(1\.5 min\): Interested/.test(a.body)));
      const recips = ok(await mkt.get(`/admin/campaign-recipients?campaign=${cVoice}`)).items;
      assert.ok(recips.some((x) => x.call_summary === 'Interested; wants a Saturday visit.'));
    } finally {
      globalThis.fetch = realFetch;
    }

    // ---- scheduled & repeating campaigns
    const cSch = ok(await mkt.post('/admin/campaigns', { name: 'Weekly Newsletter', channel: 'email', template_id: tEmail, audience_id: aud.id })).id;
    assert.equal((await mkt.post(`/admin/campaigns/${cSch}/schedule`, { scheduled_at: '2020-01-01 10:00' })).status, 422, 'not in the past');
    ok(await mkt.post(`/admin/campaigns/${cSch}/schedule`, { scheduled_at: '2099-01-01 10:00', repeat_every: 'weekly', repeat_until: '2099-03-01' }));
    assert.ok(ok(await mkt.get('/admin/campaigns?when=repeating')).items.some((c) => c.id === cSch));
    await db.run(`UPDATE campaigns SET scheduled_at = ist_now() - INTERVAL '1 minute' WHERE id = :id`, { id: cSch });
    const tk = await Camp.tick();
    assert.equal(tk.started, 1);
    const next = await db.one('SELECT status, scheduled_at, repeat_every FROM campaigns WHERE parent_id = :id', { id: cSch });
    assert.equal(next.status, 'scheduled');
    assert.equal(next.repeat_every, 'weekly');
    assert.equal(String(next.scheduled_at).slice(11, 16), String(await db.value('SELECT scheduled_at FROM campaigns WHERE id = :id', { id: cSch })).slice(11, 16));
    assert.equal((await exec.post(`/admin/campaigns/${cSch}/pause`)).status, 403);

    // ---- automation workflow: new website lead → welcome e-mail → wait → follow-up task
    assert.equal((await mkt.post('/admin/automations', { name: 'Bad', trigger_type: 'lead_created', steps: [{ type: 'wait', minutes: 5 }] })).status, 422);
    const wf = ok(await mkt.post('/admin/automations', { name: 'Welcome New Leads', trigger_type: 'lead_created', trigger_config: {}, steps: [{ type: 'send', template_id: tEmail }, { type: 'wait', minutes: 60 }, { type: 'task', title: 'Call {{name}} back', task_type: 'call', due_hours: 2 }] })).id;
    ok(await mkt.patch(`/admin/automations/${wf}`, { enabled: true }));
    const before = mails.length;
    const nl = ok(await admin.post('/admin/leads', { name: 'Auto Lead', phone: '9700000009', email: 'auto@example.com' })).id;
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(mails.length, before + 1, 'the welcome e-mail went out at once');
    let runRow = await db.one('SELECT * FROM automation_runs WHERE automation_id = :a AND lead_id = :l', { a: wf, l: nl });
    assert.equal(runRow.status, 'waiting');
    assert.equal(Number(runRow.step_index), 2);
    await db.run(`UPDATE automation_runs SET next_run_at = ist_now() - INTERVAL '1 minute' WHERE id = :id`, { id: runRow.id });
    await Auto.processDue();
    runRow = await db.one('SELECT * FROM automation_runs WHERE id = :id', { id: runRow.id });
    assert.equal(runRow.status, 'completed');
    assert.ok(await db.value(`SELECT 1 FROM tasks WHERE lead_id = :l AND task_type = 'call'`, { l: nl }));
    // once per lead per event; switching off cancels waiting runs
    await Auto.fire('lead_created', nl, 'new');
    assert.equal(Number(await db.value('SELECT COUNT(*) FROM automation_runs WHERE automation_id = :a AND lead_id = :l', { a: wf, l: nl })), 1);
    const wf2 = ok(await mkt.post('/admin/automations', { name: 'Stage Nudge', trigger_type: 'stage_changed', trigger_config: { stage_id: await db.value("SELECT id FROM pipeline_stages WHERE kind = 'open' ORDER BY sort_order OFFSET 1 LIMIT 1") }, steps: [{ type: 'wait', minutes: 30 }, { type: 'notify', to: 'owner', message: 'Follow up with {{name}}' }], enabled: true })).id;
    const st2 = await db.value("SELECT id FROM pipeline_stages WHERE kind = 'open' ORDER BY sort_order OFFSET 1 LIMIT 1");
    ok(await admin.patch(`/admin/leads/${nl}`, { stage_id: st2 }));
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(await db.value('SELECT status FROM automation_runs WHERE automation_id = :a AND lead_id = :l', { a: wf2, l: nl }), 'waiting');
    ok(await mkt.patch(`/admin/automations/${wf2}`, { enabled: false }));
    assert.equal(await db.value('SELECT status FROM automation_runs WHERE automation_id = :a AND lead_id = :l', { a: wf2, l: nl }), 'cancelled');

    // ---- analytics
    const an = ok(await mkt.get('/admin/campaigns/analytics?days=30'));
    const em = an.channels.find((c) => c.channel === 'email');
    assert.ok(em.sent >= 3 && em.read === 1 && em.clicked === 1);
    assert.ok(an.campaigns.some((c) => c.name === 'Weekend Calls' && c.answered === 1));
    assert.ok(an.automations.some((a) => a.name === 'Welcome New Leads' && a.sent === 1));
    assert.ok(an.optouts >= 2);
    assert.equal((await ok(await admin.get('/admin/campaigns?channel=sms')).items.length) >= 1, true);
    Prov.setMailTransport(undefined);
    void mk;
  });

  console.log(`\n${passed} groups passed`);
} finally {
  server.close();
  await db.closePool();
}
