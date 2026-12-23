import { can } from '../core/auth.js';
import { all, one, value, type Row } from '../core/db.js';
import { HttpError } from '../core/errors.js';
import { notify } from '../core/notifier.js';
import { displayPhone } from '../core/phone.js';
import * as Commissions from '../services/commissions.js';
import * as Settings from '../services/settings.js';
import { present, requireRef, type Resource } from './engine.js';
import { nextNumber } from './resources.js';

/**
 * Channel partners (brokers and firms who refer buyers), their commissions and payouts.
 * Staff register partners (status "pending"); a user with partners.approve verifies and approves them. Only approved
 * partners can be tagged on new leads and bookings, and only they earn commissions.
 */

export const PARTNER_TYPES = ['individual', 'firm', 'company'] as const;
export const PARTNER_STATUS = ['pending', 'approved', 'rejected', 'suspended'] as const;
export const COMMISSION_STATUS = ['pending', 'approved', 'paid', 'cancelled'] as const;
const inList = (v: readonly string[]) => `in:${v.join(',')}`;
const label = (s: string | null | undefined) => (s ? s.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : '');
export const BANK_FIELDS = ['bank_account_name', 'bank_account_no', 'bank_ifsc', 'gstin'];

function rate(field: string, v: unknown, max: number) {
  if (v === undefined || v === null || v === '') return;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max) throw HttpError.validation({ [field]: `Enter A Rate From 0 To ${max}%.` });
}

export const partners: Resource = {
  name: 'partners', table: 'channel_partners', label: 'Channel Partner',
  perms: { view: 'partners.view', create: 'partners.create', edit: 'partners.edit', delete: 'partners.delete', export: 'partners.view' },
  select: `SELECT t.*, p.name AS parent_name, p.partner_code AS parent_code, rm.name AS manager_name, ap.name AS approved_by_name, vb.name AS verified_by_name,
      (SELECT COUNT(*) FROM channel_partners c WHERE c.parent_id = t.id AND c.deleted_at IS NULL) AS sub_partners,
      (SELECT COUNT(*) FROM leads l WHERE l.partner_id = t.id AND l.deleted_at IS NULL) AS referrals,
      (SELECT COUNT(*) FROM bookings b WHERE b.partner_id = t.id AND b.deleted_at IS NULL AND b.status <> 'cancelled') AS bookings,
      COALESCE((SELECT SUM(k.amount) FROM partner_commissions k WHERE k.partner_id = t.id AND k.status <> 'cancelled'), 0) AS commission_earned,
      COALESCE((SELECT SUM(k.amount) FROM partner_commissions k WHERE k.partner_id = t.id AND k.status IN ('pending','approved')), 0) AS commission_due
    FROM channel_partners t LEFT JOIN channel_partners p ON p.id = t.parent_id LEFT JOIN users rm ON rm.id = t.relationship_manager_id
    LEFT JOIN users ap ON ap.id = t.approved_by LEFT JOIN users vb ON vb.id = t.verified_by`,
  fields: {
    name: 'string:120', firm_name: 'string:160', partner_type: inList(PARTNER_TYPES), phone: 'phone', alt_phone: 'phone', email: 'email', city: 'string:80',
    address: 'string:255', rera_number: 'string:80', pan_no: 'string:10', gstin: 'string:15', bank_account_name: 'string:120', bank_account_no: 'string:34',
    bank_ifsc: 'string:11', parent_id: 'int', relationship_manager_id: 'int', commission_rate: 'money', override_rate: 'money', notes: 'text:5000',
  },
  required: ['name', 'phone'],
  search: ['t.name', 't.firm_name', 't.phone', 't.partner_code', 't.city', 't.rera_number'],
  scope: { perm: 'partners.view_all', cols: ['t.relationship_manager_id', 't.created_by'] },
  filters: {
    status: { col: 't.status', kind: 'enum', values: PARTNER_STATUS }, type: { col: 't.partner_type', kind: 'enum', values: PARTNER_TYPES },
    manager: { col: 't.relationship_manager_id', kind: 'me' }, parent: { col: 't.parent_id', kind: 'int' }, kyc: { col: 't.kyc_verified', kind: 'bool' },
    created: { col: 't.created_at', kind: 'range' },
  },
  sorts: { newest: 't.created_at DESC', name: 't.name ASC', code: 't.partner_code ASC', bookings: 'bookings DESC, t.name', earned: 'commission_earned DESC, t.name' },
  defaultSort: 't.created_at DESC',
  numbers: ['commission_rate', 'override_rate', 'sub_partners', 'referrals', 'bookings', 'commission_earned', 'commission_due', 'kyc_verified'],
  title: (r) => `${r.partner_code ?? 'Partner'} · ${r.firm_name || r.name}`,
  lookup: { label: "COALESCE(NULLIF(t.firm_name, ''), t.name) || ' · ' || t.partner_code", sub: 't.phone', where: "t.status = 'approved'", unscoped: true },
  unique: {
    uq_channel_partners_phone: ['phone', 'A Channel Partner With This Phone Number Is Already Registered.'],
    channel_partners_partner_code_key: ['partner_code', 'This Partner ID Is Already Used.'],
  },
  restricted: { view: 'commissions.view', edit: 'commissions.view', fields: BANK_FIELDS },
  createdBy: true,
  prepare: async (d, ctx) => {
    rate('commission_rate', d.commission_rate, 40);
    rate('override_rate', d.override_rate, 10);
    if (d.pan_no) {
      d.pan_no = String(d.pan_no).toUpperCase();
      if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(d.pan_no)) throw HttpError.validation({ pan_no: 'Enter A Valid PAN, Like ABCDE1234F.' });
    }
    if (d.gstin) {
      d.gstin = String(d.gstin).toUpperCase();
      if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/.test(d.gstin)) throw HttpError.validation({ gstin: 'Enter A Valid 15-Character GSTIN.' });
    }
    if (d.bank_ifsc) {
      d.bank_ifsc = String(d.bank_ifsc).toUpperCase();
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(d.bank_ifsc)) throw HttpError.validation({ bank_ifsc: 'Enter A Valid IFSC, Like HDFC0001234.' });
    }
    if (d.bank_account_no && !/^\d{6,18}$/.test(String(d.bank_account_no))) throw HttpError.validation({ bank_account_no: 'Enter 6 To 18 Digits.' });
    if (d.parent_id) {
      await requireRef('parent_id', 'channel_partners', d.parent_id, 'channel partner', "deleted_at IS NULL AND status = 'approved'");
      if (ctx.before && (await Commissions.wouldLoop(Number(ctx.before.id), Number(d.parent_id))))
        throw HttpError.validation({ parent_id: 'A Partner Cannot Report To Themselves Or To Someone Below Them.' });
    }
    if (d.relationship_manager_id) await requireRef('relationship_manager_id', 'users', d.relationship_manager_id, 'user', 'is_active = 1 AND deleted_at IS NULL');
    if (!ctx.before) {
      d.partner_code = await nextNumber('channel_partners', 'partner_code', 'partner_prefix', 'CP-');
      d.status = 'pending';
      if (!('relationship_manager_id' in d) || !d.relationship_manager_id) d.relationship_manager_id = ctx.user.id;
      if (d.commission_rate === undefined || d.commission_rate === null) d.commission_rate = 2;
    } else if (ctx.before.status === 'approved' && ('commission_rate' in d || 'override_rate' in d) && !can(ctx.user, 'partners.approve')) {
      const changed = ['commission_rate', 'override_rate'].some((k) => k in d && Number(d[k]) !== Number(ctx.before![k]));
      if (changed) throw new HttpError(403, 'Only A Manager Who Can Approve Partners Can Change An Approved Partner’s Rates.', {}, 'forbidden');
    }
    return d;
  },
  afterWrite: async (id, d, ctx) => {
    if (!ctx.before) {
      // Tell everyone who can approve partners that one is waiting.
      const approvers = await all(`SELECT DISTINCT u.id FROM users u JOIN role_permissions rp ON rp.role_id = u.role_id JOIN permissions p ON p.id = rp.permission_id
          WHERE p.slug = 'partners.approve' AND u.is_active = 1 AND u.deleted_at IS NULL`);
      const row = await one('SELECT partner_code, name, firm_name FROM channel_partners WHERE id = :id', { id });
      for (const a of approvers)
        await notify(Number(a.id), 'partner_registered', `Partner Awaiting Approval: ${row?.firm_name || row?.name}`, `${row?.partner_code} · Registered By ${ctx.user.name}`, `/admin/partners/${id}`, { exclude: ctx.user.id });
      return;
    }
    const treeOrRates = ['parent_id', 'commission_rate', 'override_rate'].some((k) => k in d && String(d[k] ?? '') !== String(ctx.before![k] ?? ''));
    if (treeOrRates) await Commissions.syncPartner(id);
  },
  guardDelete: async (r) => {
    if (Number(r.sub_partners) > 0) return 'Move Or Remove The Sub-Partners Reporting To This Partner First.';
    if (await value(`SELECT 1 FROM partner_commissions WHERE partner_id = :id AND status IN ('approved','paid') LIMIT 1`, { id: r.id }))
      return 'This Partner Has Approved Or Paid Commissions. Suspend The Partner Instead Of Deleting.';
    if (Number(r.bookings) > 0) return 'This Partner Has Active Bookings. Suspend The Partner Instead Of Deleting.';
    return null;
  },
  afterDelete: async (r) => {
    await Commissions.syncPartner(Number(r.id));
  },
  detail: async (r, user) => {
    const chain: Row[] = [];
    let cur = r.parent_id ? Number(r.parent_id) : null;
    const seen = new Set<number>();
    while (cur && !seen.has(cur) && chain.length < 10) {
      seen.add(cur);
      const p = await one('SELECT id, partner_code, name, firm_name, status, parent_id FROM channel_partners WHERE id = :id', { id: cur });
      if (!p) break;
      chain.push({ id: Number(p.id), partner_code: p.partner_code, name: p.firm_name || p.name, status: p.status });
      cur = p.parent_id ? Number(p.parent_id) : null;
    }
    const days = Number(await Settings.setting('partner_referral_days', '90')) || 90;
    return {
      phone_display: displayPhone(r.phone),
      upline: chain,
      sub_partners_list: (await all(`SELECT c.id, c.partner_code, c.name, c.firm_name, c.status, c.city,
          (SELECT COUNT(*) FROM leads l WHERE l.partner_id = c.id AND l.deleted_at IS NULL) AS referrals
          FROM channel_partners c WHERE c.parent_id = :id AND c.deleted_at IS NULL ORDER BY c.name`, { id: r.id })).map((x) => ({ ...x, id: Number(x.id), referrals: Number(x.referrals) })),
      referrals_list: (await all(`SELECT l.id, l.name, l.phone, l.partner_tagged_at, l.created_at, st.name AS stage_name, st.kind AS stage_kind, u.name AS assigned_name, p.name AS project_name
          FROM leads l JOIN pipeline_stages st ON st.id = l.stage_id LEFT JOIN users u ON u.id = l.assigned_to LEFT JOIN projects p ON p.id = l.project_id
          WHERE l.partner_id = :id AND l.deleted_at IS NULL ORDER BY COALESCE(l.partner_tagged_at, l.created_at) DESC LIMIT 200`, { id: r.id }))
        .map((x) => ({ ...x, id: Number(x.id), phone: displayPhone(x.phone) })),
      referral_days: days,
      bookings_list: (await all(`SELECT b.id, b.booking_no, b.booking_date, b.status, b.agreement_value, c.name AS customer_name, pj.name AS project_name, pr.unit_no
          FROM bookings b JOIN customers c ON c.id = b.customer_id JOIN properties pr ON pr.id = b.property_id JOIN projects pj ON pj.id = pr.project_id
          WHERE b.partner_id = :id AND b.deleted_at IS NULL ORDER BY b.booking_date DESC`, { id: r.id })).map((x) => ({ ...x, id: Number(x.id), agreement_value: Number(x.agreement_value) })),
      commissions: can(user, 'commissions.view')
        ? (await all(`${commissions.select} WHERE t.partner_id = :id ORDER BY t.created_at DESC LIMIT 300`, { id: r.id })).map((x) => present(commissions, x))
        : [],
      payouts: can(user, 'commissions.view')
        ? (await all(`${payouts.select} WHERE t.partner_id = :id AND t.deleted_at IS NULL ORDER BY t.payout_date DESC`, { id: r.id })).map((x) => present(payouts, x))
        : [],
      totals: can(user, 'commissions.view') ? await Commissions.totals(Number(r.id)) : null,
    };
  },
  exportCols: [
    ['Partner ID', (r) => r.partner_code], ['Name', (r) => r.name], ['Firm', (r) => r.firm_name], ['Type', (r) => label(r.partner_type)], ['Phone', (r) => displayPhone(r.phone)],
    ['Email', (r) => r.email], ['City', (r) => r.city], ['RERA No', (r) => r.rera_number], ['Status', (r) => label(r.status)], ['KYC Verified', (r) => (Number(r.kyc_verified) ? 'Yes' : 'No')],
    ['Reports To', (r) => r.parent_name], ['Relationship Manager', (r) => r.manager_name], ['Commission %', (r) => Number(r.commission_rate)], ['Override %', (r) => Number(r.override_rate)],
    ['Referrals', (r) => Number(r.referrals)], ['Bookings', (r) => Number(r.bookings)], ['Commission Earned', (r) => Number(r.commission_earned)], ['Registered', (r) => r.created_at],
  ],
};

export const commissions: Resource = {
  name: 'partner-commissions', table: 'partner_commissions', label: 'Commission',
  perms: { view: 'commissions.view', create: 'commissions.approve', edit: 'commissions.approve', delete: 'commissions.approve', export: 'commissions.view' },
  select: `SELECT t.*, cp.partner_code, COALESCE(NULLIF(cp.firm_name, ''), cp.name) AS partner_name, src.partner_code AS source_code, COALESCE(NULLIF(src.firm_name, ''), src.name) AS source_name,
      b.booking_no, b.booking_date, b.status AS booking_status, c.name AS customer_name, pj.name AS project_name, pr.unit_no, ap.name AS approved_by_name, po.payout_no
    FROM partner_commissions t JOIN channel_partners cp ON cp.id = t.partner_id LEFT JOIN channel_partners src ON src.id = t.source_partner_id
    JOIN bookings b ON b.id = t.booking_id JOIN customers c ON c.id = b.customer_id JOIN properties pr ON pr.id = b.property_id JOIN projects pj ON pj.id = pr.project_id
    LEFT JOIN users ap ON ap.id = t.approved_by LEFT JOIN partner_payouts po ON po.id = t.payout_id`,
  fields: {},
  required: [],
  search: ['cp.name', 'cp.firm_name', 'cp.partner_code', 'b.booking_no', 'c.name'],
  softDelete: false,
  filters: {
    status: { col: 't.status', kind: 'enum', values: COMMISSION_STATUS }, partner: { col: 't.partner_id', kind: 'int' }, project: { col: 'pr.project_id', kind: 'int' },
    level: { col: "(CASE WHEN t.level = 0 THEN 'direct' ELSE 'override' END)", kind: 'enum', values: ['direct', 'override'] }, booked: { col: 'b.booking_date', kind: 'range' },
  },
  sorts: { newest: 't.created_at DESC, t.id DESC', amount: 't.amount DESC', booking: 'b.booking_date DESC', partner: 'cp.name ASC' },
  defaultSort: 't.created_at DESC, t.id DESC',
  numbers: ['base_amount', 'rate', 'amount', 'level'],
  title: (r) => `${r.booking_no ?? 'Booking'} · ${r.partner_name ?? 'Partner'}`,
  exportCols: [
    ['Partner ID', (r) => r.partner_code], ['Partner', (r) => r.partner_name], ['Type', (r) => (Number(r.level) === 0 ? 'Direct' : `Override (Level ${r.level})`)], ['Via', (r) => r.source_name],
    ['Booking', (r) => r.booking_no], ['Booking Date', (r) => r.booking_date], ['Customer', (r) => r.customer_name], ['Project', (r) => r.project_name], ['Unit', (r) => r.unit_no],
    ['Agreement Value', (r) => Number(r.base_amount)], ['Rate %', (r) => Number(r.rate)], ['Commission', (r) => Number(r.amount)], ['Status', (r) => label(r.status)], ['Payout', (r) => r.payout_no],
  ],
};

export const payouts: Resource = {
  name: 'partner-payouts', table: 'partner_payouts', label: 'Payout',
  perms: { view: 'commissions.view', create: 'commissions.pay', edit: 'commissions.pay', delete: 'commissions.pay', export: 'commissions.view' },
  select: `SELECT t.*, cp.partner_code, COALESCE(NULLIF(cp.firm_name, ''), cp.name) AS partner_name, u.name AS created_by_name,
      (SELECT COUNT(*) FROM partner_commissions k WHERE k.payout_id = t.id) AS items
    FROM partner_payouts t JOIN channel_partners cp ON cp.id = t.partner_id LEFT JOIN users u ON u.id = t.created_by`,
  fields: { reference: 'string:120', notes: 'string:500' },
  required: [],
  search: ['t.payout_no', 'cp.name', 'cp.firm_name', 'cp.partner_code', 't.reference'],
  filters: { partner: { col: 't.partner_id', kind: 'int' }, paid: { col: 't.payout_date', kind: 'range' } },
  sorts: { newest: 't.payout_date DESC, t.id DESC', amount: 't.gross_amount DESC' },
  defaultSort: 't.payout_date DESC, t.id DESC',
  numbers: ['gross_amount', 'tds_rate', 'tds_amount', 'net_amount', 'items'],
  title: (r) => String(r.payout_no ?? 'Payout'),
  detail: async (r) => ({
    items: (await all(`${commissions.select} WHERE t.payout_id = :id ORDER BY b.booking_date`, { id: r.id })).map((x) => present(commissions, x)),
  }),
  afterDelete: async (r) => {
    const { reversePayout } = await import('../controllers/partners.js');
    await reversePayout(Number(r.id));
  },
  exportCols: [
    ['Payout No', (r) => r.payout_no], ['Date', (r) => r.payout_date], ['Partner ID', (r) => r.partner_code], ['Partner', (r) => r.partner_name], ['Gross', (r) => Number(r.gross_amount)],
    ['TDS %', (r) => Number(r.tds_rate)], ['TDS', (r) => Number(r.tds_amount)], ['Net Paid', (r) => Number(r.net_amount)], ['Method', (r) => label(r.method)], ['Reference', (r) => r.reference],
  ],
};

export { nextNumber };
