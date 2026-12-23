import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser, type AdminUser } from '../core/context.js';
import { all, insert, one, run, update, value, type Params, type Row } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import { HANDLED, type Req } from '../core/http.js';
import type { Router } from '../core/router.js';
import * as V from '../core/validator.js';
import * as Exporter from '../services/exporter.js';
import * as ListQuery from '../services/listQuery.js';

/**
 * Declarative CRUD for the CRM's modules. A Resource describes one table; the engine turns it into
 *   GET    /admin/{name}            list   — search (?q=), filters, sort (?sort=), pagination (?page=&perPage=)
 *   GET    /admin/{name}/export     CSV / Excel of the current filters (?format=csv|xlsx)
 *   GET    /admin/{name}/{id}       one record (+ optional related data)
 *   POST   /admin/{name}            create  — validated against `fields`
 *   PATCH  /admin/{name}/{id}       update  — only the fields sent are changed
 *   DELETE /admin/{name}/{id}       delete  — soft delete (deleted_at) unless softDelete is false
 * Every route names its permission (enforced by the router before the handler runs). Records owned by other users
 * are hidden from roles without the resource's "view_all" permission when the resource declares a `scope`.
 * Database constraint errors become friendly field messages.
 */

export type Ctx = { user: AdminUser; id?: number; before?: Row | null };

export interface Filter {
  /** Column (with alias) compared against the query parameter. */
  col: string;
  kind: 'enum' | 'int' | 'bool' | 'range' | 'me' | 'sql' | 'gte' | 'lte';
  values?: readonly string[];
  /** kind 'sql': maps a value to a WHERE fragment (named params must start with __x_). */
  sql?: (v: string, user: AdminUser) => [string, Params] | null;
}

export interface Resource {
  name: string;
  table: string;
  /** Singular, human: "lead", "site visit". */
  label: string;
  perms: { view: string | null; create: string; edit: string; delete: string; export?: string };
  /** SELECT … FROM <table> t [JOIN …] — the main table must be aliased t. */
  select: string;
  /** Writable columns → validator rules. */
  fields: Record<string, string>;
  required: string[];
  search: string[];
  filters?: Record<string, Filter>;
  sorts: Record<string, string>;
  defaultSort: string;
  softDelete?: boolean;
  /** Extra conditions always applied (e.g. hide rows whose parent was deleted). */
  where?: string[];
  /** Hide other users' rows unless the user holds `perm`. */
  scope?: { perm: string; cols: string[] };
  /** Columns returned as numbers (numeric/bigint come back from Postgres as strings). */
  numbers?: string[];
  title: (row: Row) => string;
  /** Lookup endpoint (search-as-you-type selects): SQL over the list query's output columns, aliased t. */
  lookup?: { label: string; sub?: string; where?: string; /** Everyone with the view permission can pick from all rows (not only their own). */ unscoped?: boolean };
  prepare?: (data: Record<string, any>, ctx: Ctx) => Promise<Record<string, any>> | Record<string, any>;
  afterWrite?: (id: number, data: Record<string, any>, ctx: Ctx) => Promise<void>;
  /** Return a message to block deletion. */
  guardDelete?: (row: Row) => Promise<string | null>;
  afterDelete?: (row: Row) => Promise<void>;
  /** Extra data for the detail view. */
  detail?: (row: Row, user: AdminUser) => Promise<Record<string, unknown>>;
  exportCols?: [string, (r: Row) => unknown][];
  /** Friendly messages for named unique constraints. */
  unique?: Record<string, [string, string]>;
  createdBy?: boolean;
  /** Sensitive columns (salary, bank, PAN): hidden from users without `view`, writable only with `edit`, masked in the audit log. */
  restricted?: { view: string; edit: string; fields: string[] };
  /** Log which fields changed but never their values (e.g. salary structures). */
  maskAudit?: boolean;
}

const user = () => currentUser()!;

function scopeWhere(r: Resource, where: string[], params: Params) {
  if (!r.scope || can(user(), r.scope.perm)) return;
  where.push('(' + r.scope.cols.map((c) => `${c} = :__me`).join(' OR ') + ')');
  params.__me = user().id;
}

function baseWhere(r: Resource): string[] {
  return [...(r.softDelete === false ? [] : ['t.deleted_at IS NULL']), ...(r.where ?? [])];
}

export function present(r: Resource, row: Row): Row {
  const out: Row = { ...row };
  if (r.restricted && !can(currentUser(), r.restricted.view)) for (const f of r.restricted.fields) delete out[f];
  for (const k of Object.keys(out)) {
    if ((k === 'id' || k.endsWith('_id')) && out[k] !== null && out[k] !== undefined && /^\d+$/.test(String(out[k]))) out[k] = Number(out[k]);
  }
  for (const k of r.numbers ?? []) if (out[k] !== null && out[k] !== undefined) out[k] = Number(out[k]);
  delete out.deleted_at;
  return out;
}

function applyFilters(req: Req, r: Resource, where: string[], params: Params) {
  for (const [key, f] of Object.entries(r.filters ?? {})) {
    const v = req.query(key);
    if (!v && f.kind !== 'range') continue;
    switch (f.kind) {
      case 'enum':
        if (f.values?.includes(v)) {
          where.push(`${f.col} = :__f_${key}`);
          params[`__f_${key}`] = v;
        }
        break;
      case 'int':
        if (v === 'none') where.push(`${f.col} IS NULL`);
        else if (/^\d+$/.test(v)) {
          where.push(`${f.col} = :__f_${key}`);
          params[`__f_${key}`] = Number(v);
        }
        break;
      case 'bool':
        if (v === '1' || v === '0') where.push(`${f.col} = ${v === '1' ? 1 : 0}`);
        break;
      case 'gte':
      case 'lte': {
        const num = Number(v.replace(/[₹,\s]/g, ''));
        if (Number.isFinite(num) && num >= 0) {
          where.push(`${f.col} ${f.kind === 'gte' ? '>=' : '<='} :__f_${key}`);
          params[`__f_${key}`] = num;
        }
        break;
      }
      case 'me':
        if (v === 'me') {
          where.push(`${f.col} = :__f_${key}`);
          params[`__f_${key}`] = user().id;
        } else if (v === 'none') where.push(`${f.col} IS NULL`);
        else if (/^\d+$/.test(v)) {
          where.push(`${f.col} = :__f_${key}`);
          params[`__f_${key}`] = Number(v);
        }
        break;
      case 'range': {
        const label = req.query('range');
        if (label && label !== 'all') {
          const rg = ListQuery.range(req);
          where.push(`${f.col} BETWEEN :__rf AND :__rt`);
          params.__rf = rg.from;
          params.__rt = rg.to;
        }
        break;
      }
      case 'sql': {
        const frag = f.sql?.(v, user());
        if (frag) {
          where.push(frag[0]);
          Object.assign(params, frag[1]);
        }
        break;
      }
    }
  }
}

/** Audit diff with sensitive values replaced. */
function auditChanges(r: Resource, before: Row, data: Row) {
  const changes = Audit.diff(before, data);
  for (const k of Object.keys(changes)) if (r.maskAudit || r.restricted?.fields.includes(k)) changes[k] = ['•••', '•••'];
  return changes;
}

function guardRestricted(r: Resource, data: Row, before?: Row | null) {
  if (!r.restricted || can(user(), r.restricted.edit)) return;
  for (const f of r.restricted.fields) {
    if (!(f in data)) continue;
    if (before && String(before[f] ?? '') === String(data[f] ?? '')) continue;
    if (!before && (data[f] === null || data[f] === '')) continue;
    throw new HttpError(403, 'Your Role Can’t Change Salary, Bank Or Tax Details.', {}, 'forbidden');
  }
}

export function query(req: Req, r: Resource): { where: string[]; params: Params; order: string } {
  const where = baseWhere(r);
  const params: Params = {};
  scopeWhere(r, where, params);
  ListQuery.search(req, r.search, where, params);
  applyFilters(req, r, where, params);
  const order = r.sorts[req.query('sort')] ?? r.defaultSort;
  return { where, params, order };
}

async function find(r: Resource, id: number): Promise<Row> {
  if (!Number.isInteger(id) || id <= 0) throw HttpError.notFound(cap(r.label));
  const where = [...baseWhere(r), 't.id = :__id'];
  const params: Params = { __id: id };
  scopeWhere(r, where, params);
  const row = await one(`${r.select} WHERE ${where.join(' AND ')}`, params);
  if (!row) throw HttpError.notFound(cap(r.label));
  return row;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Turns Postgres constraint errors into 422s with a message the user can act on. */
export function friendly(r: Pick<Resource, 'unique' | 'label'>, e: unknown): never {
  const err = e as { code?: string; constraint?: string; detail?: string };
  if (err.code === '23505') {
    const u = err.constraint && r.unique?.[err.constraint];
    if (u) throw HttpError.validation({ [u[0]]: u[1] });
    throw new HttpError(409, `This ${r.label} Duplicates An Existing Record.`);
  }
  if (err.code === '23503') throw new HttpError(422, 'One Of The Selected Linked Records No Longer Exists, Or This Record Is Still In Use Elsewhere.', {}, 'foreign_key');
  if (err.code === '23514') throw new HttpError(422, `Some Values Are Out Of Range For This ${r.label}. Check amounts, dates and choices.`, {}, 'check');
  throw e;
}

export function handlers(r: Resource) {
  return {
    async list(req: Req) {
      const { where, params, order } = query(req, r);
      return ListQuery.paginate(req, r.select, where, params, order, (row) => present(r, row));
    },

    async exportList(req: Req) {
      const { where, params, order } = query(req, r);
      const rows = await all(`${r.select}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT 20000`, params);
      const cols = r.exportCols ?? [];
      await Audit.log('exported', r.name, null, `Exported ${rows.length} ${r.label} Record(s)`);
      Exporter.send(req.res, req.query('format', 'csv'), r.name, cols.map((c) => c[0]), rows.map((row) => cols.map((c) => c[1](row))));
      return HANDLED;
    },

    async show(req: Req) {
      const row = await find(r, Number(req.params.id));
      return { item: present(r, row), ...(r.detail ? await r.detail(row, user()) : {}) };
    },

    async create(req: Req) {
      const rules: Record<string, string> = { ...r.fields };
      for (const k of r.required) rules[k] = `required|${rules[k]}`;
      let data = V.check(await req.json(), rules);
      guardRestricted(r, data);
      const ctx: Ctx = { user: user() };
      if (r.prepare) data = await r.prepare(data, ctx);
      if (r.createdBy !== false) data.created_by = user().id;
      let id: number;
      try {
        id = await insert(r.table, data);
      } catch (e) {
        friendly(r, e);
      }
      await Audit.log('created', r.name, String(id), `Created ${r.label}: ${r.title({ ...data, id }).slice(0, 120)}`);
      if (r.afterWrite) await r.afterWrite(id, data, ctx);
      return { id, item: present(r, await find(r, id)) };
    },

    async update(req: Req) {
      const id = Number(req.params.id);
      const before = await find(r, id);
      let data = V.check(await req.json(), r.fields);
      guardRestricted(r, data, before);
      for (const k of r.required) if (k in data && (data[k] === null || data[k] === '')) throw HttpError.validation({ [k]: 'This Field Is Required.' });
      const ctx: Ctx = { user: user(), id, before };
      if (r.prepare) data = await r.prepare(data, ctx);
      delete data.created_by;
      try {
        await update(r.table, id, data);
      } catch (e) {
        friendly(r, e);
      }
      const changes = auditChanges(r, before, data);
      if (Object.keys(changes).length) await Audit.log('updated', r.name, String(id), `Updated ${r.label}: ${r.title(before).slice(0, 120)}`, changes);
      if (r.afterWrite) await r.afterWrite(id, data, ctx);
      return { item: present(r, await find(r, id)) };
    },

    async remove(req: Req) {
      const id = Number(req.params.id);
      const row = await find(r, id);
      const block = r.guardDelete ? await r.guardDelete(row) : null;
      if (block) throw new HttpError(422, block, {}, 'in_use');
      try {
        if (r.softDelete === false) await run(`DELETE FROM "${r.table}" WHERE id = :id`, { id });
        else await run(`UPDATE "${r.table}" SET deleted_at = NOW() WHERE id = :id`, { id });
      } catch (e) {
        friendly(r, e);
      }
      await Audit.log('deleted', r.name, String(id), `Deleted ${r.label}: ${r.title(row).slice(0, 120)}`);
      if (r.afterDelete) await r.afterDelete(row);
      return { ok: true };
    },

    /** Search-as-you-type options: ?q= text, or ?id= to resolve one value. */
    async lookup(req: Req) {
      if (!r.lookup) throw HttpError.notFound('Lookup');
      const where = baseWhere(r);
      const params: Params = {};
      if (!r.lookup.unscoped) scopeWhere(r, where, params);
      const id = req.query('id');
      if (/^\d+$/.test(id)) {
        // Resolving the label of a value already saved: show it even if it no longer matches lookup.where.
        where.push('t.id = :__id');
        params.__id = Number(id);
      } else {
        if (r.lookup.where) where.push(r.lookup.where);
        ListQuery.search(req, r.search, where, params);
        applyFilters(req, r, where, params);
      }
      const rows = await all(
        `SELECT t.id, ${r.lookup.label} AS label${r.lookup.sub ? `, ${r.lookup.sub} AS sub` : ''} FROM (${r.select} WHERE ${where.join(' AND ')}) t ORDER BY label LIMIT 25`,
        params,
      );
      return { options: rows.map((x) => ({ id: Number(x.id), label: String(x.label ?? ''), sub: x.sub ?? null })) };
    },
  };
}

/** Registers the routes for a resource. `skip` leaves out handlers a module replaces with its own. */
export function mount(router: Router, r: Resource, skip: ('create' | 'update' | 'remove')[] = []) {
  const h = handlers(r);
  const base = `/admin/${r.name}`;
  router.admin('GET', base, h.list, r.perms.view);
  router.admin('GET', `${base}/export`, h.exportList, r.perms.export ?? r.perms.view);
  if (r.lookup) router.admin('GET', `${base}/lookup`, h.lookup, r.perms.view);
  router.admin('GET', `${base}/{id}`, h.show, r.perms.view);
  if (!skip.includes('create')) router.admin('POST', base, h.create, r.perms.create);
  if (!skip.includes('update')) router.admin('PATCH', `${base}/{id}`, h.update, r.perms.edit);
  if (!skip.includes('remove')) router.admin('DELETE', `${base}/{id}`, h.remove, r.perms.delete);
  return h;
}

/** Small helpers shared by resource definitions. */
export const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export async function exists(table: string, id: unknown, extra = 'deleted_at IS NULL'): Promise<boolean> {
  if (id === null || id === undefined) return true;
  return !!(await value(`SELECT 1 FROM "${table}" WHERE id = :id${extra ? ` AND ${extra}` : ''}`, { id }));
}
export async function requireRef(field: string, table: string, id: unknown, label: string, extra?: string) {
  if (!(await exists(table, id, extra))) throw HttpError.validation({ [field]: `Choose An Existing ${label}.` });
}
export { all, one, run, value, insert, update };
