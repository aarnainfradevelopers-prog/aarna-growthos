import * as Audit from '../core/audit.js';
import { insert, nowSql, value } from '../core/db.js';
import { hashPassword, passwordProblem } from '../core/password.js';
import { lockSetup } from './setup.js';

/**
 * Optional, one-time creation of an administrator from the environment — handy on hosts without a terminal.
 *
 *   ADMIN_EMAIL=admin@aarnainfradevelopers.in
 *   ADMIN_PASSWORD=<at least 12 characters, letters and numbers>
 *   ADMIN_NAME=Owner name          (optional, default "Administrator")
 *   ADMIN_ROLE=super_admin         (optional: super_admin | admin; default super_admin)
 *
 * Runs at start-up, and again whenever someone tries to sign in while the CRM still has no users at all — so it also
 * works when the tables were loaded (Supabase › SQL Editor › database/aarna_crm.sql) after the app had started.
 * It only ever CREATES the account when no user has that email: it never changes an existing user's password or
 * role, so leaving the variables set cannot be used to take over an account. Remove ADMIN_PASSWORD from the hosting
 * panel after the first successful start.
 *
 * Why it did not run is kept (without any secret) so the sign-in page can say it, instead of only the server log.
 */
let lastNote: string | null = null;
export const bootstrapNote = () => lastNote;

/** For the sign-in screen: called when the CRM has no users yet. Never throws. */
export async function firstAdminFromEnvironment(): Promise<boolean> {
  try {
    if (Number(await value('SELECT COUNT(*) FROM users')) > 0) return false;
    await bootstrapAdmin((line) => console.log(line));
    return Number(await value('SELECT COUNT(*) FROM users')) > 0;
  } catch (e) {
    lastNote = `The first administrator could not be created: ${(e as Error).message}`;
    return false;
  }
}

export async function bootstrapAdmin(log: (line: string) => void): Promise<void> {
  const skip = (why: string) => {
    lastNote = why;
    log(`[aarna] admin bootstrap skipped: ${why}`);
  };
  const email = String(process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD ?? '');
  if (!email && !password) {
    lastNote = null;
    return;
  }
  if (!email || !password) return skip(`set both ADMIN_EMAIL and ADMIN_PASSWORD (only ${email ? 'ADMIN_EMAIL' : 'ADMIN_PASSWORD'} is set).`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return skip('ADMIN_EMAIL is not a valid email address.');
  const problem = passwordProblem(password, email);
  if (problem) return skip(`ADMIN_PASSWORD was not accepted — ${problem} (at least 12 characters, letters and numbers, not containing the email name).`);
  let exists: unknown;
  try {
    exists = await value('SELECT 1 FROM users WHERE lower(email) = :e', { e: email });
  } catch (e) {
    if ((e as { code?: string }).code === '42P01') return skip('the CRM tables are not loaded yet — run database/aarna_crm.sql (Supabase › SQL Editor) or open /setup; the administrator is then created at the first sign-in.');
    throw e;
  }
  if (exists) {
    log(`[aarna] admin bootstrap: ${email} already exists — nothing changed. You can remove ADMIN_PASSWORD now.`);
    return;
  }
  const roleSlug = process.env.ADMIN_ROLE === 'admin' ? 'admin' : 'super_admin';
  const roleId = await value('SELECT id FROM roles WHERE slug = :s', { s: roleSlug });
  if (!roleId) return skip('the roles are missing — load database/aarna_crm.sql first (Supabase › SQL Editor, /setup or npm run db:setup).');
  const name = String(process.env.ADMIN_NAME ?? '').trim().slice(0, 120) || 'Administrator';
  const id = await insert('users', { name, email, role_id: roleId, password_hash: await hashPassword(password), password_changed_at: nowSql() });
  await Audit.log('created', 'users', String(id), `${roleSlug === 'admin' ? 'Admin' : 'Super Admin'} ${name} created from ADMIN_EMAIL at start-up`, null, { id, name: 'Start-up' });
  lockSetup(Number(id));
  lastNote = null;
  log(`[aarna] admin bootstrap: created ${roleSlug} account for ${email}. Sign in at /admin/login, then remove ADMIN_PASSWORD from the environment.`);
}
