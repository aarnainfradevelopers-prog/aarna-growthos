import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser } from '../core/context.js';
import { all, insert, nowSql, one, run, update, value, type Params } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import { hashPassword, passwordProblem } from '../core/password.js';
import { sqlToMs } from '../core/db.js';
import * as V from '../core/validator.js';
import * as ListQuery from '../services/listQuery.js';

/** Users (staff accounts). Only a Super Admin can create, promote or demote Super Admins. */

const SELECT = `SELECT u.id, u.name, u.email, u.phone, u.designation, u.is_active, u.last_login_at, u.created_at, u.locked_until, u.role_id, u.team_id,
    r.slug AS role, r.name AS role_name, t.name AS team_name
  FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN teams t ON t.id = u.team_id`;

const present = (u: Record<string, any>) => ({
  id: Number(u.id), name: u.name, email: u.email, phone: u.phone, designation: u.designation, is_active: !!u.is_active,
  role_id: Number(u.role_id), role: u.role, role_name: u.role_name, team_id: u.team_id === null ? null : Number(u.team_id), team_name: u.team_name,
  last_login_at: u.last_login_at, created_at: u.created_at, locked: u.locked_until !== null && sqlToMs(u.locked_until) > Date.now(),
});

export async function index(req: Req) {
  const where = ['u.deleted_at IS NULL'];
  const params: Params = {};
  ListQuery.search(req, ['u.name', 'u.email', 'u.phone'], where, params);
  ListQuery.intFilter(req, 'role', 'u.role_id', where, params);
  ListQuery.intFilter(req, 'team', 'u.team_id', where, params);
  const active = req.query('active');
  if (active === '1' || active === '0') where.push(`u.is_active = ${active}`);
  return ListQuery.paginate(req, SELECT, where, params, ({ name: 'u.name', recent: 'u.last_login_at DESC NULLS LAST', newest: 'u.created_at DESC' } as Record<string, string>)[req.query('sort')] ?? 'u.name', present);
}

async function roleById(id: unknown) {
  const r = await one('SELECT id, slug, name FROM roles WHERE id = :id', { id });
  if (!r) throw HttpError.validation({ role_id: 'Choose A Role.' });
  return r;
}

export async function create(req: Req) {
  const me = currentUser()!;
  const body = await req.json();
  const d = V.check(body, { name: 'required|string:120', email: 'required|email', phone: 'phone', designation: 'string:80', role_id: 'required|int', team_id: 'int', password: 'required|text:200' });
  const problem = passwordProblem(String(body.password), d.email);
  if (problem) throw HttpError.validation({ password: problem });
  const role = await roleById(d.role_id);
  if (role.slug === 'super_admin' && me.role_slug !== 'super_admin') throw HttpError.forbidden();
  if (d.team_id && !(await value('SELECT 1 FROM teams WHERE id = :id AND deleted_at IS NULL', { id: d.team_id }))) throw HttpError.validation({ team_id: 'Choose An Existing Team.' });
  if (await value('SELECT 1 FROM users WHERE lower(email) = :e', { e: d.email })) throw HttpError.validation({ email: 'A User With This Email Already Exists.' });
  const id = await insert('users', {
    name: d.name, email: d.email, phone: d.phone ?? null, designation: d.designation ?? null, role_id: role.id, team_id: d.team_id ?? null,
    password_hash: await hashPassword(String(body.password)), password_changed_at: nowSql(),
  });
  await Audit.log('created', 'users', String(id), `Created User ${d.name} (${role.name})`);
  return { id };
}

async function superAdminCount(): Promise<number> {
  return Number(await value("SELECT COUNT(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.slug = 'super_admin' AND u.is_active = 1 AND u.deleted_at IS NULL"));
}

export async function updateUser(req: Req) {
  const id = Number(req.params.id);
  const me = currentUser()!;
  const u = await one('SELECT u.*, r.slug AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = :id AND u.deleted_at IS NULL', { id });
  if (!u) throw HttpError.notFound('User');
  const body = await req.json();
  const d = V.check(body, { name: 'string:120', phone: 'phone', designation: 'string:80', is_active: 'bool', role_id: 'int', team_id: 'int', password: 'text:200', unlock: 'bool' });
  const patch: Record<string, unknown> = {};
  for (const k of ['name', 'phone', 'designation']) if (k in d) patch[k] = d[k];
  if ('team_id' in d) {
    if (d.team_id && !(await value('SELECT 1 FROM teams WHERE id = :id AND deleted_at IS NULL', { id: d.team_id }))) throw HttpError.validation({ team_id: 'Choose An Existing Team.' });
    patch.team_id = d.team_id;
  }
  if (d.role_id && Number(d.role_id) !== Number(u.role_id)) {
    const role = await roleById(d.role_id);
    if (id === me.id) throw new HttpError(422, 'You Cannot Change Your Own Role. Ask Another Super Admin.');
    if ((role.slug === 'super_admin' || u.role === 'super_admin') && me.role_slug !== 'super_admin') throw HttpError.forbidden();
    if (u.role === 'super_admin' && (await superAdminCount()) <= 1) throw new HttpError(422, 'Keep At Least One Active Super Admin.');
    patch.role_id = role.id;
  }
  if (typeof d.is_active === 'boolean' && d.is_active !== !!u.is_active) {
    if (id === me.id) throw new HttpError(422, 'You Cannot Deactivate Yourself.');
    if (!d.is_active && u.role === 'super_admin' && (await superAdminCount()) <= 1) throw new HttpError(422, 'Keep At Least One Active Super Admin.');
    if (u.role === 'super_admin' && me.role_slug !== 'super_admin') throw HttpError.forbidden();
    patch.is_active = d.is_active ? 1 : 0;
  }
  if (d.unlock) Object.assign(patch, { locked_until: null, failed_logins: 0 });
  if (d.password) {
    if (u.role === 'super_admin' && me.role_slug !== 'super_admin' && id !== me.id) throw HttpError.forbidden();
    const problem = passwordProblem(d.password, u.email);
    if (problem) throw HttpError.validation({ password: problem });
    Object.assign(patch, { password_hash: await hashPassword(d.password), password_changed_at: nowSql() });
  }
  if (!Object.keys(patch).length) return { ok: true };
  await update('users', id, patch);
  if (patch.password_hash || patch.role_id || patch.is_active === 0) await run('DELETE FROM user_sessions WHERE user_id = :id', { id }); // force re-login
  const logged: Record<string, unknown> = { ...patch };
  if (logged.password_hash) {
    delete logged.password_hash;
    delete logged.password_changed_at;
    logged.password = '(reset)';
  }
  await Audit.log('updated', 'users', String(id), `Updated User ${u.name}`, Audit.diff(u, logged));
  return { ok: true };
}

export async function destroy(req: Req) {
  const id = Number(req.params.id);
  const me = currentUser()!;
  const u = await one('SELECT u.name, r.slug AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = :id AND u.deleted_at IS NULL', { id });
  if (!u) throw HttpError.notFound('User');
  if (id === me.id) throw new HttpError(422, 'You Cannot Delete Your Own Account.');
  if (u.role === 'super_admin' && me.role_slug !== 'super_admin') throw HttpError.forbidden();
  if (u.role === 'super_admin' && (await superAdminCount()) <= 1) throw new HttpError(422, 'Keep At Least One Active Super Admin.');
  await run("UPDATE users SET deleted_at = NOW(), is_active = 0, email = email || '.deleted.' || id WHERE id = :id", { id });
  await run('DELETE FROM user_sessions WHERE user_id = :id', { id });
  await Audit.log('deleted', 'users', String(id), `Deleted User ${u.name}`);
  return { ok: true };
}

/** GET /admin/options — small lists every signed-in user needs for dropdowns and filters. */
export async function options() {
  const me = currentUser()!;
  const out: Record<string, unknown> = {
    users: (await all('SELECT id, name, team_id FROM users WHERE is_active = 1 AND deleted_at IS NULL ORDER BY name')).map((u) => ({ id: Number(u.id), name: u.name, team_id: u.team_id === null ? null : Number(u.team_id) })),
    stages: (await all('SELECT id, name, kind, color, probability FROM pipeline_stages WHERE is_active = 1 ORDER BY sort_order, id')).map((s) => ({ ...s, id: Number(s.id), probability: Number(s.probability) })),
    sources: (await all('SELECT id, name FROM lead_sources WHERE is_active = 1 ORDER BY sort_order, name')).map((s) => ({ id: Number(s.id), name: s.name })),
    projects: (await all('SELECT id, name, status FROM projects WHERE deleted_at IS NULL ORDER BY name')).map((p) => ({ id: Number(p.id), name: p.name, status: p.status })),
    teams: (await all('SELECT id, name FROM teams WHERE deleted_at IS NULL ORDER BY name')).map((t) => ({ id: Number(t.id), name: t.name })),
  };
  if (can(me, 'users.view') || can(me, 'roles.manage')) out.roles = (await all('SELECT id, slug, name FROM roles ORDER BY id')).map((r) => ({ ...r, id: Number(r.id) }));
  return out;
}
