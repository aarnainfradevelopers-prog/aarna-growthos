import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import os from 'node:os';
import path from 'node:path';

/**
 * Loads .env (Node ≥ 20.12 built-in parser) and exposes typed settings. Secrets never leave the server.
 *
 * BASE_DIR is the project root (the folder with package.json, public/ and database/). Next.js bundles this file,
 * so its own location says nothing useful; the root is the working directory the server was started in
 * (server.js changes into it), or AARNA_ROOT when set.
 */
const BASE_DIR = path.resolve(process.env.AARNA_ROOT || process.cwd());
const firstExisting = (paths: string[]) => paths.find((p) => existsSync(p)) ?? paths[0];

// Hostinger deploys every version to <domain folder>/hbuilds/versions/<id>/nodejs and replaces it on redeploy.
// Settings and logs kept in the domain folder itself survive redeploys (and it is outside public_html).
const HOST_HOME = (() => {
  const parts = BASE_DIR.split(path.sep);
  const i = parts.lastIndexOf('hbuilds');
  return i > 0 ? parts.slice(0, i).join(path.sep) || path.sep : null;
})();

const envCandidates = [
  path.join(BASE_DIR, '.env'),
  path.resolve(process.cwd(), '.env'),
  // File Manager sometimes adds .txt; a plain .env in the domain folder is accepted too.
  ...(HOST_HOME ? ['aarna.env', 'aarna.env.txt', '.env'].map((f) => path.join(HOST_HOME, f)) : []),
  path.join(os.homedir(), 'aarna.env'),
];
const envFile = process.env.AARNA_ENV_FILE ?? envCandidates.find((p) => existsSync(p));
export const SETUP_MARKER = 'Saved by the /setup page';
/** Called by /setup after it saves a working DATABASE_URL to the settings file. */
export function noteDbSavedToFile(file: string): void {
  dbSource = `settings file ${file}`;
}
/** Where DATABASE_URL came from, for the start-up log and /api/health (never the value itself). */
let dbSource = process.env.DATABASE_URL ? 'hosting panel' : 'none';
let ignoredFileUrl = false;
/**
 * Loads a settings file. One fixed rule: a variable set in the hosting panel ALWAYS wins over the file
 * (loadEnvFile never overwrites existing variables), so changing DATABASE_URL in the panel always takes effect.
 */
function loadSettingsFile(file: string): void {
  const hadUrl = Boolean(process.env.DATABASE_URL);
  process.loadEnvFile(file);
  try {
    const fileUrl = parseEnv(readFileSync(file, 'utf8')).DATABASE_URL;
    if (!hadUrl && process.env.DATABASE_URL) dbSource = `settings file ${file}`;
    else if (hadUrl && fileUrl && fileUrl !== process.env.DATABASE_URL) ignoredFileUrl = true;
  } catch {
    if (!hadUrl && process.env.DATABASE_URL) dbSource = `settings file ${file}`;
  }
}
if (envFile && existsSync(envFile)) loadSettingsFile(envFile);

const str = (k: string, d = ''): string => process.env[k] ?? d;
const num = (k: string, d: number): number => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && process.env[k] !== '' && process.env[k] !== undefined ? v : d;
};
const bool = (k: string, d: boolean): boolean => (process.env[k] === undefined ? d : /^(1|true|yes|on)$/i.test(process.env[k]!));
const dir = (k: string, fallback: string): string => (process.env[k] ? path.resolve(BASE_DIR, process.env[k]!) : fallback);
/** Pasted values often carry surrounding quotes, spaces or a "DATABASE_URL=" prefix — remove them. */
export function cleanDbUrl(v: string): string {
  let u = v.trim().replace(/^DATABASE_URL\s*=\s*/i, '').trim();
  if (/^(['"]).*\1$/.test(u)) u = u.slice(1, -1).trim();
  // Supabase shows the password as [YOUR-PASSWORD]; people often keep the brackets: ...:[secret]@host → ...:secret@host
  u = u.replace(/^(postgres(?:ql)?:\/\/[^:/@]+:)\[(?!YOUR[-_ ]?PASSWORD\])(.+)\]@(?=[^@]*$)/i, '$1$2@');
  return u;
}
/** A password typed as [secret] (copying Supabase's [YOUR-PASSWORD] style) loses the brackets. */
export function cleanPassword(v: string): string {
  const p = v.trim();
  return /^\[.+\]$/.test(p) ? p.slice(1, -1) : p;
}
/** Safe description of a connection string for logs: never includes the password itself. */
export function describeDbUrl(v: string, separatePassword = ''): string {
  try {
    const u = new URL(separatePassword ? v.replace(/\[YOUR[-_ ]PASSWORD\]/i, 'x') : v);
    const pw = separatePassword || decodeURIComponent(u.password);
    const odd = /[^A-Za-z0-9]/.test(pw) ? ', contains symbols' : '';
    const placeholder = /YOUR[-_ ]?PASSWORD/i.test(pw) ? ', STILL THE [YOUR-PASSWORD] PLACEHOLDER' : '';
    const from = separatePassword ? ' (from DATABASE_PASSWORD)' : '';
    return `user ${decodeURIComponent(u.username)} · host ${u.hostname}:${u.port || 5432} · database ${u.pathname.slice(1) || '(none)'} · password${from} ${pw.length} characters${odd}${placeholder}`;
  } catch {
    return 'not a valid URL';
  }
}
const STORAGE_DIR = dir('STORAGE_DIR', HOST_HOME ? path.join(HOST_HOME, 'aarna-storage') : path.join(BASE_DIR, 'storage'));

export const config = {
  env: str('NODE_ENV', 'production'),
  host: str('HOST', '0.0.0.0'), // managed hosts route to the app's port; set HOST=127.0.0.1 behind nginx on a VPS
  /** A port number, or a socket path when the host (LiteSpeed/Passenger) provides one in PORT. */
  port: ((p) => (/^\d+$/.test(p) ? Number(p) : p))(str('PORT', '3000')) as number | string,
  siteUrl: str('SITE_URL', '').replace(/\/$/, ''),
  extraOrigins: str('EXTRA_ORIGINS').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  timezone: '+05:30',
  db: {
    /** Supabase › Project Settings › Database › Connection string (use the "Session pooler" URI). */
    url: cleanDbUrl(str('DATABASE_URL')),
    /** require (encrypted, default) · verify (also checks the certificate, needs DATABASE_CA_FILE) · disable (local only) */
    ssl: (['require', 'verify', 'disable'].includes(str('DATABASE_SSL')) ? str('DATABASE_SSL') : 'require') as 'require' | 'verify' | 'disable',
    caFile: str('DATABASE_CA_FILE'),
    // Individual settings, used only when DATABASE_URL is empty.
    host: str('DB_HOST', 'localhost'),
    port: num('DB_PORT', 5432),
    name: str('DB_NAME', 'postgres'),
    user: str('DB_USER', 'postgres'),
    /** DATABASE_PASSWORD (or DB_PASSWORD) replaces the password inside DATABASE_URL — no URL-encoding needed. */
    password: cleanPassword(str('DATABASE_PASSWORD') || str('DB_PASSWORD')),
    connectionLimit: num('DB_POOL_SIZE', 5),
  },
  /** Project root (package.json, .next/, public/, database/). */
  rootDir: BASE_DIR,
  publicDir: dir('PUBLIC_DIR', path.join(BASE_DIR, 'public')),
  storageDir: STORAGE_DIR,
  /** Which settings file was loaded (path only), for the start-up log. */
  envFile: (envFile && existsSync(envFile) ? envFile : null) as string | null,
  /** Where an aarna.env settings file can be placed so it survives redeploys. */
  /** 'hosting panel', 'settings file <path>' or 'none'. */
  get dbSource(): string {
    return dbSource;
  },
  /** True when the settings file has a different DATABASE_URL that is being ignored because the panel's wins. */
  get dbFileIgnored(): boolean {
    return ignoredFileUrl;
  },
  envFileHint: HOST_HOME ? path.join(HOST_HOME, 'aarna.env') : path.join(os.homedir(), 'aarna.env'),
  /** database/aarna_crm.sql (and drop_all.sql) */
  databaseDir: firstExisting([path.join(BASE_DIR, 'database'), path.join(BASE_DIR, '..', 'database')]),
  trustProxy: bool('TRUST_PROXY', true),
  session: {
    cookieSecure: bool('SESSION_COOKIE_SECURE', true),
    idleMinutes: num('SESSION_IDLE_MINUTES', 120),
    absoluteMinutes: num('SESSION_ABSOLUTE_MINUTES', 720),
  },
  mail: {
    enabled: bool('MAIL_ENABLED', false),
    host: str('SMTP_HOST'),
    port: num('SMTP_PORT', 465),
    user: str('SMTP_USER'),
    password: str('SMTP_PASSWORD'),
    from: str('MAIL_FROM'),
    notifyTo: str('MAIL_NOTIFY_TO'),
  },
};

let lastRefresh = 0;
/**
 * When the database isn't configured yet, look for a settings file again (at most every 5 s), so an aarna.env
 * created after start-up takes effect without restarting the app.
 */
export function refreshDbSettings(): void {
  if (config.db.url || config.db.password || Date.now() - lastRefresh < 5000) return;
  lastRefresh = Date.now();
  const file = process.env.AARNA_ENV_FILE ?? envCandidates.find((p) => existsSync(p));
  if (!file) return;
  try {
    loadSettingsFile(file);
  } catch (e) {
    console.error(`[aarna] could not read settings file ${file}: ${(e as Error).message}`);
    return;
  }
  config.envFile = file;
  config.db.url = cleanDbUrl(str('DATABASE_URL'));
  config.db.password = cleanPassword(str('DATABASE_PASSWORD') || str('DB_PASSWORD'));
  if (str('DATABASE_SSL')) config.db.ssl = (['require', 'verify', 'disable'].includes(str('DATABASE_SSL')) ? str('DATABASE_SSL') : 'require') as typeof config.db.ssl;
  config.db.caFile = str('DATABASE_CA_FILE');
  if (process.env.SITE_URL) config.siteUrl = process.env.SITE_URL.replace(/\/$/, '');
  console.log(`[aarna] loaded settings from ${file} · DATABASE_URL ${config.db.url ? 'set' : 'NOT set'}`);
}

export function assertConfig(): void {
  if (!config.db.url && (!config.db.password || config.db.password === 'CHANGE_ME')) {
    throw new Error('Database settings missing: set DATABASE_URL (Supabase › Project Settings › Database › Connection string) in .env or the hosting panel.');
  }
}
