import { config } from './config.js';
import { all, insert } from './db.js';

/**
 * In-app notifications (bell + Notifications module), one row per recipient.
 * Optional e-mail copy to MAIL_NOTIFY_TO when MAIL_ENABLED=true and nodemailer is installed.
 */
export async function notify(userIds: number | (number | null | undefined)[] | null | undefined, type: string, title: string, body: string | null = null, link: string | null = null, opts: { exclude?: number } = {}): Promise<void> {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter((x): x is number => typeof x === 'number' && x > 0 && x !== opts.exclude))];
  for (const id of ids) {
    try {
      await insert('notifications', { user_id: id, type: type.slice(0, 30), title: title.slice(0, 200), body: body?.slice(0, 500) ?? null, link });
    } catch (e) {
      console.error('[aarna] notification failed:', (e as Error).message);
    }
  }
  if (ids.length) void email(title, body, link);
}

/** Every active user holding a permission (Super Admins always included). */
export async function usersWith(permission: string): Promise<number[]> {
  const rows = await all(
    `SELECT DISTINCT u.id FROM users u JOIN roles r ON r.id = u.role_id
     LEFT JOIN role_permissions rp ON rp.role_id = r.id LEFT JOIN permissions p ON p.id = rp.permission_id
     WHERE u.is_active = 1 AND u.deleted_at IS NULL AND (r.slug = 'super_admin' OR p.slug = :p)`,
    { p: permission },
  );
  return rows.map((r) => Number(r.id));
}

let transport: { sendMail: (o: Record<string, unknown>) => Promise<unknown> } | null | undefined;

async function email(title: string, body: string | null, link: string | null): Promise<void> {
  if (!config.mail.enabled || !config.mail.notifyTo || !config.mail.from) return;
  try {
    if (transport === undefined) {
      const mod: any = await import('nodemailer' as string).catch(() => null);
      transport = mod
        ? (mod.default ?? mod).createTransport({ host: config.mail.host, port: config.mail.port, secure: config.mail.port === 465, auth: { user: config.mail.user, pass: config.mail.password } })
        : null;
      if (!transport) console.warn('[aarna] MAIL_ENABLED but nodemailer is not installed — run npm install nodemailer');
    }
    await transport?.sendMail({
      from: `Aarna CRM <${config.mail.from}>`,
      to: config.mail.notifyTo,
      subject: `[Aarna CRM] ${title}`,
      text: `${title}\n\n${body ?? ''}\n\n${config.siteUrl}${link ?? '/admin/dashboard'}`,
    });
  } catch (e) {
    console.error('[aarna] notification e-mail failed:', (e as Error).message);
  }
}
