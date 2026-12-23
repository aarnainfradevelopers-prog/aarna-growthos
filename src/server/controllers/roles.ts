import * as Audit from '../core/audit.js';
import { all, insert, one, run, transaction, update, value } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import * as V from '../core/validator.js';

/** User roles & permissions. Super Admin is built in: it always holds every permission and cannot be edited. */

export async function index() {
  const roles = await all(`SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id AND u.deleted_at IS NULL) AS users FROM roles r ORDER BY r.id`);
  const perms = await all('SELECT id, slug, module, label FROM permissions ORDER BY sort_order, id');
  const links = await all('SELECT role_id, permission_id FROM role_permissions');
  return {
    roles: roles.map((r) => ({
      id: Number(r.id), slug: r.slug, name: r.name, description: r.description, is_system: !!r.is_system, users: Number(r.users),
      permissions: r.slug === 'super_admin' ? perms.map((p) => p.slug) : links.filter((l) => Number(l.role_id) === Number(r.id)).map((l) => perms.find((p) => Number(p.id) === Number(l.permission_id))?.slug).filter(Boolean),
    })),
    permissions: perms.map((p) => ({ id: Number(p.id), slug: p.slug, module: p.module, label: p.label })),
  };
}

async function setPermissions(roleId: number, slugs: unknown) {
  if (!Array.isArray(slugs)) throw HttpError.validation({ permissions: 'Send The Permissions As A List.' });
  const known = new Map((await all('SELECT id, slug FROM permissions')).map((p) => [String(p.slug), Number(p.id)]));
  const ids = [...new Set(slugs.map(String))].map((s) => known.get(s)).filter((x): x is number => !!x);
  await run('DELETE FROM role_permissions WHERE role_id = :r', { r: roleId });
  for (const pid of ids) await insert('role_permissions', { role_id: roleId, permission_id: pid });
  return ids.length;
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 39) || 'role';

export async function create(req: Req) {
  const body = await req.json();
  const d = V.check(body, { name: 'required|string:60', description: 'string:255' });
  let slug = slugify(d.name);
  if (!/^[a-z]/.test(slug)) slug = `r_${slug}`.slice(0, 39);
  if (await value('SELECT 1 FROM roles WHERE slug = :s OR lower(name) = lower(:n)', { s: slug, n: d.name })) throw HttpError.validation({ name: 'A role with this name already exists.' });
  const id = await transaction(async () => {
    const rid = await insert('roles', { slug, name: d.name, description: d.description ?? null });
    await setPermissions(rid, body.permissions ?? []);
    return rid;
  });
  await Audit.log('created', 'roles', String(id), `Created Role ${d.name}`);
  return { id };
}

export async function updateRole(req: Req) {
  const id = Number(req.params.id);
  const role = await one('SELECT * FROM roles WHERE id = :id', { id });
  if (!role) throw HttpError.notFound('Role');
  if (role.slug === 'super_admin') throw new HttpError(422, 'Super Admin Always Has Every Permission And Cannot Be Changed.');
  const body = await req.json();
  const d = V.check(body, { name: 'string:60', description: 'string:255' });
  if (d.name && (await value('SELECT 1 FROM roles WHERE lower(name) = lower(:n) AND id <> :id', { n: d.name, id }))) throw HttpError.validation({ name: 'A role with this name already exists.' });
  const before = (await all('SELECT p.slug FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = :id', { id })).map((r) => r.slug).sort();
  let count: number | null = null;
  await transaction(async () => {
    if (d.name || 'description' in d) await update('roles', id, { ...(d.name ? { name: d.name } : {}), ...('description' in d ? { description: d.description } : {}) });
    if ('permissions' in body) count = await setPermissions(id, body.permissions);
  });
  if (count !== null) await run('DELETE FROM user_sessions WHERE user_id IN (SELECT id FROM users WHERE role_id = :id)', { id }).catch(() => undefined);
  const after = (await all('SELECT p.slug FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = :id', { id })).map((r) => r.slug).sort();
  const added = after.filter((s) => !before.includes(s));
  const removed = before.filter((s) => !after.includes(s));
  await Audit.log('updated', 'roles', String(id), `Updated Role ${d.name ?? role.name}${count !== null ? ` (${count} permissions)` : ''}`,
    { ...(added.length ? { added: ['', added.join(', ')] as [unknown, unknown] } : {}), ...(removed.length ? { removed: [removed.join(', '), ''] as [unknown, unknown] } : {}), ...(d.name && d.name !== role.name ? { name: [role.name, d.name] as [unknown, unknown] } : {}) });
  return { ok: true, signedOut: count !== null };
}

export async function destroy(req: Req) {
  const id = Number(req.params.id);
  const role = await one('SELECT * FROM roles WHERE id = :id', { id });
  if (!role) throw HttpError.notFound('Role');
  if (role.is_system) throw new HttpError(422, 'Built-In Roles Cannot Be Deleted.');
  if (Number(await value('SELECT COUNT(*) FROM users WHERE role_id = :id AND deleted_at IS NULL', { id })) > 0) throw new HttpError(422, 'Move The Users In This Role To Another Role First.');
  await run('DELETE FROM roles WHERE id = :id', { id });
  await Audit.log('deleted', 'roles', String(id), `Deleted Role ${role.name}`);
  return { ok: true };
}
