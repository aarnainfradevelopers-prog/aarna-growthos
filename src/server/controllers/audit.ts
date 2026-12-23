import { all, decodeJson } from '../core/db.js';
import type { Req } from '../core/http.js';
import * as ListQuery from '../services/listQuery.js';

export async function index(req: Req) {
  const where: string[] = [];
  const params: Record<string, unknown> = {};
  ListQuery.search(req, ['a.summary', 'a.user_name', 'a.record_id'], where, params);
  const module = req.query('module');
  if (/^[a-z_]{2,40}$/.test(module)) {
    where.push('a.module = :m');
    params.m = module;
  }
  ListQuery.intFilter(req, 'user', 'a.user_id', where, params);
  ListQuery.dateFilter(req, 'a.created_at', where, params);
  const result = await ListQuery.paginate(req, 'SELECT a.* FROM audit_logs a', where, params, 'a.created_at DESC, a.id DESC', (r) => ({
    id: Number(r.id), user: r.user_name, action: r.action, module: r.module, recordId: r.record_id, summary: r.summary,
    changes: decodeJson(r.changes, null), ip: r.ip_address, createdAt: r.created_at,
  }));
  return { ...result, modules: (await all('SELECT DISTINCT module FROM audit_logs ORDER BY module')).map((r) => r.module) };
}
