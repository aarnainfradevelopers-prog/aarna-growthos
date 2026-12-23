import { insert } from './db.js';
import { ctx } from './context.js';

export type Changes = Record<string, [unknown, unknown]>;

export async function log(action: string, module: string, recordId: string | null, summary: string, changes?: Changes | null, actor?: { id: number | null; name: string }): Promise<void> {
  try {
    const c = ctx();
    const user = actor ?? (c.user ? { id: c.user.id, name: c.user.name } : null);
    await insert('audit_logs', {
      user_id: user?.id ?? null,
      user_name: user?.name ?? 'System',
      action,
      module,
      record_id: recordId,
      summary: summary.slice(0, 255),
      changes: changes && Object.keys(changes).length ? changes : null,
      ip_address: c.ip,
    });
  } catch (e) {
    console.error('[aarna] audit log failed:', (e as Error).message);
  }
}

const norm = (x: unknown) => (x !== null && typeof x === 'object' ? JSON.stringify(x) : x === null || x === undefined ? '' : String(x));
const clip = (x: unknown) => (typeof x === 'string' && x.length > 200 ? x.slice(0, 200) + '…' : x);

/** Field-level diff limited to the keys in `after`. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>): Changes {
  const out: Changes = {};
  for (const [k, v] of Object.entries(after)) {
    if (norm(before[k]) !== norm(v)) out[k] = [clip(before[k] ?? null), clip(v)];
  }
  return out;
}
