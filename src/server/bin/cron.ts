/**
 * Optional scheduled job — run it every 15–60 minutes (hPanel › Cron Jobs, crontab or PM2 cron):
 *   npm run cron
 * Sends in-app reminders for tasks that just became overdue and for instalments that fell due, once each,
 * reminds employees about forgotten check-outs, releases reservations whose time has passed, and clears expired sessions and old rate-limit counters.
 */
import { all, closePool, run, value } from '../core/db.js';
import { assertConfig } from '../core/config.js';
import { notify, usersWith } from '../core/notifier.js';
import { expireReservations } from '../services/availability.js';
import { syncLeadForms } from '../services/metaLeads.js';

async function main() {
  assertConfig();
  let sent = 0;
  // Campaigns & automations (also run every minute inside the app; harmless to run here too).
  try {
    const { tick } = await import('../services/campaigns.js');
    const c = await tick();
    if (c.started || c.sent || c.failed || c.steps) console.log(`[aarna] campaigns: ${c.started} started, ${c.sent} sent, ${c.failed} failed, ${c.steps} automation steps`);
  } catch (e) {
    console.error('[aarna] campaigns:', (e as Error).message);
  }
  // Tasks overdue for the first time: remind the assignee once per task.
  const tasks = await all(`SELECT k.id, k.title, k.assigned_to FROM tasks k WHERE k.deleted_at IS NULL AND k.status IN ('open','in_progress')
      AND k.due_at < NOW() AND k.assigned_to IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.type = 'task_overdue' AND n.link = '/admin/tasks?highlight=' || k.id)`);
  for (const t of tasks) {
    await notify(Number(t.assigned_to), 'task_overdue', `Overdue: ${t.title}`, 'This task is past its due time.', `/admin/tasks?highlight=${t.id}`);
    sent++;
  }
  // Instalments that fell due: tell the booking's sales rep and everyone who records payments, once per instalment.
  const dues = await all(`SELECT p.id, p.amount, p.milestone, b.id AS booking_id, b.booking_no, b.sales_rep_id FROM payments p JOIN bookings b ON b.id = p.booking_id
      WHERE p.deleted_at IS NULL AND b.deleted_at IS NULL AND b.status <> 'cancelled' AND p.status = 'pending' AND p.due_date < CURDATE()
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.type = 'payment_overdue' AND n.link = '/admin/bookings/' || b.id || '?payment=' || p.id)`);
  const accounts = dues.length ? await usersWith('bookings.edit') : [];
  for (const d of dues) {
    await notify([Number(d.sales_rep_id), ...accounts], 'payment_overdue', `Payment overdue: ${d.booking_no}`, `${d.milestone} · ₹${Number(d.amount).toLocaleString('en-IN')}`, `/admin/bookings/${d.booking_id}?payment=${d.id}`);
    sent++;
  }
  // Forgotten check-outs (yesterday or earlier this week): remind the employee once per day.
  const open = await all(`SELECT a.id, a.work_date, e.user_id FROM attendance a JOIN employees e ON e.id = a.employee_id
      WHERE a.status = 'incomplete' AND a.work_date < CURDATE() AND a.work_date >= CURDATE() - 7 AND e.user_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.type = 'missing_checkout' AND n.link = '/admin/me?tab=attendance&day=' || a.work_date)`);
  for (const a of open) {
    await notify(Number(a.user_id), 'missing_checkout', 'You didn’t check out', `On ${a.work_date}. Request a correction so the day isn’t counted as absent.`, `/admin/me?tab=attendance&day=${a.work_date}`);
    sent++;
  }
  const expired = await expireReservations();
  // Facebook / Instagram Lead Ads: pull anything a webhook missed (no-op when not configured).
  const pulled = await syncLeadForms().catch((e: Error) => (console.error(`lead form sync: ${e.message}`), null));
  await run("DELETE FROM lead_inbox WHERE received_at < NOW() - INTERVAL '365 days'");
  await run('DELETE FROM user_sessions WHERE expires_at < NOW()');
  await run("DELETE FROM rate_limits WHERE window_start < NOW() - INTERVAL '1 day'");
  await run("DELETE FROM notifications WHERE read_at IS NOT NULL AND read_at < NOW() - INTERVAL '90 days'");
  const users = await value('SELECT COUNT(*) FROM users');
  console.log(`${new Date().toISOString()} cron ok · ${sent} reminder(s) · ${expired} reservation(s) expired · ${pulled ? `${pulled.created} lead(s) pulled · ` : ''}${users} user(s)`);
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
