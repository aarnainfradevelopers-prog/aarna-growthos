import { all, value, type Params, type Row } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import { isValidDate, todayIst } from '../core/dates.js';
import type { Req } from '../core/http.js';

export interface Range { from: string; to: string; label: string; days: number }

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Resolves ?range=7d|30d|90d|year|all|custom&from=&to= (IST calendar days). */
export function range(req: Req, fallback = '30d'): Range {
  const label = req.query('range', fallback) || fallback;
  const today = todayIst();
  let from: string;
  let to = today;
  switch (label) {
    case 'all': from = '2015-01-01'; break;
    case 'month': from = `${today.slice(0, 7)}-01`; break;
    case '7d': case '30d': case '90d': case '365d': from = addDays(today, -(parseInt(label, 10) - 1)); break;
    case 'year': from = `${today.slice(0, 4)}-01-01`; break;
    case 'custom': {
      const f = req.query('from');
      const t = req.query('to');
      if (!isValidDate(f) || !isValidDate(t) || f > t) throw HttpError.validation({ range: 'Choose A Valid Start And End Date.' });
      if (dayDiff(f, t) > 731) throw HttpError.validation({ range: 'Custom Ranges Can Cover Up To Two Years.' });
      from = f;
      to = t;
      break;
    }
    default: throw HttpError.validation({ range: 'Unknown Date Range.' });
  }
  return { from: `${from} 00:00:00`, to: `${to} 23:59:59`, label, days: dayDiff(from, to) + 1 };
}

export interface Paged<T> { items: T[]; total: number; page: number; perPage: number }

export async function paginate<T = Row>(req: Req, select: string, where: string[], params: Params, orderBy: string, map?: (r: Row) => T): Promise<Paged<T>> {
  const page = req.queryInt('page', 1);
  const perPage = req.queryInt('perPage', 25, 5, 100);
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const total = Number(await value(`SELECT COUNT(*) AS c FROM (${select}${whereSql}) AS sub`, params));
  const rows = await all(`${select}${whereSql} ORDER BY ${orderBy} LIMIT :__lim OFFSET :__off`, { ...params, __lim: perPage, __off: (page - 1) * perPage });
  return { items: map ? rows.map(map) : (rows as T[]), total, page, perPage };
}

export function search(req: Req, columns: string[], where: string[], params: Params): void {
  const q = req.query('q');
  if (!q) return;
  const like = `%${q.slice(0, 80).replace(/[\\%_]/g, (c) => '\\' + c)}%`;
  const digits = q.replace(/\D+/g, '');
  where.push('(' + columns.map((col, i) => {
    params[`__q${i}`] = col.includes('phone') && digits.length >= 4 ? `%${digits}%` : like;
    return `${col} ILIKE :__q${i}`;
  }).join(' OR ') + ')');
}

export function enumFilter(req: Req, param: string, column: string, allowed: readonly string[], where: string[], params: Params): void {
  const v = req.query(param);
  if (v && allowed.includes(v)) {
    where.push(`${column} = :__f_${param}`);
    params[`__f_${param}`] = v;
  }
}

export function intFilter(req: Req, param: string, column: string, where: string[], params: Params): void {
  const v = req.query(param);
  if (/^\d+$/.test(v)) {
    where.push(`${column} = :__i_${param}`);
    params[`__i_${param}`] = Number(v);
  }
}

export function dateFilter(req: Req, column: string, where: string[], params: Params): void {
  const r = req.query('range');
  if (r && r !== 'all') {
    const rg = range(req);
    where.push(`${column} BETWEEN :__rf AND :__rt`);
    params.__rf = rg.from;
    params.__rt = rg.to;
  }
}
