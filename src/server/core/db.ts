import { readFileSync } from 'node:fs';
import pg from 'pg';
import { config, refreshDbSettings } from './config.js';
import { als } from './context.js';

/**
 * Thin node-postgres wrapper (Supabase / any PostgreSQL 15+).
 *
 * Queries are written with named placeholders (`:phone`), translated once per statement to Postgres's
 * positional `$1` form and always sent as bound parameters, never interpolated. Identifiers (table and
 * column names) only ever come from code. `NOW()` and `CURDATE()` are rewritten to ist_now()/ist_today()
 * (defined in database/aarna_crm.sql), so every timestamp is Indian Standard Time regardless of the server or
 * connection-pooler time zone. Dates come back as 'YYYY-MM-DD HH:MM:SS' strings, matching the API contract.
 */
const { Pool, types } = pg;

// Return dates/times exactly as stored (IST wall-clock strings) and numbers as numbers.
types.setTypeParser(1114, (v: string) => v); // timestamp
types.setTypeParser(1184, (v: string) => v); // timestamptz
types.setTypeParser(1082, (v: string) => v); // date
types.setTypeParser(1083, (v: string) => v); // time
types.setTypeParser(20, (v: string) => Number(v)); // int8: COUNT(*), SUM()
types.setTypeParser(1700, (v: string) => Number(v)); // numeric: ROUND(), lat/lng

export type Row = Record<string, any>;
export type Params = Record<string, unknown>;
export interface WriteResult { insertId: number; affectedRows: number }
export type DbClient = pg.PoolClient;

/**
 * Shared across Next.js bundles: route handlers and server-rendered pages may load this module separately, but
 * they must use ONE connection pool (Supabase limits connections) and see the same auth-failure cooldown.
 */
const shared = ((globalThis as { __aarnaDb?: { pool: pg.Pool | null; authFailure: { at: number; url: string; error: unknown } | null } }).__aarnaDb ??= { pool: null, authFailure: null });

function sslOption(): pg.PoolConfig['ssl'] {
  const mode = config.db.ssl;
  if (mode === 'disable') return false;
  if (mode === 'verify') {
    // Supabase › Project Settings › Database › SSL › download the CA certificate.
    return { rejectUnauthorized: true, ca: config.db.caFile ? readFileSync(config.db.caFile, 'utf8') : undefined };
  }
  return { rejectUnauthorized: false }; // "require": encrypted, certificate not verified
}

// ------------------------------------------------------------------ connection diagnostics

export interface DbProblem { reason: string; message: string }

const PROBLEMS: Record<string, string> = {
  not_configured: 'DATABASE_URL is not set. Easiest fix: open /setup on this app and paste the Supabase connection string (the one-time setup code is in the app\'s runtime log). Alternatively add DATABASE_URL in the hosting panel and redeploy.',
  url_invalid: 'DATABASE_URL is not a valid connection string. If the database password contains @ # / ? % or spaces, reset it in Supabase to letters and numbers only, then copy the string again.',
  password_placeholder: 'DATABASE_URL still contains [YOUR-PASSWORD]. Replace it (including the brackets) with the real database password.',
  direct_connection: 'DATABASE_URL uses Supabase\'s "Direct connection" (db.xxxx.supabase.co), which this server cannot reach. In Supabase › Connect, copy the "Session pooler" string instead.',
  pooler_user: 'For the Supabase pooler the user name must be postgres.<project-ref> (copy the Session pooler string exactly as Supabase shows it).',
  auth_failed: 'Supabase rejected the password in DATABASE_URL. Use the database password (not your Supabase login password): Supabase › Project Settings › Database › Reset database password, choose letters and numbers only, and put it in place of [YOUR-PASSWORD].',
  auth_blocked: 'Supabase is temporarily refusing connections after too many wrong passwords. Fix the password first, then wait about 30 minutes (or restart the project in Supabase) and try again.',
  wrong_project: 'Supabase\'s pooler does not know this project at the address in DATABASE_URL ("tenant/user not found"). The pooler host must be the exact one shown for YOUR project — it differs per project (aws-0-… or aws-1-…, and the region, e.g. ap-south-1 vs ap-southeast-1). Do not type it from an example: in Supabase click Connect › Session pooler, press the copy button, and only replace [YOUR-PASSWORD]. Also check the project is not paused.',
  database_missing: 'The database name in DATABASE_URL does not exist. It should end in /postgres.',
  unreachable: 'The database server could not be reached. Check that DATABASE_URL is the Session pooler string and that the Supabase project is not paused.',
  timeout: 'The database did not answer within 10 seconds. The Supabase project may be paused (restore it in the Supabase dashboard), or this host blocks outgoing connections to port 5432/6543.',
  ssl: 'The secure connection to the database failed. Set DATABASE_SSL=require (or remove DATABASE_SSL) in the environment variables.',
  schema_mismatch: 'The database tables do not match this CRM (they were created by a different script or only partly). In a Supabase project used only for this CRM, the fix is: Supabase › SQL Editor › run "drop schema public cascade; create schema public;" then open /setup to load the tables again.',
  permission: 'The database user in DATABASE_URL is not allowed to use these tables. Use the postgres user from the Session pooler string (postgres.<project-ref>).',
  read_only: 'The database is read-only (a read replica or a paused/over-quota project). Check the project in the Supabase dashboard.',
  too_many_connections: 'Supabase has too many open connections. Wait a minute, or lower DB_POOL_SIZE (default 5).',
  tables_missing: 'The database is connected but empty. Load database/aarna_crm.sql (open /setup, run npm run db:setup, or paste it into Supabase › SQL Editor).',
  error: 'The database returned an unexpected error. Details are in the app\'s runtime log.',
};
const problem = (reason: string): DbProblem => ({ reason, message: PROBLEMS[reason] ?? PROBLEMS.error });

/** Mistakes visible from the settings alone (no connection attempt). */
export function dbConfigProblem(candidate?: string): DbProblem | null {
  if (candidate === undefined) refreshDbSettings();
  const url = candidate ?? config.db.url;
  if (!url) return candidate === undefined && config.db.password ? null : problem('not_configured');
  // With DATABASE_PASSWORD set, the password part of the URL is ignored (it may stay [YOUR-PASSWORD]).
  const separatePassword = candidate === undefined && Boolean(config.db.password);
  if (!separatePassword && /\[?YOUR[-_ ]PASSWORD\]?/i.test(url)) return problem('password_placeholder');
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return problem('url_invalid');
  }
  if (!/^postgres(ql)?:$/.test(u.protocol) || !u.hostname || !u.username) return problem('url_invalid');
  // A '#', '/' or '?' in an unencoded password cuts the string short and leaves a bogus host name.
  if (u.hash || (u.hostname !== 'localhost' && !/[.:]/.test(u.hostname))) return problem('url_invalid');
  if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(u.hostname)) return problem('direct_connection');
  if (/pooler\.supabase\.com$/i.test(u.hostname) && !decodeURIComponent(u.username).includes('.')) return problem('pooler_user');
  return null;
}

/** Turns a connection/query error into a short reason and a plain-language fix (no hostnames or secrets). */
export function describeDbError(e: unknown): DbProblem | null {
  const err = e as { code?: string; message?: string; dbProblem?: DbProblem };
  if (err?.dbProblem) return err.dbProblem;
  const code = String(err?.code ?? '');
  const msg = String(err?.message ?? '');
  if (code === '28P01' || code === '28000') return problem('auth_failed');
  if (/circuit breaker|too many authentication/i.test(msg)) return problem('auth_blocked');
  // Supabase pooler (Supavisor) wording varies: "Tenant or user not found", "(ENOTFOUND) tenant/user postgres.x not found".
  if (/tenant\s*(\/|or)\s*user\b.*not found/i.test(msg)) return problem('wrong_project');
  if (code === '3D000') return problem('database_missing');
  if (code === '42P01') return problem('tables_missing');
  // Tables exist but don't match this version (made by another tool, an old script, or a partial run).
  if (code === '42703' || code === '42883' || code === '42804' || code === '42P10') return problem('schema_mismatch');
  if (code === '42501') return problem('permission');
  if (code === '25006') return problem('read_only');
  if (code === '53300' || /max.?client|too many (clients|connections)/i.test(msg)) return problem('too_many_connections');
  if (/^(ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE)$/.test(code)) return problem('unreachable');
  if (code === 'ETIMEDOUT' || /timeout|timed out/i.test(msg)) return problem('timeout');
  if (/CERT|SSL|TLS/i.test(code) || /certificate|ssl|tls/i.test(msg)) return problem('ssl');
  if (/Connection terminated|server closed the connection/i.test(msg)) return problem('unreachable');
  return null; // not a connection problem
}

/** Connection string without libpq ssl/pooler query options — TLS is controlled by DATABASE_SSL only
 *  (a copied "?sslmode=require" would otherwise switch node-postgres to strict certificate checks). */
function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'pgbouncer', 'connection_limit', 'pool_timeout', 'supa']) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return url;
  }
}

/** Host, port, user and database from DATABASE_URL; the password from DATABASE_PASSWORD, used exactly as typed. */
function urlWithSeparatePassword(url: string, password: string): pg.PoolConfig {
  const u = new URL(url.replace(/\[YOUR[-_ ]PASSWORD\]/i, 'x'));
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    database: decodeURIComponent(u.pathname.slice(1)) || 'postgres',
    password,
  };
}

export function getPool(): pg.Pool {
  if (!shared.pool) {
    const bad = dbConfigProblem();
    if (bad) throw Object.assign(new Error(`Database settings: ${bad.message}`), { code: 'AARNA_DB_CONFIG', dbProblem: bad });
    const base: pg.PoolConfig = config.db.url && config.db.password
      ? urlWithSeparatePassword(config.db.url, config.db.password)
      : config.db.url
      ? { connectionString: cleanUrl(config.db.url) }
      : { host: config.db.host, port: config.db.port, database: config.db.name, user: config.db.user, password: config.db.password };
    shared.pool = new Pool({
      ...base,
      ssl: sslOption(),
      max: config.db.connectionLimit,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      application_name: 'aarna-crm',
    });
    // An idle client losing its connection must not crash the process; the pool replaces it.
    shared.pool.on('error', (e: Error) => console.error('[aarna] idle database connection error:', e.message));
  }
  return shared.pool;
}

export async function closePool(): Promise<void> {
  await shared.pool?.end();
  shared.pool = null;
}

// ------------------------------------------------------------------ translation

interface Compiled { text: string; names: string[] }
const cache = new Map<string, Compiled>();

/**
 * `:name` → `$n` (repeats share one position), backtick identifiers → "quoted", NOW()/CURDATE() → IST helpers.
 * String literals, quoted identifiers and `::type` casts are left untouched.
 */
export function compile(sql: string): Compiled {
  const hit = cache.get(sql);
  if (hit) return hit;
  const names: string[] = [];
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === c && sql[j + 1] !== c)) j += sql[j] === c ? 2 : 1;
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '`') {
      const j = sql.indexOf('`', i + 1);
      out += `"${sql.slice(i + 1, j)}"`;
      i = j + 1;
      continue;
    }
    if (c === ':' && sql[i + 1] === ':') {
      out += '::';
      i += 2;
      continue;
    }
    if (c === ':' && /[A-Za-z_]/.test(sql[i + 1] ?? '')) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i + 1))!;
      let n = names.indexOf(m[0]);
      if (n < 0) n = names.push(m[0]) - 1;
      out += `$${n + 1}`;
      i += 1 + m[0].length;
      continue;
    }
    const fn = /^(NOW|CURDATE)\(\)/i.exec(sql.slice(i, i + 9));
    if (fn && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? '')) {
      out += fn[1].toUpperCase() === 'NOW' ? 'ist_now()' : 'ist_today()';
      i += fn[0].length;
      continue;
    }
    out += c;
    i++;
  }
  const compiled = { text: out, names };
  if (cache.size < 2000) cache.set(sql, compiled);
  return compiled;
}

/** Arrays/objects become JSON (for jsonb columns); booleans become 1/0 (flag columns are smallint). */
function encodeValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v)) return JSON.stringify(v);
  return v;
}

function bind(sql: string, params: Params): { text: string; values: unknown[] } {
  const { text, names } = compile(sql);
  const values = names.map((n) => {
    if (!(n in params)) throw new Error(`SQL parameter :${n} was not provided`);
    return encodeValue(params[n]);
  });
  return { text, values };
}

function runner(): pg.Pool | pg.PoolClient {
  return als.getStore()?.tx ?? getPool();
}

// After a rejected password, don't hammer the server: Supabase's pooler blocks clients that fail repeatedly.
// The same failure is reported again for 60 s, until the settings change (e.g. via /setup).
const AUTH_COOLDOWN_MS = 60_000;

function checkAuthCooldown(): void {
  if (shared.authFailure && shared.authFailure.url === config.db.url && Date.now() - shared.authFailure.at < AUTH_COOLDOWN_MS) throw shared.authFailure.error;
}
function noteFailure(e: unknown): void {
  const r = describeDbError(e)?.reason;
  if (r === 'auth_failed' || r === 'auth_blocked' || r === 'wrong_project') shared.authFailure = { at: Date.now(), url: config.db.url, error: e };
}

async function exec(sql: string, params: Params): Promise<pg.QueryResult> {
  const { text, values } = bind(sql, params);
  const r = runner();
  if (r === shared.pool) checkAuthCooldown();
  try {
    return await r.query(text, values);
  } catch (e) {
    noteFailure(e);
    throw e;
  }
}

// ------------------------------------------------------------------ API

export async function run(sql: string, params: Params = {}): Promise<WriteResult> {
  const res = await exec(sql, params);
  const first = res.rows?.[0] as Row | undefined;
  return { insertId: first && typeof first.id === 'number' ? first.id : 0, affectedRows: res.rowCount ?? 0 };
}

export async function all<T extends Row = Row>(sql: string, params: Params = {}): Promise<T[]> {
  return (await exec(sql, params)).rows as T[];
}

export async function one<T extends Row = Row>(sql: string, params: Params = {}): Promise<T | null> {
  const rows = await all<T>(sql, params);
  return rows[0] ?? null;
}

export async function value<T = unknown>(sql: string, params: Params = {}): Promise<T | null> {
  const row = await one(sql, params);
  if (!row) return null;
  const v = Object.values(row)[0];
  return (v === undefined ? null : v) as T | null;
}

/** Tables keyed by something other than an `id` column. */
const NO_ID = new Set(['role_permissions', 'rate_limits', 'crm_settings', 'crm_meta']);

export async function insert(table: string, data: Params): Promise<number> {
  const cols = Object.keys(data);
  const returning = NO_ID.has(table) ? '' : ' RETURNING id';
  const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map((c) => `:${c}`).join(',')})${returning}`;
  return (await run(sql, data)).insertId;
}

export async function update(table: string, id: number, data: Params): Promise<void> {
  const cols = Object.keys(data);
  if (!cols.length) return;
  await run(`UPDATE "${table}" SET ${cols.map((c) => `"${c}" = :${c}`).join(', ')} WHERE id = :__id`, { ...data, __id: id });
}

/** Runs fn inside a transaction; every db call made within fn (via AsyncLocalStorage) uses the same connection. */
export async function transaction<T>(fn: () => Promise<T>): Promise<T> {
  const store = als.getStore();
  if (store?.tx) return fn(); // already inside a transaction
  checkAuthCooldown();
  const client = await getPool()
    .connect()
    .catch((e: unknown) => {
      noteFailure(e);
      throw e;
    });
  try {
    await client.query('BEGIN');
    const result = store
      ? await (async () => {
          store.tx = client;
          try {
            return await fn();
          } finally {
            store.tx = undefined;
          }
        })()
      : await als.run({ ip: '0.0.0.0', tx: client }, fn);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Builds "IN (:p0,:p1…)" safely. */
export function inClause(prefix: string, values: unknown[]): [string, Params] {
  const params: Params = {};
  const names = values.map((v, i) => {
    params[`${prefix}${i}`] = v;
    return `:${prefix}${i}`;
  });
  return [`(${names.length ? names.join(',') : 'NULL'})`, params];
}

export function decodeJson<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v === 'object') return v as T;
  try {
    return (JSON.parse(String(v)) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

/** 'YYYY-MM-DD HH:MM:SS' in IST, the format the timestamp columns use. */
export function nowSql(offsetSeconds = 0): string {
  return toSqlDate(new Date(Date.now() + offsetSeconds * 1000));
}

export function toSqlDate(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  return ist.toISOString().slice(0, 19).replace('T', ' ');
}

/** Parses an IST timestamp string to epoch ms. */
export function sqlToMs(s: string | null | undefined): number {
  if (!s) return NaN;
  return Date.parse(s.replace(' ', 'T') + '+05:30');
}
