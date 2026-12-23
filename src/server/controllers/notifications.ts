import { currentUser } from '../core/context.js';
import { run, value, type Params } from '../core/db.js';
import type { Req } from '../core/http.js';
import * as ListQuery from '../services/listQuery.js';

/** The signed-in user's own notifications (nobody can read anyone else's). */

export async function index(req: Req) {
  const me = currentUser()!;
  const where = ['n.user_id = :me'];
  const params: Params = { me: me.id };
  if (req.query('unread') === '1') where.push('n.read_at IS NULL');
  const type = req.query('type');
  if (/^[a-z_]{2,30}$/.test(type)) {
    where.push('n.type = :type');
    params.type = type;
  }
  ListQuery.search(req, ['n.title', 'n.body'], where, params);
  const page = await ListQuery.paginate(req, 'SELECT n.* FROM notifications n', where, params, 'n.created_at DESC, n.id DESC', (r) => ({
    id: Number(r.id), type: r.type, title: r.title, body: r.body, link: r.link, is_read: r.read_at !== null, created_at: r.created_at,
  }));
  const unread = Number(await value('SELECT COUNT(*) FROM notifications WHERE user_id = :me AND read_at IS NULL', { me: me.id }));
  return { ...page, unread };
}

/** POST /admin/notifications/read — {ids: number[] | 'all'} */
export async function markRead(req: Req) {
  const me = currentUser()!;
  const ids = await req.input<unknown>('ids');
  if (ids === 'all') await run('UPDATE notifications SET read_at = NOW() WHERE user_id = :me AND read_at IS NULL', { me: me.id });
  else if (Array.isArray(ids)) {
    for (const id of ids.slice(0, 500)) if (Number.isInteger(Number(id))) await run('UPDATE notifications SET read_at = COALESCE(read_at, NOW()) WHERE id = :id AND user_id = :me', { id: Number(id), me: me.id });
  }
  return { ok: true };
}

/** POST /admin/notifications/unread — {ids} */
export async function markUnread(req: Req) {
  const me = currentUser()!;
  const ids = await req.input<unknown>('ids');
  if (Array.isArray(ids)) for (const id of ids.slice(0, 500)) await run('UPDATE notifications SET read_at = NULL WHERE id = :id AND user_id = :me', { id: Number(id), me: me.id });
  return { ok: true };
}

export async function destroy(req: Req) {
  const me = currentUser()!;
  await run('DELETE FROM notifications WHERE id = :id AND user_id = :me', { id: Number(req.params.id), me: me.id });
  return { ok: true };
}

/** DELETE /admin/notifications — clears all read notifications. */
export async function clearRead() {
  const me = currentUser()!;
  const r = await run('DELETE FROM notifications WHERE user_id = :me AND read_at IS NOT NULL', { me: me.id });
  return { ok: true, removed: r.affectedRows };
}
