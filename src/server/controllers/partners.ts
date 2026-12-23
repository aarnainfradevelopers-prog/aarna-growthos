import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser } from '../core/context.js';
import { all, insert, one, run, transaction, value, type Params } from '../core/db.js';
import { todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import type { Req } from '../core/http.js';
import { notify } from '../core/notifier.js';
import * as V from '../core/validator.js';
import { nextNumber } from '../crud/partners.js';
import * as Commissions from '../services/commissions.js';
import * as Settings from '../services/settings.js';

/**
 * Channel partner workflow beyond plain create/edit: KYC verification, approval / rejection / suspension, the
 * reporting tree, the overview numbers, commission approval and commission payouts (which post to Accounts).
 */

const me = () => currentUser()!;
const METHODS = 'cash,upi,bank_transfer,cheque,card,other';

async function findPartner(id: number) {
  const u = me();
  const scope = can(u, 'partners.view_all') ? '' : ' AND (relationship_manager_id = :me OR created_by = :me)';
  const p = await one(`SELECT * FROM channel_partners WHERE id = :id AND deleted_at IS NULL${scope}`, { id, me: u.id });
  if (!p) throw HttpError.notFound('Channel Partner');
  return p;
}

const displayName = (p: Record<string, any>): string => String(p.firm_name || p.name || '');

/** POST /admin/partners/{id}/verify — {verified: true|false}: KYC documents (PAN / RERA / ID) checked. */
export async function verify(req: Req) {
  const id = Number(req.params.id);
  const p = await findPartner(id);
  const d = V.check(await req.json(), { verified: 'required|bool' });
  const on = Boolean(Number(d.verified));
  if (!on && p.status === 'approved') throw HttpError.validation({ verified: 'Suspend The Partner Before Removing KYC Verification.' });
  await run('UPDATE channel_partners SET kyc_verified = :v::smallint, verified_by = :by::int, verified_at = CASE WHEN :v::smallint = 1 THEN NOW() ELSE NULL END WHERE id = :id', { id, v: on ? 1 : 0, by: on ? me().id : null });
  await Audit.log(on ? 'verify' : 'unverify', 'partners', String(id), `${on ? 'KYC Verified' : 'KYC Verification Removed'} · ${p.partner_code} ${displayName(p)}`);
  return { ok: true };
}

/** POST /admin/partners/{id}/status — {status: approved|rejected|suspended|pending, note}. */
export async function setStatus(req: Req) {
  const id = Number(req.params.id);
  const p = await findPartner(id);
  const d = V.check(await req.json(), { status: 'required|in:approved,rejected,suspended,pending', note: 'nullable|string:255' });
  const next = String(d.status);
  if (next === p.status) return { ok: true };
  if (next === 'approved') {
    if (!Number(p.kyc_verified)) throw HttpError.validation({ status: 'Verify The Partner’s KYC (PAN, RERA Or ID) Before Approving.' });
    if (!p.pan_no && !p.rera_number) throw HttpError.validation({ status: 'Add The Partner’s PAN Or RERA Number Before Approving.' });
  }
  if ((next === 'rejected' || next === 'suspended') && !d.note) throw HttpError.validation({ note: 'Give A Reason, Shown On The Partner’s Profile.' });
  if (next === 'rejected' && p.status === 'approved') throw HttpError.validation({ status: 'An Approved Partner Can Be Suspended, Not Rejected.' });
  if (next === 'rejected' && (await value('SELECT 1 FROM channel_partners WHERE parent_id = :id AND deleted_at IS NULL LIMIT 1', { id })))
    throw HttpError.validation({ status: 'Partners Report To This One. Move Them First.' });
  await run(
    `UPDATE channel_partners SET status = :s::varchar, status_note = :note::varchar,
        approved_by = CASE WHEN :s::varchar = 'approved' THEN :by::int ELSE approved_by END, approved_at = CASE WHEN :s::varchar = 'approved' THEN NOW() ELSE approved_at END
      WHERE id = :id`,
    { id, s: next, note: d.note ?? null, by: me().id },
  );
  if (next === 'approved') await Commissions.syncPartner(id); // e.g. re-approved after a suspension
  await Audit.log('status', 'partners', String(id), `${p.partner_code} ${displayName(p)}: ${p.status} → ${next}${d.note ? ` (${d.note})` : ''}`);
  if (p.relationship_manager_id)
    await notify(Number(p.relationship_manager_id), 'partner_status', `Channel Partner ${next === 'approved' ? 'Approved' : next === 'rejected' ? 'Rejected' : next === 'suspended' ? 'Suspended' : 'Back To Review'}: ${displayName(p)}`, d.note ? String(d.note) : `By ${me().name}`, `/admin/partners/${id}`, { exclude: me().id });
  return { ok: true };
}

/** GET /admin/partners/tree — the reporting hierarchy (every partner, or the ones you manage and their sub-partners). */
export async function tree() {
  const u = me();
  const rows = await all(`SELECT t.id, t.partner_code, t.name, t.firm_name, t.status, t.city, t.parent_id, t.commission_rate, t.override_rate, t.relationship_manager_id, t.created_by,
      rm.name AS manager_name,
      (SELECT COUNT(*) FROM leads l WHERE l.partner_id = t.id AND l.deleted_at IS NULL) AS referrals,
      (SELECT COUNT(*) FROM bookings b WHERE b.partner_id = t.id AND b.deleted_at IS NULL AND b.status <> 'cancelled') AS bookings
    FROM channel_partners t LEFT JOIN users rm ON rm.id = t.relationship_manager_id
    WHERE t.deleted_at IS NULL AND t.status IN ('approved','pending','suspended') ORDER BY COALESCE(NULLIF(t.firm_name, ''), t.name)`);
  let list = rows.map((r) => ({
    id: Number(r.id), partner_code: r.partner_code, name: r.firm_name || r.name, contact: r.firm_name ? r.name : null, status: r.status, city: r.city,
    parent_id: r.parent_id ? Number(r.parent_id) : null, commission_rate: Number(r.commission_rate), override_rate: Number(r.override_rate),
    manager_name: r.manager_name, referrals: Number(r.referrals), bookings: Number(r.bookings), _rm: Number(r.relationship_manager_id ?? 0), _cb: Number(r.created_by ?? 0),
  }));
  if (!can(u, 'partners.view_all')) {
    const mine = new Set(list.filter((r) => r._rm === u.id || r._cb === u.id).map((r) => r.id));
    // Include everything below a partner you manage.
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of list) if (r.parent_id && mine.has(r.parent_id) && !mine.has(r.id)) {
        mine.add(r.id);
        grew = true;
      }
    }
    list = list.filter((r) => mine.has(r.id)).map((r) => (r.parent_id && !mine.has(r.parent_id) ? { ...r, parent_id: null } : r));
  }
  return { partners: list.map(({ _rm, _cb, ...r }) => r) };
}

/** GET /admin/partners/summary — counts for the Channel Partners overview. */
export async function summary() {
  const u = me();
  const scope = can(u, 'partners.view_all') ? '' : ' AND (relationship_manager_id = :me OR created_by = :me)';
  const counts = await one(`SELECT
      COUNT(*) FILTER (WHERE status = 'approved') AS approved, COUNT(*) FILTER (WHERE status = 'pending') AS pending,
      COUNT(*) FILTER (WHERE status = 'suspended') AS suspended, COUNT(*) FILTER (WHERE status = 'pending' AND kyc_verified = 1) AS ready
    FROM channel_partners WHERE deleted_at IS NULL${scope}`, { me: u.id });
  const referrals = await one(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE l.partner_tagged_at >= NOW() - INTERVAL '30 days') AS last30,
      COUNT(*) FILTER (WHERE st.kind = 'won') AS won
    FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id JOIN channel_partners cp ON cp.id = l.partner_id
    WHERE l.deleted_at IS NULL${scope ? ' AND (cp.relationship_manager_id = :me OR cp.created_by = :me)' : ''}`, { me: u.id });
  let money: Record<string, number> | null = null;
  if (can(u, 'commissions.view')) {
    const m = await one(`SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'pending'), 0) AS pending, COALESCE(SUM(amount) FILTER (WHERE status = 'approved'), 0) AS approved,
        COALESCE(SUM(amount) FILTER (WHERE status = 'paid'), 0) AS paid FROM partner_commissions`);
    money = { pending: Number(m?.pending ?? 0), approved: Number(m?.approved ?? 0), paid: Number(m?.paid ?? 0) };
  }
  return {
    partners: { approved: Number(counts?.approved ?? 0), pending: Number(counts?.pending ?? 0), suspended: Number(counts?.suspended ?? 0), ready: Number(counts?.ready ?? 0) },
    referrals: { total: Number(referrals?.total ?? 0), last30: Number(referrals?.last30 ?? 0), won: Number(referrals?.won ?? 0) },
    commissions: money,
    eligibility: await Commissions.eligibleFrom(),
    referral_days: Number(await Settings.setting('partner_referral_days', '90')) || 90,
    tds_rate: Number(await Settings.setting('tds_rate_commission', '5')) || 0,
  };
}

const idList = (v: unknown, field = 'ids'): number[] => {
  if (!Array.isArray(v) || !v.length) throw HttpError.validation({ [field]: 'Choose At Least One Commission.' });
  const ids = [...new Set(v.map(Number))];
  if (ids.length > 500 || ids.some((n) => !Number.isInteger(n) || n < 1)) throw HttpError.validation({ [field]: 'Invalid Selection.' });
  return ids;
};

/** POST /admin/partner-commissions/approve — {ids: [...]}: pending → approved, once the booking is far enough along. */
export async function approveCommissions(req: Req) {
  const ids = idList((await req.json()).ids);
  const rows = await all(`SELECT k.id, k.status, b.status AS booking_status, b.deleted_at AS booking_deleted, b.booking_no FROM partner_commissions k JOIN bookings b ON b.id = k.booking_id
      WHERE k.id = ANY(:ids::int[])`, { ids: `{${ids.join(',')}}` });
  const skipped: string[] = [];
  const ok: number[] = [];
  const need = await Commissions.eligibleFrom();
  for (const r of rows) {
    if (r.status !== 'pending') skipped.push(`${r.booking_no}: Already ${String(r.status).charAt(0).toUpperCase()}${String(r.status).slice(1)}`);
    else if (r.booking_deleted || !(await Commissions.isEligible(String(r.booking_status)))) skipped.push(`${r.booking_no}: Booking Not Yet ${need === 'registered' ? 'Registered' : need === 'agreement_signed' ? 'At Agreement' : 'Booked'}`);
    else ok.push(Number(r.id));
  }
  if (ok.length) {
    await run(`UPDATE partner_commissions SET status = 'approved', approved_by = :by, approved_at = NOW() WHERE id = ANY(:ids::int[]) AND status = 'pending'`, { by: me().id, ids: `{${ok.join(',')}}` });
    await Audit.log('approve', 'commissions', null, `Approved ${ok.length} Partner Commission(s)`);
  }
  return { approved: ok.length, skipped };
}

/** POST /admin/partner-commissions/{id}/cancel — {note}: pending or approved → cancelled (never paid ones). */
export async function cancelCommission(req: Req) {
  const id = Number(req.params.id);
  const d = V.check(await req.json(), { note: 'required|string:200' });
  const k = await one('SELECT k.*, b.booking_no FROM partner_commissions k JOIN bookings b ON b.id = k.booking_id WHERE k.id = :id', { id });
  if (!k) throw HttpError.notFound('Commission');
  if (k.status === 'paid') throw HttpError.validation({ note: 'This Commission Was Already Paid. Delete The Payout First To Reverse It.' });
  if (k.status === 'cancelled') return { ok: true };
  await run(`UPDATE partner_commissions SET status = 'cancelled', notes = :n WHERE id = :id`, { id, n: `Cancelled By ${me().name}: ${d.note}`.slice(0, 255) });
  await Audit.log('cancel', 'commissions', String(id), `Commission On ${k.booking_no} Cancelled: ${d.note}`);
  return { ok: true };
}

/** POST /admin/partner-payouts — pay one partner's approved commissions; posts the expense to Accounts. */
export async function createPayout(req: Req) {
  const body = await req.json();
  const d = V.check(body, { partner_id: 'required|int', payout_date: 'nullable|date', tds_rate: 'nullable|money', method: `required|in:${METHODS}`, reference: 'nullable|string:120', notes: 'nullable|string:500' });
  const ids = idList(body.commission_ids, 'commission_ids');
  const partner = await one('SELECT id, partner_code, name, firm_name, bank_account_no FROM channel_partners WHERE id = :id AND deleted_at IS NULL', { id: d.partner_id });
  if (!partner) throw HttpError.validation({ partner_id: 'Choose A Channel Partner.' });
  const tdsRate = d.tds_rate === null || d.tds_rate === undefined ? Number(await Settings.setting('tds_rate_commission', '5')) || 0 : Number(d.tds_rate);
  if (!Number.isFinite(tdsRate) || tdsRate < 0 || tdsRate > 30) throw HttpError.validation({ tds_rate: 'Enter A TDS Rate From 0 To 30%.' });
  const date = d.payout_date ?? todayIst();
  if (date > todayIst()) throw HttpError.validation({ payout_date: 'A Payout Cannot Be Dated In The Future.' });

  const id = await transaction(async () => {
    // Lock the rows so two people can't pay the same commission twice.
    const rows = await all(`SELECT k.id, k.amount, k.status, k.partner_id, pr.project_id FROM partner_commissions k JOIN bookings bk ON bk.id = k.booking_id
        JOIN properties pr ON pr.id = bk.property_id WHERE k.id = ANY(:ids::int[]) FOR UPDATE OF k`, { ids: `{${ids.join(',')}}` });
    if (rows.length !== ids.length) throw HttpError.validation({ commission_ids: 'Some Commissions No Longer Exist. Reload And Try Again.' });
    if (rows.some((r) => Number(r.partner_id) !== Number(partner.id))) throw HttpError.validation({ commission_ids: 'Every Commission In A Payout Must Belong To The Same Partner.' });
    if (rows.some((r) => r.status !== 'approved')) throw HttpError.validation({ commission_ids: 'Only Approved, Unpaid Commissions Can Be Paid. Reload And Try Again.' });
    const gross = Commissions.round2(rows.reduce((s, r) => s + Number(r.amount), 0));
    if (gross <= 0) throw HttpError.validation({ commission_ids: 'The Selected Commissions Add Up To Zero.' });
    const tds = Commissions.round2((gross * tdsRate) / 100);
    const net = Commissions.round2(gross - tds);
    const payoutNo = await nextNumber('partner_payouts', 'payout_no', 'payout_prefix', 'CPP-');
    const pid = await insert('partner_payouts', {
      payout_no: payoutNo, partner_id: partner.id, payout_date: date, gross_amount: gross, tds_rate: tdsRate, tds_amount: tds, net_amount: net,
      method: d.method, reference: d.reference ?? null, notes: d.notes ?? null, created_by: me().id,
    });
    await run(`UPDATE partner_commissions SET status = 'paid', payout_id = :p WHERE id = ANY(:ids::int[])`, { p: pid, ids: `{${ids.join(',')}}` });
    const projects = [...new Set(rows.map((r) => Number(r.project_id)))];
    await insert('ledger_entries', {
      entry_date: date, entry_type: 'expense', category: 'commission', amount: gross, method: d.method, reference: d.reference ?? payoutNo,
      party: `${displayName(partner)} (${partner.partner_code})`.slice(0, 120), project_id: projects.length === 1 ? projects[0] : null,
      notes: `${payoutNo} · ${rows.length} Commission(s)${tds > 0 ? ` · TDS ₹${tds.toLocaleString('en-IN')} Withheld, ₹${net.toLocaleString('en-IN')} Paid` : ''}`.slice(0, 500),
      partner_payout_id: pid, created_by: me().id,
    });
    await Audit.log('create', 'partner-payouts', String(pid), `${payoutNo} · ${displayName(partner)} · Gross ₹${gross} · TDS ₹${tds} · Net ₹${net}`);
    return pid;
  });
  return { id };
}

/** Undo a payout (when it was recorded by mistake): its commissions go back to approved and its Accounts entry is removed. */
export async function reversePayout(payoutId: number) {
  await run(`UPDATE partner_commissions SET status = 'approved', payout_id = NULL WHERE payout_id = :id`, { id: payoutId });
  await run('DELETE FROM ledger_entries WHERE partner_payout_id = :id', { id: payoutId });
}

/** GET /admin/partner-commissions/payable?partner= — approved, unpaid commissions of one partner (for the payout form). */
export async function payable(req: Req) {
  const pid = Number(req.query('partner'));
  if (!Number.isInteger(pid) || pid < 1) throw HttpError.validation({ partner: 'Choose A Channel Partner.' });
  const params: Params = { p: pid };
  const rows = await all(`SELECT k.id, k.amount, k.level, k.rate, b.booking_no, c.name AS customer_name, pj.name AS project_name, pr.unit_no
      FROM partner_commissions k JOIN bookings b ON b.id = k.booking_id JOIN customers c ON c.id = b.customer_id JOIN properties pr ON pr.id = b.property_id
      JOIN projects pj ON pj.id = pr.project_id WHERE k.partner_id = :p AND k.status = 'approved' ORDER BY b.booking_date`, params);
  const partner = await one(`SELECT id, partner_code, name, firm_name, bank_account_name, bank_account_no, bank_ifsc, pan_no FROM channel_partners WHERE id = :p`, params);
  return {
    items: rows.map((r) => ({ ...r, id: Number(r.id), amount: Number(r.amount), level: Number(r.level), rate: Number(r.rate) })),
    partner: partner ? { ...partner, id: Number(partner.id) } : null,
    tds_rate: Number(await Settings.setting('tds_rate_commission', '5')) || 0,
  };
}
