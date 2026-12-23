/**
 * First-run setup at /setup — for hosts without a terminal (e.g. Hostinger shared Node.js hosting).
 *
 *   1. Database: paste the Supabase connection string → tested, then saved to aarna.env outside the web root.
 *   2. Tables:   an empty database gets database/aarna_crm.sql (all tables + starting configuration).
 *   3. Admin:    create the first Super Admin (only while no users exist).
 *
 * Every step needs a one-time setup code that is written only to the app's runtime log (and startup log file),
 * so only someone with access to the hosting account can complete it. Once all three steps are done the page
 * is disabled (404) and the code file is deleted. Nothing secret is ever echoed back into the page.
 */
import { randomInt, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { cleanDbUrl, config, noteDbSavedToFile, SETUP_MARKER } from '../core/config.js';
import { closePool, dbConfigProblem, describeDbError, getPool, insert, nowSql, value } from '../core/db.js';
import { hashPassword, passwordProblem } from '../core/password.js';
import * as Audit from '../core/audit.js';
import { checkSchema } from './schemaCheck.js';

type Stage = 'database' | 'tables' | 'admin' | 'done';
interface StageInfo { stage: Stage; note?: string; mismatch?: boolean }

const CODE_FILE = () => path.join(config.storageDir, 'setup-code.txt');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
let memoryCode: string | null = null;
let failures = 0;
let lastAnnounce = 0;

function log(line: string): void {
  const msg = `${new Date().toISOString()} [aarna] ${line}`;
  console.log(msg);
  try {
    mkdirSync(path.join(config.storageDir, 'logs'), { recursive: true });
    appendFileSync(path.join(config.storageDir, 'logs', 'aarna-startup.log'), msg + '\n');
  } catch {
    /* logging must never break setup */
  }
}

/** The setup code, shared by every app process via a private file in STORAGE_DIR (kept across restarts). */
function setupCode(): string {
  try {
    const saved = readFileSync(CODE_FILE(), 'utf8').trim();
    if (/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(saved)) return saved;
  } catch {
    /* none yet */
  }
  const raw = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  try {
    mkdirSync(config.storageDir, { recursive: true });
    writeFileSync(CODE_FILE(), code + '\n', { mode: 0o600, flag: 'wx' });
    return code;
  } catch {
    // Another process just wrote it, or storage is read-only.
    try {
      const saved = readFileSync(CODE_FILE(), 'utf8').trim();
      if (saved) return saved;
    } catch {
      /* fall through */
    }
    return (memoryCode ??= code);
  }
}

/** Writes the setup code to the runtime log (at most once a minute). */
export function announceSetup(reason: string): void {
  if (Date.now() - lastAnnounce < 60_000) return;
  lastAnnounce = Date.now();
  log(`SETUP NEEDED (${reason}) — open /setup on this app's address and enter setup code ${setupCode()}`);
}

function codeMatches(given: string): boolean {
  const a = Buffer.from(given.trim().toUpperCase().replace(/\s+/g, ''));
  const b = Buffer.from(setupCode());
  return a.length === b.length && timingSafeEqual(a, b);
}

const LOCK_FILE = () => path.join(config.storageDir, 'crm-setup-complete.json');
/** Written when the first admin is created. While it exists, setup stays closed even if every user is later deleted.
 *  Recovery: delete this file in File Manager (server access = authorised) or run "npm run create-admin". */
const setupLocked = () => existsSync(LOCK_FILE());

/** Closes /setup for good once an administrator exists (also called when ADMIN_EMAIL bootstraps the first admin). */
export function lockSetup(adminId: number): void {
  try {
    writeFileSync(LOCK_FILE(), JSON.stringify({ completedAt: new Date().toISOString(), adminId }) + '\n', { mode: 0o600 });
  } catch (e) {
    log(`setup: could not write ${LOCK_FILE()} (${(e as Error).message}); setup stays closed while any user exists`);
  }
  try {
    if (existsSync(CODE_FILE())) rmSync(CODE_FILE());
  } catch {
    /* harmless */
  }
}

// Per-IP limit on setup form posts (in memory; the setup code is the primary protection).
const attempts = new Map<string, { n: number; since: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_POSTS = 20;
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || now - a.since > WINDOW_MS) {
    attempts.set(ip, { n: 1, since: now });
    return false;
  }
  a.n++;
  return a.n > MAX_POSTS;
}

export async function currentStage(): Promise<StageInfo> {
  if (setupLocked()) return { stage: 'done' };
  const bad = dbConfigProblem();
  if (bad) return { stage: 'database', note: bad.message };
  try {
    await value('SELECT 1');
  } catch (e) {
    return { stage: 'database', note: describeDbError(e)?.message ?? 'The database could not be reached with the saved settings.' };
  }
  const marker = await value("SELECT to_regclass('public.crm_meta') IS NOT NULL");
  if (!marker) {
    const tables = Number(await value("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public'"));
    if (tables === 0) return { stage: 'tables' };
    return {
      stage: 'tables', mismatch: true,
      note: 'This database already contains tables that are not Aarna CRM tables The CRM starts with its own clean database and never imports or changes those tables.',
    };
  }
  try {
    await value('SELECT ist_now()');
    const version = String(await value("SELECT value FROM crm_meta WHERE meta_key = 'schema_version'"));
    if (!/^crm-\d+$/.test(version)) throw Object.assign(new Error('schema version'), { code: 'schema' });
    const { SCHEMA_VERSION, upgradeHint } = await import('./schemaCheck.js');
    if (version !== SCHEMA_VERSION) {
      return {
        stage: 'tables', mismatch: true,
        note: `These CRM tables were created by an older version (${version}); this version needs ${SCHEMA_VERSION}. ${upgradeHint(version)} Then reload this page.`,
      };
    }
    await value("SELECT COUNT(*) FROM users WHERE email <> ''");
  } catch (e) {
    return { stage: 'tables', note: describeDbError(e)?.message ?? `The existing tables don't match this CRM version (${String((e as { code?: string }).code ?? 'error')}).`, mismatch: true };
  }
  if (Number(await value('SELECT COUNT(*) FROM users')) === 0) return { stage: 'admin' };
  return { stage: 'done' };
}

// ------------------------------------------------------------------ HTTP

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function readForm(raw: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of raw) {
    size += (c as Buffer).length;
    if (size > 16 * 1024) throw new Error('too large');
    chunks.push(c as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function page(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CRM setup · Aarna CRM</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#FBF8F4;color:#1F1A1C;margin:0;padding:24px 16px}
main{max-width:560px;margin:0 auto;background:#fff;border:1px solid #E8E1DA;border-radius:12px;padding:28px}
h1{color:#800000;font-size:1.4rem;margin:0 0 4px}h2{font-size:1.05rem;margin:24px 0 8px}
p,li{line-height:1.55}small,.muted{color:#6B6268}
label{display:block;font-weight:600;margin:14px 0 6px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #CFC6BF;border-radius:8px;font:inherit}
button{margin-top:18px;background:#800000;color:#fff;border:0;border-radius:8px;padding:11px 18px;font:inherit;font-weight:600;cursor:pointer}
.err{background:#FDECEC;border:1px solid #F3B9B9;color:#7A1010;padding:10px 12px;border-radius:8px}
.ok{background:#EAF6EC;border:1px solid #B7DFBF;color:#17532A;padding:10px 12px;border-radius:8px}
.steps{display:flex;gap:6px;margin:12px 0 4px;font-size:.85rem}.steps span{padding:4px 10px;border-radius:99px;background:#F1ECE7}
.steps .on{background:#800000;color:#fff}.steps .done{background:#EAF6EC;color:#17532A}
code{background:#F1ECE7;padding:1px 5px;border-radius:4px}
</style><main>${body}</main></html>`);
}

function steps(stage: Stage): string {
  const order: Stage[] = ['database', 'tables', 'admin'];
  const names = { database: '1 · Database', tables: '2 · Tables', admin: '3 · Admin login', done: '' };
  const at = stage === 'done' ? 3 : order.indexOf(stage);
  return `<div class="steps">${order.map((s, i) => `<span class="${i < at ? 'done' : i === at ? 'on' : ''}">${names[s]}</span>`).join('')}</div>`;
}

const codeField = `<label for="code">Setup code</label><input id="code" name="code" autocomplete="off" placeholder="XXXX-XXXX" required>
<small>Shown in the app's runtime log (hPanel › your Node.js app › Logs) in a line starting with “SETUP NEEDED”.</small>`;

function form(info: StageInfo, message = '', ok = ''): string {
  const head = `<h1>CRM setup</h1>${steps(info.stage)}${ok ? `<p class="ok">${esc(ok)}</p>` : ''}${message ? `<p class="err">${esc(message)}</p>` : ''}`;
  if (info.stage === 'database') {
    return `${head}<h2>Connect the Supabase database</h2>
<ol><li>In Supabase open your project and click <b>Connect</b>.</li>
<li>Choose <b>Session pooler</b> and copy the connection string (URI).</li>
<li>Replace <code>[YOUR-PASSWORD]</code> (brackets too) with your database password.</li></ol>
${info.note && !message ? `<p class="muted">Current status: ${esc(info.note)}</p>` : ''}
${config.dbSource === 'hosting panel' ? '<p class="err">The connection string currently comes from the <b>hosting panel</b> (it always takes priority). Fix it in hPanel › your Node.js app › Environment variables and redeploy, or remove it there to set it on this page.</p>' : ''}
<form method="post" action="/setup"><input type="hidden" name="step" value="database">${codeField}
<label for="url">Connection string</label><input id="url" name="url" autocomplete="off" spellcheck="false" placeholder="postgresql://postgres.xxxx:YOUR-DB-PASSWORD@aws-0-....pooler.supabase.com:5432/postgres" required>
<button>Test and save</button></form>
<p class="muted">The connection string is saved on the server in <code>aarna.env</code> (outside the app's public folder) and is never shown again.</p>`;
  }
  if (info.stage === 'tables' && info.mismatch) {
    return `${head}<h2>The database already has different tables</h2><p class="err">${esc(info.note ?? '')}</p>
<p>This page will not delete anything. Use a new, empty database (a new Supabase project, or a new database on your Postgres server) and update DATABASE_URL — or, if this database is used <b>only</b> for this CRM and you no longer need its data, open the SQL editor and run:</p>
<p><code>drop schema public cascade; create schema public;</code></p><p>Then reload this page to load the tables and starting data.</p>`;
  }
  if (info.stage === 'tables') {
    return `${head}<h2>Load the CRM tables</h2><p>The database is connected and empty. This creates the CRM tables and loads only the
starting data — roles and permissions, pipeline stages, lead sources and default settings. No business records.</p>
<form method="post" action="/setup"><input type="hidden" name="step" value="tables">${codeField}<button>Create tables and load data</button></form>`;
  }
  if (info.stage === 'admin') {
    return `${head}<h2>Create the first admin login</h2><p>This account is a Super Admin and can add other staff later.</p>
<form method="post" action="/setup"><input type="hidden" name="step" value="admin">${codeField}
<label for="name">Full name</label><input id="name" name="name" autocomplete="name" required>
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required>
<label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="new-password" minlength="12" required>
<small>At least 12 characters with letters and numbers.</small>
<label for="pw2">Repeat password</label><input id="pw2" name="password2" type="password" autocomplete="new-password" required>
<button>Create admin</button></form>`;
  }
  return `<h1>Setup complete</h1>${ok ? `<p class="ok">${esc(ok)}</p>` : ''}<p>The CRM is ready. <a href="/admin/login">Sign in to the CRM</a></p>`;
}

/** Saves DATABASE_URL into the persistent settings file, keeping any other lines already in it. */
function saveDatabaseUrl(url: string, origin: string): string {
  const file = config.envFile && path.basename(config.envFile).startsWith('aarna.env') ? config.envFile : config.envFileHint;
  let lines: string[] = [];
  try {
    lines = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim() && !/^\s*DATABASE_URL\s*=/.test(l) && !l.includes(SETUP_MARKER));
  } catch {
    /* new file */
  }
  // The marker makes this DATABASE_URL win over an older (wrong) one set in the hosting panel.
  lines.unshift(`# ${SETUP_MARKER}. A DATABASE_URL set in the hosting panel always takes priority over this file.`, `DATABASE_URL=${url}`);
  if (!lines.some((l) => /^\s*SITE_URL\s*=/.test(l)) && !process.env.SITE_URL) lines.push(`SITE_URL=${origin}`);
  writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
  return file;
}

async function tryDatabase(url: string): Promise<string | null> {
  const bad = dbConfigProblem(url);
  if (bad) return bad.message;
  const previous = config.db.url;
  config.db.url = url;
  await closePool();
  try {
    await value('SELECT 1');
    return null;
  } catch (e) {
    config.db.url = previous;
    await closePool();
    return describeDbError(e)?.message ?? `The database answered with an error (${String((e as { code?: string }).code ?? 'unknown')}).`;
  }
}

async function loadTables(): Promise<void> {
  const client = await getPool().connect();
  let broken = false;
  try {
    if (Number((await client.query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = 'public'")).rows[0].n) > 0) return;
    try {
      await client.query(await readFile(path.join(config.databaseDir, 'aarna_crm.sql'), 'utf8'));
    } catch (e) {
      // The file is one transaction: undo whatever started, and never hand this connection back to the pool.
      await client.query('ROLLBACK').catch(() => undefined);
      broken = true;
      const err = e as Error & { code?: string };
      throw Object.assign(new Error(`database/aarna_crm.sql could not be loaded, so nothing was created: ${err.message}${err.code ? ` (${err.code})` : ''}`), { code: err.code });
    }
  } finally {
    client.release(broken);
  }
  await checkSchema();
  // ADMIN_EMAIL / ADMIN_PASSWORD set in the hosting panel: create that administrator straight away.
  const { firstAdminFromEnvironment } = await import('./adminBootstrap.js');
  await firstAdminFromEnvironment();
}

/** Handles GET/POST /setup. Returns false when setup is finished (the caller then serves a normal 404). */
export async function handleSetup(raw: IncomingMessage, res: ServerResponse, origin: string, ip = ''): Promise<boolean> {
  let info = await currentStage();
  if (info.stage === 'done') return false; // closed for good: plain 404 for every method
  announceSetup(info.stage === 'database' ? 'database not connected' : info.stage === 'tables' ? 'database is empty' : 'no admin account');

  if (raw.method === 'GET' || raw.method === 'HEAD') {
    page(res, 200, form(info));
    return true;
  }
  if (raw.method !== 'POST') {
    res.writeHead(405).end();
    return true;
  }
  // Behind Hostinger/LiteSpeed the Host header the app sees is an internal address, so Origin can't be compared
  // with it. Accept the browser's own verdict (Sec-Fetch-Site) or a match against any public host name we know.
  // The secret setup code is the real protection; this only stops cross-site form posts.
  const fetchSite = String(raw.headers['sec-fetch-site'] ?? '');
  const o = raw.headers.origin;
  let sameOrigin = true;
  if (fetchSite === 'cross-site') sameOrigin = false;
  else if (!fetchSite && o && o !== 'null') {
    try {
      const known = [raw.headers.host, raw.headers['x-forwarded-host'], new URL(origin).host, config.siteUrl ? new URL(config.siteUrl).host : '']
        .flatMap((h) => String(h ?? '').split(','))
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      sameOrigin = known.includes(new URL(o).host.toLowerCase());
    } catch {
      sameOrigin = false;
    }
  }
  if (!sameOrigin) {
    page(res, 403, form(info, 'This form must be sent from this site.'));
    return true;
  }
  let f: URLSearchParams;
  try {
    f = await readForm(raw);
  } catch {
    page(res, 413, form(info, 'The form was too large.'));
    return true;
  }
  if (rateLimited(ip || 'unknown')) {
    page(res, 429, form(info, 'Too many attempts from your connection. Wait 15 minutes and try again.'));
    return true;
  }
  if (failures >= 10) {
    page(res, 429, form(info, 'Too many wrong setup codes. Restart the app to try again.'));
    return true;
  }
  if (!codeMatches(f.get('code') ?? '')) {
    failures++;
    page(res, 403, form(info, 'That setup code is not correct. Copy it from the newest “SETUP NEEDED” line in the runtime log.'));
    return true;
  }
  failures = 0;
  const step = f.get('step');
  if (step !== info.stage) {
    page(res, 200, form(info, '', 'That step is already done.'));
    return true;
  }

  try {
    if (step === 'database') {
      if (config.dbSource === 'hosting panel') {
        page(res, 409, form(info, 'DATABASE_URL is set in the hosting panel, and that value is always used. Correct it there (hPanel › your Node.js app › Environment variables), save, and redeploy — or delete it there to manage it from this page instead.'));
        return true;
      }
      const url = cleanDbUrl(f.get('url') ?? '');
      const problem = await tryDatabase(url);
      if (problem) {
        page(res, 400, form(info, problem));
        return true;
      }
      let where: string;
      try {
        where = saveDatabaseUrl(url, origin);
        process.env.DATABASE_URL = url;
        noteDbSavedToFile(where);
      } catch (e) {
        page(res, 500, form(info, `Connected, but the settings file could not be saved (${(e as Error).message}). Add DATABASE_URL in the hosting panel instead.`));
        return true;
      }
      log(`setup: database connected; settings saved to ${where}`);
      info = await currentStage();
      page(res, 200, form(info, '', 'Database connected and saved.'));
      return true;
    }
    if (step === 'tables') {
      await loadTables();
      log('setup: tables created and content loaded');
      info = await currentStage();
      page(res, 200, form(info, '', 'Tables created and content loaded.'));
      return true;
    }
    if (step === 'admin') {
      const name = (f.get('name') ?? '').trim().slice(0, 120);
      const email = (f.get('email') ?? '').trim().toLowerCase();
      const pass = f.get('password') ?? '';
      let msg: string | null = null;
      if (!name) msg = 'Enter a name.';
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) msg = 'That email address is not valid.';
      else if (pass !== (f.get('password2') ?? '')) msg = 'The two passwords do not match.';
      else msg = passwordProblem(pass, email);
      if (msg) {
        page(res, 400, form(info, msg));
        return true;
      }
      if (Number(await value('SELECT COUNT(*) FROM users')) > 0) {
        page(res, 409, form({ stage: 'done' }, 'An administrator already exists. Ask them to create your account.'));
        return true;
      }
      const roleId = await value("SELECT id FROM roles WHERE slug = 'super_admin'");
      if (!roleId) throw new Error('The roles table is empty — load database/aarna_crm.sql first.');
      const id = await insert('users', { name, email, role_id: roleId, password_hash: await hashPassword(pass), password_changed_at: nowSql() });
      await Audit.log('created', 'users', String(id), `Super Admin ${name} created from the setup page`, null, { id, name: 'Setup' });
      lockSetup(id);
      log('setup: first Super Admin created — setup complete, /setup is now disabled');
      page(res, 200, form({ stage: 'done' }, '', 'Admin account created.'));
      return true;
    }
  } catch (e) {
    console.error('[aarna] setup step failed:', e);
    const p = describeDbError(e);
    page(res, 500, form(info, p?.message ?? `This step failed: ${(e as Error).message}`));
    return true;
  }
  page(res, 400, form(info, 'Unknown step.'));
  return true;
}
