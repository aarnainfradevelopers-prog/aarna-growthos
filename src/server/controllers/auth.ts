import * as Auth from '../core/auth.js';
import { config } from '../core/config.js';
import * as Audit from '../core/audit.js';
import { all, nowSql, run, value } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import { currentUser } from '../core/context.js';
import * as V from '../core/validator.js';
import { hashPassword, passwordProblem, verifyPassword } from '../core/password.js';

export async function login(req: Req) {
  const body = await req.json();
  const data = V.check(body, { email: 'required|email', password: 'required|text:200' });
  // A brand-new CRM has no users. Create the first administrator from ADMIN_EMAIL / ADMIN_PASSWORD now if they are
  // set (the tables may have been loaded after start-up), otherwise say how to create one instead of "wrong password".
  const { value } = await import('../core/db.js');
  if (Number(await value('SELECT COUNT(*) FROM users')) === 0) {
    const { bootstrapNote, firstAdminFromEnvironment } = await import('../services/adminBootstrap.js');
    if (!(await firstAdminFromEnvironment())) {
      const note = bootstrapNote();
      throw new HttpError(409, `No Administrator Account Exists Yet. Open /setup On This Site To Create The First One${note ? `. ADMIN_EMAIL Was Not Used: ${note}` : ', Or Set ADMIN_EMAIL And ADMIN_PASSWORD In The Hosting Panel And Sign In Again.'}`, {}, 'no_admin');
    }
  }
  return Auth.login(req, data.email, String(body.password));
}

export async function logout(req: Req) {
  try {
    const u = await Auth.requireUser(req);
    await Audit.log('logout', 'auth', String(u.id), 'Signed Out');
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
  }
  await Auth.logout(req);
  return { ok: true };
}

export async function me(req: Req) {
  const u = await Auth.requireUser(req);
  req.res.setHeader('Cache-Control', 'no-store');
  return { user: Auth.toPublic(u), csrf: Auth.csrfToken(), session: { idleMinutes: config.session.idleMinutes, absoluteMinutes: config.session.absoluteMinutes } };
}

/** GET /api/admin/auth/sessions — the signed-in user's own active sessions (devices). */
export async function sessions() {
  const u = currentUser()!;
  const current = Auth.currentSessionId();
  const rows = await all(
    `SELECT id, ip_address, user_agent, created_at, last_seen_at, expires_at FROM user_sessions
     WHERE user_id = :u AND expires_at > NOW() AND last_seen_at > :cutoff ORDER BY last_seen_at DESC`,
    { u: u.id, cutoff: nowSql(-config.session.idleMinutes * 60) },
  );
  return {
    sessions: rows.map((r) => ({
      current: r.id === current, ip: r.ip_address, device: describeAgent(String(r.user_agent ?? '')),
      signedInAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at,
    })),
  };
}

/** POST /api/admin/auth/logout-others — signs this user out on every other device. */
export async function logoutOthers() {
  const u = currentUser()!;
  const current = Auth.currentSessionId();
  await run('DELETE FROM user_sessions WHERE user_id = :u AND id <> :c', { u: u.id, c: current ?? '' });
  await Audit.log('logout_others', 'auth', String(u.id), 'Signed Out Of All Other Devices');
  return { ok: true };
}

/** "Chrome on Windows"-style label; the raw user agent never leaves the server. */
function describeAgent(ua: string): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown Device';
  return `${browser} on ${os}`;
}

export async function changePassword(req: Req) {
  const u = currentUser()!;
  const current = String(await req.input('currentPassword', ''));
  const next = String(await req.input('newPassword', ''));
  const hash = String(await value('SELECT password_hash FROM users WHERE id = :id', { id: u.id }));
  if (!(await verifyPassword(current, hash))) throw HttpError.validation({ currentPassword: 'Your Current Password Is Incorrect.' });
  const problem = passwordProblem(next, u.email);
  if (problem) throw HttpError.validation({ newPassword: problem });
  await run('UPDATE users SET password_hash = :h, password_changed_at = NOW() WHERE id = :id', { h: await hashPassword(next), id: u.id });
  await run('DELETE FROM user_sessions WHERE user_id = :u AND csrf_token <> :c', { u: u.id, c: Auth.csrfToken() }); // sign out other devices
  await Audit.log('password_changed', 'users', String(u.id), 'Changed Own Password');
  return { ok: true };
}

/**
 * GET /api/health — what's working, as short codes only (no hostnames, credentials or file contents).
 * database: connected | not_configured | auth_failed | database_missing | unreachable | tables_missing | wrong_schema | error
 */
export async function health(req: Req) {
  const { stat, access } = await import('node:fs/promises');
  const { constants } = await import('node:fs');
  const { dbConfigProblem, describeDbError, one } = await import('../core/db.js');
  req.res.setHeader('Cache-Control', 'no-store');
  const out: Record<string, unknown> = { app: 'aarna-crm', node: process.version, uptimeSeconds: Math.round(process.uptime()) };
  const bad = dbConfigProblem();
  if (bad) {
    out.database = bad.reason;
    out.databaseFix = bad.message;
  } else {
    try {
      await one('SELECT 1 AS ok');
      const v = await one("SELECT value FROM crm_meta WHERE meta_key = 'schema_version'").catch(() => null);
      const { SCHEMA_VERSION, upgradeHint } = await import('../services/schemaCheck.js');
      out.database = !v ? 'wrong_schema' : v.value === SCHEMA_VERSION ? 'connected' : 'outdated_schema';
      out.schema = v?.value ?? null;
      out.schemaRequired = SCHEMA_VERSION;
      if (!v) out.databaseFix = 'This Database Does Not Hold The Aarna CRM Tables. Point DATABASE_URL At An Empty Database And Open /setup.';
      else if (v.value !== SCHEMA_VERSION)
        out.databaseFix = `This Database Was Created By An Older Version (${v.value}). ${upgradeHint(v.value)}`;
    } catch (e) {
      const p = describeDbError(e);
      out.database = p?.reason ?? 'error';
      out.databaseFix = p?.message ?? 'Unexpected Database Error; See The Runtime Log.';
    }
  }
  try {
    await stat(`${config.rootDir}/.next/BUILD_ID`);
    out.appBuild = 'found';
  } catch {
    out.appBuild = 'missing';
  }
  try {
    await access(config.storageDir, constants.W_OK);
    out.storage = 'writable';
  } catch {
    out.storage = 'not_writable';
  }
  out.status = out.database === 'connected' && out.appBuild === 'found' && out.storage === 'writable' ? 'ok' : 'needs_attention';
  return out;
}
