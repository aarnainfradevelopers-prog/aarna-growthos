/**
 * Creates the first Super Admin. No passwords exist in code or SQL — you type it here.
 *   npm run create-admin
 */
import { closePool, insert, nowSql, value } from '../core/db.js';
import { assertConfig } from '../core/config.js';
import { hashPassword, passwordProblem } from '../core/password.js';
import * as Audit from '../core/audit.js';
import { ask } from './prompt.js';

async function main() {
  assertConfig();
  const name = await ask('Full name: ');
  const email = (await ask('Email: ')).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('That email address is not valid.');
  const pass = await ask('Password (min 12 chars, letters + numbers): ', true);
  const problem = passwordProblem(pass, email);
  if (problem) throw new Error(problem);
  if ((await ask('Repeat password: ', true)) !== pass) throw new Error('Passwords do not match.');
  if (await value('SELECT 1 FROM users WHERE email = :e', { e: email })) throw new Error('A user with that email already exists.');
  const roleId = await value("SELECT id FROM roles WHERE slug = 'super_admin'");
  if (!roleId) throw new Error('Roles are missing — run "npm run db:setup" first.');
  const id = await insert('users', { name, email, role_id: roleId, password_hash: await hashPassword(pass), password_changed_at: nowSql() });
  await Audit.log('created', 'users', String(id), `Super Admin ${name} created from the command line`, null, { id, name: 'CLI' });
  console.log('Super Admin created. Sign in at /admin/login');
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
