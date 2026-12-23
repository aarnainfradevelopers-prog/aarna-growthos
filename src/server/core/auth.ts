import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { all, insert, nowSql, one, run, sqlToMs } from './db.js';
import { HttpError } from './errors.js';
import { Req, setCookie } from './http.js';
import { als, type AdminUser } from './context.js';
import * as RateLimiter from './rateLimiter.js';
import * as Audit from './audit.js';
import { dummyHash, hashPassword, needsRehash, verifyPassword } from './password.js';

/**
 * Session auth backed by user_sessions:
 *  - the browser holds a random 256-bit token in an HttpOnly, Secure, SameSite=Strict cookie;
 *  - only sha256(token) is stored, so a database leak doesn't expose live sessions;
 *  - sessions expire on idle timeout and absolute lifetime;
 *  - unsafe requests must carry the per-session CSRF token in X-CSRF-Token.
 */
export const cookieName = () => (config.session.cookieSecure ? '__Host-aarna_session' : 'aarna_session');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface PublicUser { id: number; name: string; email: string; role: string; roleName: string; permissions: string[] }

export async function login(req: Req, email: string, password: string): Promise<{ user: PublicUser; csrf: string }> {
  const ip = req.ip();
  await RateLimiter.hit(`login-ip:${ip}`, 20, 900, 'Too many sign-in attempts from this network. Wait 15 minutes and try again.');

  const user = await one(
    `SELECT u.*, r.slug AS role_slug, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.email = :email AND u.deleted_at IS NULL`,
    { email: email.trim().toLowerCase() },
  );
  // Same work whether or not the account exists.
  const valid = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));

  if (user?.locked_until && sqlToMs(user.locked_until) > Date.now()) {
    throw new HttpError(423, 'This Account Is Temporarily Locked After Repeated Failed Sign-Ins. Try Again In 15 Minutes Or Ask A Super Admin To Unlock It.');
  }
  if (!user || !valid || !user.is_active) {
    if (user) {
      const fails = Number(user.failed_logins) + 1;
      await run('UPDATE users SET failed_logins = :f, locked_until = :l WHERE id = :id', { f: fails, l: fails >= 5 ? nowSql(900) : null, id: user.id });
      await Audit.log('login_failed', 'auth', String(user.id), 'Failed Sign-In', null, { id: user.id, name: user.name });
    }
    throw new HttpError(401, 'The Email Or Password Is Incorrect.', {}, 'invalid_credentials');
  }

  if (needsRehash(user.password_hash)) {
    await run('UPDATE users SET password_hash = :h WHERE id = :id', { h: await hashPassword(password), id: user.id });
  }
  await run('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = NOW() WHERE id = :id', { id: user.id });

  const token = randomBytes(32).toString('hex');
  const csrf = randomBytes(32).toString('hex');
  const absolute = config.session.absoluteMinutes;
  await insert('user_sessions', {
    id: sha256(token),
    user_id: user.id,
    csrf_token: csrf,
    ip_address: ip,
    user_agent: req.userAgent(),
    expires_at: nowSql(absolute * 60),
  });
  setCookie(req.res, cookieName(), token, { maxAge: absolute * 60, secure: config.session.cookieSecure });

  const store = als.getStore();
  if (store) {
    store.user = await loadUser(user.id);
    store.csrf = csrf;
  }
  await Audit.log('login', 'auth', String(user.id), 'Signed In');

  if (Math.random() < 0.05) {
    await run('DELETE FROM user_sessions WHERE expires_at < NOW()');
    await run("DELETE FROM rate_limits WHERE window_start < NOW() - INTERVAL '1 day'");
  }
  return { user: toPublic(store?.user ?? (await loadUser(user.id))!), csrf };
}

export async function logout(req: Req): Promise<void> {
  const token = req.cookie(cookieName());
  if (token) await run('DELETE FROM user_sessions WHERE id = :id', { id: sha256(token) });
  setCookie(req.res, cookieName(), '', { maxAge: 0, secure: config.session.cookieSecure });
}

export async function requireUser(req: Req): Promise<AdminUser> {
  const store = als.getStore()!;
  if (store.user) return store.user;
  const token = req.cookie(cookieName()) ?? '';
  const expiredError = () => new HttpError(401, 'Your Session Has Ended. Sign In Again To Continue.', {}, 'unauthenticated');
  if (!/^[a-f0-9]{64}$/.test(token)) throw expiredError();

  const session = await one(
    `SELECT s.*, u.is_active, u.deleted_at FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.id = :id`,
    { id: sha256(token) },
  );
  const idleMs = config.session.idleMinutes * 60_000;
  const expired =
    !session ||
    sqlToMs(session.expires_at) < Date.now() ||
    sqlToMs(session.last_seen_at) < Date.now() - idleMs ||
    !session.is_active ||
    session.deleted_at !== null;
  if (expired) {
    if (session) await run('DELETE FROM user_sessions WHERE id = :id', { id: session.id });
    setCookie(req.res, cookieName(), '', { maxAge: 0, secure: config.session.cookieSecure });
    throw expiredError();
  }
  if (sqlToMs(session.last_seen_at) < Date.now() - 60_000) {
    await run('UPDATE user_sessions SET last_seen_at = NOW() WHERE id = :id', { id: session.id });
  }
  store.user = (await loadUser(Number(session.user_id)))!;
  store.csrf = session.csrf_token;
  store.sessionId = session.id;
  return store.user;
}

async function loadUser(id: number): Promise<AdminUser | undefined> {
  const u = await one(
    `SELECT u.id, u.name, u.email, u.phone, u.role_id, r.slug AS role_slug, r.name AS role_name
     FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = :id`,
    { id },
  );
  if (!u) return undefined;
  return { ...(u as AdminUser), id: Number(u.id), role_id: Number(u.role_id), permissions: await permissionsFor(Number(u.role_id)) };
}

export const csrfToken = (): string => als.getStore()?.csrf ?? '';
/** sha256 id of the session making this request (set by requireUser). */
export const currentSessionId = (): string | undefined => als.getStore()?.sessionId;

export function verifyCsrf(req: Req): void {
  verifyOrigin(req);
  const sent = Buffer.from(req.header('x-csrf-token') ?? '');
  const expected = Buffer.from(csrfToken());
  if (!sent.length || sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
    throw new HttpError(419, 'Your Session Security Token Expired. Reload The Page And Try Again.', {}, 'csrf');
  }
}

/**
 * Rejects cross-site unsafe requests (defence in depth on top of SameSite cookies and the CSRF token).
 * Same-origin is decided from the browser's own Sec-Fetch-Site header when present; otherwise the Origin host must
 * be this site's public host (X-Forwarded-Host/Host behind Hostinger's proxy), SITE_URL, or one of EXTRA_ORIGINS.
 * This works on a temporary *.hostingersite.com domain and on the final domain without extra configuration.
 */
export function verifyOrigin(req: Req): void {
  const origin = req.header('origin');
  if (!origin || origin === 'null') return;
  const site = req.header('sec-fetch-site');
  if (site === 'same-origin') return;
  if (site === 'cross-site') throw new HttpError(403, 'Requests From This Origin Are Not Allowed.', {}, 'origin');
  let host: string;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    throw new HttpError(403, 'Requests From This Origin Are Not Allowed.', {}, 'origin');
  }
  if (allowedHosts(req).has(host)) return;
  throw new HttpError(403, 'Requests From This Origin Are Not Allowed.', {}, 'origin');
}

function allowedHosts(req: Req): Set<string> {
  const out = new Set<string>();
  const add = (h: string | undefined) => String(h ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).forEach((x) => out.add(x));
  add(req.header('x-forwarded-host'));
  add(req.header('host'));
  for (const u of [config.siteUrl, ...config.extraOrigins]) {
    try {
      add(new URL(u).host);
    } catch {
      /* ignore malformed entries */
    }
  }
  return out;
}

export const can = (user: AdminUser | undefined, permission: string) => !!user?.permissions.includes(permission);

/** Throws 403 unless the current user holds the permission. */
export function authorize(permission: string): void {
  if (!can(als.getStore()?.user, permission)) throw HttpError.forbidden();
}

/** A role's permissions. Super Admin always holds every permission, including ones added in later versions. */
export async function permissionsFor(roleId: number): Promise<string[]> {
  const rows = await all(
    `SELECT p.slug FROM permissions p WHERE EXISTS (SELECT 1 FROM roles r WHERE r.id = :r AND r.slug = 'super_admin')
        OR p.id IN (SELECT rp.permission_id FROM role_permissions rp WHERE rp.role_id = :r) ORDER BY p.sort_order`,
    { r: roleId },
  );
  return rows.map((r) => String(r.slug));
}

export function toPublic(u: AdminUser): PublicUser {
  return { id: u.id, name: u.name, email: u.email, role: u.role_slug, roleName: u.role_name, permissions: u.permissions };
}
