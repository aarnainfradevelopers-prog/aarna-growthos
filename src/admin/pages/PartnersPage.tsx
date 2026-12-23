import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, BadgeCheck, ChevronDown, ChevronRight, Clock3, IndianRupee, Network, Pencil, ShieldAlert, ShieldCheck, Users, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { RecordDialog, ResourcePage } from '../crm/ResourcePage';
import { DateCell, Facts, Main, Money, Muted, PhoneCell, StageBadge, Status } from '../crm/cells';
import { LookupSelect, useUserFilterOptions, type FieldDef } from '../crm/fields';
import { opts } from '../crm/labels';
import { ModuleTabs, PageHeader, Panel, StatCard, type Column } from '../ui/kit';
import { DialogActions, useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { inr } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Link, useParams, useSearchParams } from '@/lib/router';
import { useToast } from '@/context/ToastContext';

// ------------------------------------------------------------------ shared
export interface Partner {
  id: number; partner_code: string; name: string; firm_name: string | null; partner_type: string; phone: string; alt_phone: string | null; email: string | null;
  city: string | null; address: string | null; rera_number: string | null; pan_no: string | null; gstin?: string | null; bank_account_name?: string | null;
  bank_account_no?: string | null; bank_ifsc?: string | null; parent_id: number | null; parent_name: string | null; parent_code: string | null;
  relationship_manager_id: number | null; manager_name: string | null; commission_rate: number; override_rate: number; status: string; status_note: string | null;
  kyc_verified: number; verified_by_name: string | null; verified_at: string | null; approved_by_name: string | null; approved_at: string | null; notes: string | null;
  sub_partners: number; referrals: number; bookings: number; commission_earned: number; commission_due: number; created_at: string;
}

const PARTNER_TYPES = ['individual', 'firm', 'company'] as const;
const PARTNER_STATUS = ['pending', 'approved', 'suspended', 'rejected'] as const;
const displayName = (p: { firm_name?: string | null; name: string }) => p.firm_name || p.name;

function partnerFields(finance: boolean): FieldDef[] {
  return [
    { name: 'name', label: 'Contact Person', required: true },
    { name: 'firm_name', label: 'Firm / Company Name', placeholder: 'Leave Blank For An Individual' },
    { name: 'partner_type', label: 'Partner Type', type: 'select', options: opts(PARTNER_TYPES), initial: 'individual', required: true },
    { name: 'phone', label: 'Mobile', type: 'phone', required: true },
    { name: 'alt_phone', label: 'Alternate Phone', type: 'phone' },
    { name: 'email', label: 'Email', type: 'email' },
    { name: 'city', label: 'City' },
    { name: 'rera_number', label: 'RERA Agent Registration No.' },
    { name: 'pan_no', label: 'PAN', placeholder: 'ABCDE1234F' },
    ...(finance
      ? ([
          { name: 'gstin', label: 'GSTIN' },
          { name: 'bank_account_name', label: 'Bank Account Name' },
          { name: 'bank_account_no', label: 'Bank Account No.' },
          { name: 'bank_ifsc', label: 'IFSC', placeholder: 'HDFC0001234' },
        ] as FieldDef[])
      : []),
    { name: 'parent_id', label: 'Reports To (Parent Partner)', type: 'lookup', lookup: 'partners', hint: 'Leave Blank For A Top-Level Partner.' },
    { name: 'relationship_manager_id', label: 'Relationship Manager', type: 'user', hint: 'Staff Member Who Looks After This Partner.' },
    { name: 'commission_rate', label: 'Commission (%)', type: 'number', initial: '2', hint: 'Of The Agreement Value On Their Own Bookings (Up To 40%).' },
    { name: 'override_rate', label: 'Override On Sub-Partners (%)', type: 'number', initial: '0', hint: 'Earned On Bookings Of Partners Reporting To Them.' },
    { name: 'address', label: 'Address', wide: true },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ];
}

const KycBadge = ({ on }: { on: boolean }) =>
  on ? (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[0.72rem] font-medium text-emerald-700"><BadgeCheck className="h-3.5 w-3.5" aria-hidden /> KYC Verified</span>
  ) : (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[0.72rem] text-ink-soft"><Clock3 className="h-3.5 w-3.5" aria-hidden /> KYC Pending</span>
  );

interface Summary {
  partners: { approved: number; pending: number; suspended: number; ready: number };
  referrals: { total: number; last30: number; won: number };
  commissions: { pending: number; approved: number; paid: number } | null;
  eligibility: string; referral_days: number; tds_rate: number;
}

function SummaryTiles() {
  const { data } = useAdminQuery<Summary>('/partners/summary');
  if (!data) return <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-4"><Skeleton className="h-[4.5rem] rounded-2xl" /><Skeleton className="h-[4.5rem] rounded-2xl" /><Skeleton className="h-[4.5rem] rounded-2xl" /><Skeleton className="h-[4.5rem] rounded-2xl" /></div>;
  return (
    <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-4 lg:gap-3">
      <StatCard label="Active Partners" value={data.partners.approved} icon={<ShieldCheck />} hint={data.partners.suspended ? `${data.partners.suspended} Suspended` : 'Approved And Earning'} to="/admin/partners?status=approved" />
      <StatCard label="Awaiting Approval" value={data.partners.pending} icon={<Clock3 />} tone={data.partners.ready ? 'alert' : undefined} hint={data.partners.ready ? `${data.partners.ready} KYC Verified, Ready` : 'Registered, Not Yet Approved'} to="/admin/partners?status=pending" />
      <StatCard label="Referrals" value={data.referrals.total} icon={<Users />} hint={`${data.referrals.last30} In 30 Days · ${data.referrals.won} Won`} to="/admin/partner-referrals" />
      {data.commissions ? (
        <StatCard label="Commission Due" value={inr(data.commissions.pending + data.commissions.approved, true)} icon={<IndianRupee />} hint={`${inr(data.commissions.approved, true)} Approved To Pay`} to="/admin/commissions" />
      ) : (
        <StatCard label="Protection Period" value={`${data.referral_days} Days`} icon={<ShieldAlert />} hint="Referral Ownership Lock" />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ list
export default function PartnersPage() {
  const { can } = useAuth();
  const users = useUserFilterOptions(false);
  const fields = useMemo(() => partnerFields(can('commissions.view')), [can]);
  const columns: Column<Partner>[] = useMemo(() => [
    { key: 'partner', header: 'Partner', render: (p) => <Main title={displayName(p)} sub={[p.partner_code, p.firm_name ? p.name : null, p.city].filter(Boolean).join(' · ')} to={`/admin/partners/${p.id}`} /> },
    { key: 'phone', header: 'Phone', render: (p) => <PhoneCell phone={p.phone} /> },
    { key: 'status', header: 'Status', render: (p) => <div className="flex flex-col items-start gap-1"><Status value={p.status} /><KycBadge on={!!p.kyc_verified} /></div> },
    { key: 'parent', header: 'Reports To', render: (p) => <Muted>{p.parent_name}</Muted> },
    { key: 'rate', header: 'Commission', render: (p) => <span className="tabular-nums">{p.commission_rate}%{p.override_rate > 0 && <span className="text-ink-soft"> + {p.override_rate}%</span>}</span> },
    { key: 'refs', header: 'Referrals', render: (p) => <span className="tabular-nums">{p.referrals}</span> },
    { key: 'bookings', header: 'Bookings', render: (p) => <span className="tabular-nums">{p.bookings}</span> },
    ...(can('commissions.view') ? [{ key: 'earned', header: 'Earned', render: (p: Partner) => <Money v={p.commission_earned} compact /> }] : []),
    { key: 'rm', header: 'Manager', render: (p) => <Muted>{p.manager_name}</Muted> },
  ], [can]);
  return (
    <ResourcePage<Partner>
      resource="partners"
      title="Channel Partners"
      singular="partner"
      description="Brokers And Firms Who Refer Buyers: Registration, KYC, Approval And Their Performance."
      perms={{ create: 'partners.create', edit: 'partners.edit', delete: 'partners.delete', export: 'partners.view' }}
      columns={columns}
      fields={fields}
      formSize="lg"
      searchPlaceholder="Name, Firm, Phone, Partner ID Or RERA"
      filters={[
        { key: 'status', label: 'Status', options: opts(PARTNER_STATUS), allLabel: 'Any Status' },
        { key: 'type', label: 'Type', options: opts(PARTNER_TYPES), allLabel: 'Any Type' },
        { key: 'kyc', label: 'KYC', options: [{ value: '1', label: 'KYC Verified' }, { value: '0', label: 'KYC Pending' }], allLabel: 'Any KYC' },
        { key: 'manager', label: 'Manager', options: [{ value: 'me', label: 'Managed By Me' }, ...users.filter((u) => u.value !== 'me')], allLabel: 'Any Manager' },
      ]}
      range={{ label: 'Registered' }}
      sorts={[['newest', 'Newest First'], ['name', 'Name A–Z'], ['code', 'Partner ID'], ['bookings', 'Most Bookings'], ...(can('commissions.view') ? [['earned', 'Highest Earnings'] as [string, string]] : [])]}
      canDelete={(p) => p.bookings === 0 && p.sub_partners === 0}
      above={() => <SummaryTiles />}
      emptyText="channel partners"
    />
  );
}

// ------------------------------------------------------------------ detail
interface PartnerDetail {
  item: Partner;
  upline: { id: number; partner_code: string; name: string; status: string }[];
  sub_partners_list: { id: number; partner_code: string; name: string; firm_name: string | null; status: string; city: string | null; referrals: number }[];
  referrals_list: { id: number; name: string; phone: string; partner_tagged_at: string | null; created_at: string; stage_name: string; stage_kind: string; assigned_name: string | null; project_name: string | null }[];
  referral_days: number;
  bookings_list: { id: number; booking_no: string; booking_date: string; status: string; agreement_value: number; customer_name: string; project_name: string; unit_no: string }[];
  commissions: Commission[];
  payouts: Payout[];
  totals: { earned: number; pending: number; approved: number; paid: number } | null;
}

function StatusDialog({ partner, target, onClose, onDone }: { partner: Partner; target: string | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { errors, busy, save } = useSave();
  const needsNote = target === 'rejected' || target === 'suspended';
  const titles: Record<string, string> = { approved: 'Approve Partner', rejected: 'Reject Registration', suspended: 'Suspend Partner', pending: 'Return To Review' };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const done: Record<string, string> = { approved: 'Partner Approved.', rejected: 'Registration Rejected.', suspended: 'Partner Suspended.', pending: 'Returned To Review.' };
    if (await save(() => adminApi.post(`/partners/${partner.id}/status`, { status: target, note: note || null }), done[target!])) {
      setNote('');
      onDone();
    }
  };
  return (
    <Modal open={!!target} onClose={onClose} title={target ? titles[target] : ''} description={`${partner.partner_code} · ${displayName(partner)}`}>
      <form onSubmit={submit} className="space-y-4">
        {target === 'approved' && <p className="text-sm text-ink-muted">Approved Partners Can Be Tagged On Leads And Bookings And Earn {partner.commission_rate}% Commission{partner.override_rate > 0 ? `, Plus ${partner.override_rate}% On Their Sub-Partners’ Bookings` : ''}.</p>}
        {target === 'suspended' && <p className="text-sm text-ink-muted">A Suspended Partner Keeps Commissions Already Calculated But Cannot Be Tagged On New Leads Or Earn On New Bookings.</p>}
        <Textarea label={needsNote ? 'Reason' : 'Note (Optional)'} required={needsNote} rows={3} value={note} error={errors.note || errors.status} onChange={(e) => setNote(e.target.value)} />
        <DialogActions onCancel={onClose} busy={busy} label={target ? titles[target] : ''} />
      </form>
    </Modal>
  );
}

export function PartnerDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data, error, loading, reload } = useAdminQuery<PartnerDetail>(`/partners/${id}`);
  const [edit, setEdit] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const { busy, save } = useSave();
  const fields = useMemo(() => partnerFields(can('commissions.view')), [can]);
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data) return loading ? <Skeleton className="h-64 w-full rounded-card" /> : null;
  const p = data.item;
  const approver = can('partners.approve');
  const verify = (on: boolean) => save(() => adminApi.post(`/partners/${p.id}/verify`, { verified: on }), on ? 'KYC Marked As Verified.' : 'KYC Verification Removed.').then((ok) => ok && reload());
  const protectedUntil = (t: string | null) => {
    if (!t) return null;
    const until = new Date(Date.parse(t.replace(' ', 'T') + '+05:30') + data.referral_days * 86_400_000);
    return until > new Date() ? until : null;
  };
  return (
    <>
      <Link to="/admin/partners" className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-brand-700"><ArrowLeft className="h-4 w-4" aria-hidden /> Channel Partners</Link>
      <PageHeader
        eyebrow={p.partner_code}
        title={displayName(p)}
        description={[p.firm_name ? p.name : null, p.city, p.partner_type === 'individual' ? 'Individual' : p.partner_type === 'firm' ? 'Firm' : 'Company'].filter(Boolean).join(' · ')}
        actions={
          <>
            {approver && !p.kyc_verified && <Button size="sm" variant="outline" loading={busy} icon={<BadgeCheck className="h-4 w-4" aria-hidden />} onClick={() => verify(true)}>Mark KYC Verified</Button>}
            {approver && p.status === 'pending' && <Button size="sm" variant="accent" onClick={() => setTarget('approved')} disabled={!p.kyc_verified} title={p.kyc_verified ? undefined : 'Verify KYC First'}>Approve</Button>}
            {approver && p.status === 'pending' && <Button size="sm" variant="ghost" onClick={() => setTarget('rejected')}>Reject</Button>}
            {approver && p.status === 'approved' && <Button size="sm" variant="ghost" onClick={() => setTarget('suspended')}>Suspend</Button>}
            {approver && (p.status === 'suspended' || p.status === 'rejected') && <Button size="sm" variant="outline" onClick={() => setTarget(p.kyc_verified && p.status === 'suspended' ? 'approved' : 'pending')}>{p.status === 'suspended' && p.kyc_verified ? 'Re-Approve' : 'Return To Review'}</Button>}
            {can('partners.edit') && <Button size="sm" icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setEdit(true)}>Edit</Button>}
          </>
        }
      />
      {p.status_note && (p.status === 'suspended' || p.status === 'rejected') && (
        <p className="mb-4 rounded-plate bg-red-50/80 px-3.5 py-2.5 text-sm text-red-800 ring-1 ring-inset ring-red-100">{p.status === 'suspended' ? 'Suspended' : 'Rejected'}: {p.status_note}</p>
      )}
      {data.totals && (
        <div className="mb-4 grid grid-cols-2 gap-2.5 md:grid-cols-4 lg:gap-3">
          <StatCard label="Earned" value={inr(data.totals.earned, true)} icon={<IndianRupee />} hint="All Commissions, Not Cancelled" />
          <StatCard label="Pending" value={inr(data.totals.pending, true)} icon={<Clock3 />} hint="Waiting For Booking Stage / Approval" />
          <StatCard label="Approved To Pay" value={inr(data.totals.approved, true)} icon={<BadgeCheck />} hint={can('commissions.pay') && data.totals.approved > 0 ? <Link to={`/admin/commissions?tab=payouts&pay=${p.id}`} className="text-brand-700 hover:underline">Record Payout</Link> : 'Ready For The Next Payout'} />
          <StatCard label="Paid" value={inr(data.totals.paid, true)} icon={<Wallet />} hint={`${data.payouts.length} Payout(s)`} />
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-[1fr_1.4fr]">
        <div className="space-y-5">
          <Panel title="Profile & KYC">
            <Facts items={[
              ['Status', <span key="s" className="flex flex-wrap items-center gap-2"><Status value={p.status} /><KycBadge on={!!p.kyc_verified} /></span>],
              ['Mobile', <PhoneCell key="p" phone={p.phone} />], ['Alternate Phone', p.alt_phone ? <PhoneCell key="a" phone={p.alt_phone} /> : null], ['Email', p.email],
              ['RERA No.', p.rera_number], ['PAN', p.pan_no], ...(can('commissions.view') ? ([['GSTIN', p.gstin ?? null], ['Bank', p.bank_account_no ? `${p.bank_account_name ?? ''} · ${p.bank_account_no} · ${p.bank_ifsc ?? ''}` : null]] as [string, ReactNode][]) : []),
              ['Commission', `${p.commission_rate}% Of Agreement Value`], ['Override', p.override_rate > 0 ? `${p.override_rate}% On Sub-Partners’ Bookings` : 'None'],
              ['Relationship Manager', p.manager_name], ['Address', p.address],
              ['KYC Verified', p.verified_at ? `${p.verified_by_name ?? ''} · ${p.verified_at.slice(0, 10)}` : null], ['Approved', p.approved_at ? `${p.approved_by_name ?? ''} · ${p.approved_at.slice(0, 10)}` : null],
              ['Registered', <DateCell key="r" v={p.created_at} />],
            ]} />
            {approver && !!p.kyc_verified && p.status !== 'approved' && <button type="button" className="mt-3 text-xs text-ink-soft hover:text-red-700 hover:underline" onClick={() => verify(false)}>Remove KYC Verification</button>}
            {p.notes && <p className="mt-4 whitespace-pre-wrap rounded-plate bg-white/60 p-3 text-sm text-ink-muted ring-1 ring-inset ring-stone-200/70">{p.notes}</p>}
          </Panel>
          <Panel title="Hierarchy" subtitle="Who This Partner Reports To, And Who Reports To Them" actions={<Link to="/admin/partner-hierarchy" className="whitespace-nowrap text-xs font-medium text-brand-700 hover:underline">Full Tree</Link>}>
            {data.upline.length > 0 ? (
              <ol className="mb-3 flex flex-wrap items-center gap-1.5 text-sm">
                {[...data.upline].reverse().map((u) => (
                  <li key={u.id} className="flex items-center gap-1.5"><Link to={`/admin/partners/${u.id}`} className="text-brand-700 hover:underline">{u.name}</Link><ChevronRight className="h-3.5 w-3.5 text-ink-soft" aria-hidden /></li>
                ))}
                <li className="font-semibold">{displayName(p)}</li>
              </ol>
            ) : <p className="mb-3 text-sm text-ink-muted">Top-Level Partner.</p>}
            {data.sub_partners_list.length === 0 ? <p className="text-sm text-ink-soft">No Sub-Partners.</p> : (
              <ul className="divide-y divide-stone-200/60 text-sm">
                {data.sub_partners_list.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0"><Link to={`/admin/partners/${s.id}`} className="font-medium text-brand-700 hover:underline">{displayName(s)}</Link><p className="truncate text-xs text-ink-soft">{s.partner_code}{s.city ? ` · ${s.city}` : ''} · {s.referrals} Referrals</p></div>
                    <Status value={s.status} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
        <div className="space-y-5">
          <Panel title="Referrals" subtitle={`Leads Tagged To This Partner · Protected For ${data.referral_days} Days`} bodyClass="px-2 pb-3 pt-1" actions={<Link to={`/admin/partner-referrals?partner=${p.id}`} className="text-xs font-medium text-brand-700 hover:underline">All</Link>}>
            {data.referrals_list.length === 0 ? <p className="px-3 py-3 text-sm text-ink-muted">No Referrals Yet. Tag This Partner On A Lead To Record One.</p> : (
              <ul className="divide-y divide-stone-200/60 text-sm">
                {data.referrals_list.slice(0, 12).map((l) => {
                  const until = protectedUntil(l.partner_tagged_at);
                  return (
                    <li key={l.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0"><Link to={`/admin/leads/${l.id}`} className="font-medium text-brand-700 hover:underline">{l.name}</Link><p className="truncate text-xs text-ink-soft">{[l.project_name, l.assigned_name].filter(Boolean).join(' · ') || l.phone}{until ? ` · Protected Till ${until.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}</p></div>
                      <StageBadge name={l.stage_name} kind={l.stage_kind} />
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
          <Panel title="Bookings" bodyClass="px-2 pb-3 pt-1">
            {data.bookings_list.length === 0 ? <p className="px-3 py-3 text-sm text-ink-muted">No Bookings Yet.</p> : (
              <ul className="divide-y divide-stone-200/60 text-sm">
                {data.bookings_list.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0"><Link to={`/admin/bookings/${b.id}`} className="font-medium text-brand-700 hover:underline">{b.booking_no}</Link><p className="truncate text-xs text-ink-soft">{b.customer_name} · {b.project_name} · Unit {b.unit_no}</p></div>
                    <span className="flex items-center gap-2"><Money v={b.agreement_value} compact /><Status value={b.status} /></span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {can('commissions.view') && (
            <Panel title="Commissions" bodyClass="px-2 pb-3 pt-1" actions={<Link to={`/admin/commissions?partner=${p.id}`} className="text-xs font-medium text-brand-700 hover:underline">Ledger</Link>}>
              {data.commissions.length === 0 ? <p className="px-3 py-3 text-sm text-ink-muted">No Commissions Yet.</p> : (
                <ul className="divide-y divide-stone-200/60 text-sm">
                  {data.commissions.slice(0, 10).map((k) => (
                    <li key={k.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="min-w-0"><p className="font-medium">{k.booking_no} <span className="font-normal text-ink-soft">· {k.level === 0 ? 'Direct' : `Override · Via ${k.source_name}`}</span></p><p className="truncate text-xs text-ink-soft">{k.customer_name} · {k.rate}% Of {inr(k.base_amount, true)}</p></div>
                      <span className="flex items-center gap-2"><Money v={k.amount} /><Status value={k.status} /></span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </div>
      </div>
      <RecordDialog open={edit} title="Edit Channel Partner" resource="partners" fields={fields} row={p as never} size="lg" onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />
      <StatusDialog partner={p} target={target} onClose={() => setTarget(null)} onDone={() => { setTarget(null); reload(); }} />
    </>
  );
}

// ------------------------------------------------------------------ hierarchy
interface TreeNode { id: number; partner_code: string; name: string; contact: string | null; status: string; city: string | null; parent_id: number | null; commission_rate: number; override_rate: number; manager_name: string | null; referrals: number; bookings: number }

export function PartnerHierarchyPage() {
  const { data, error, loading, reload } = useAdminQuery<{ partners: TreeNode[] }>('/partners/tree');
  const [q, setQ] = useState('');
  const [closed, setClosed] = useState<Set<number>>(new Set());
  const kids = useMemo(() => {
    const m = new Map<number | null, TreeNode[]>();
    for (const n of data?.partners ?? []) m.set(n.parent_id, [...(m.get(n.parent_id) ?? []), n]);
    return m;
  }, [data]);
  const match = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t || !data) return null;
    const byId = new Map(data.partners.map((n) => [n.id, n]));
    const keep = new Set<number>();
    for (const n of data.partners) {
      if (![n.name, n.partner_code, n.city ?? '', n.contact ?? ''].some((s) => s.toLowerCase().includes(t))) continue;
      let cur: TreeNode | undefined = n;
      while (cur && !keep.has(cur.id)) {
        keep.add(cur.id);
        cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
      }
    }
    return keep;
  }, [q, data]);
  const toggle = (id: number) => setClosed((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const render = (parent: number | null, depth: number): ReactNode => {
    const list = (kids.get(parent) ?? []).filter((n) => !match || match.has(n.id));
    if (!list.length) return null;
    return (
      <ul className={cn(depth > 0 && 'ml-3 border-l border-dashed border-stone-300/80 pl-3 sm:ml-5 sm:pl-4')}>
        {list.map((n) => {
          const childCount = (kids.get(n.id) ?? []).length;
          const open = !closed.has(n.id) || !!match;
          return (
            <li key={n.id} className="py-1">
              <div className="flex items-center gap-2 rounded-xl bg-white/70 px-2.5 py-2 ring-1 ring-inset ring-stone-200/70">
                {childCount > 0 ? (
                  <button type="button" onClick={() => toggle(n.id)} className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-soft hover:bg-stone-100" aria-label={open ? `Collapse ${n.name}` : `Expand ${n.name}`} aria-expanded={open}>
                    {open ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
                  </button>
                ) : <span className="h-6 w-6 shrink-0" aria-hidden />}
                <div className="min-w-0 flex-1">
                  <Link to={`/admin/partners/${n.id}`} className="font-medium text-brand-700 hover:underline">{n.name}</Link>
                  <p className="truncate text-xs text-ink-soft">{[n.partner_code, n.city, n.manager_name ? `RM ${n.manager_name}` : null].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="hidden shrink-0 items-center gap-4 text-xs text-ink-muted sm:flex">
                  <span className="tabular-nums">{n.commission_rate}%{n.override_rate > 0 ? ` + ${n.override_rate}%` : ''}</span>
                  <span className="tabular-nums">{n.referrals} Refs</span>
                  <span className="tabular-nums">{n.bookings} Bookings</span>
                  {childCount > 0 && <span className="tabular-nums">{childCount} Sub</span>}
                </div>
                {n.status !== 'approved' && <Status value={n.status} />}
              </div>
              {open && render(n.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };
  return (
    <>
      <PageHeader title="Partner Hierarchy" description="The Reporting Tree: Each Partner, The Sub-Partners Reporting To Them, And Who Earns Overrides On Whose Bookings." />
      <div className="filter-bar mb-4"><Input label="Search" hideLabel placeholder="Find A Partner" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {error ? <ErrorState message={error.message} onRetry={reload} /> : loading || !data ? <Skeleton className="h-64 w-full rounded-card" /> : data.partners.length === 0 ? (
        <EmptyState title="No Channel Partners Yet" message="Register Your First Partner To Start Building The Network." icon={<Network className="h-6 w-6" aria-hidden />} action={<Link to="/admin/partners?add=1" className="text-sm font-medium text-brand-700 hover:underline">Register A Partner</Link>} />
      ) : (
        <Panel bodyClass="p-3 sm:p-4">{render(null, 0) ?? <p className="px-2 py-4 text-sm text-ink-muted">No Partner Matches “{q}”.</p>}</Panel>
      )}
    </>
  );
}

// ------------------------------------------------------------------ referrals (leads tagged to partners)
interface ReferralLead { id: number; name: string; phone: string; city: string | null; stage_name: string; stage_color: string | null; stage_kind: string; partner_id: number; partner_code: string; partner_name: string; partner_tagged_at: string | null; assigned_name: string | null; project_name: string | null }

export function PartnerReferralsPage() {
  const users = useUserFilterOptions();
  const [params] = useSearchParams();
  const partner = params.get('partner');
  const columns: Column<ReferralLead>[] = useMemo(() => [
    { key: 'lead', header: 'Buyer', render: (l) => <Main title={l.name} sub={[l.city, l.project_name].filter(Boolean).join(' · ')} to={`/admin/leads/${l.id}`} /> },
    { key: 'phone', header: 'Phone', render: (l) => <PhoneCell phone={l.phone} /> },
    { key: 'partner', header: 'Referred By', render: (l) => <Main title={l.partner_name} sub={l.partner_code} to={`/admin/partners/${l.partner_id}`} /> },
    { key: 'stage', header: 'Stage', render: (l) => <StageBadge name={l.stage_name} color={l.stage_color} kind={l.stage_kind} /> },
    { key: 'tagged', header: 'Tagged', render: (l) => <DateCell v={l.partner_tagged_at} /> },
    { key: 'owner', header: 'Assigned To', render: (l) => <Muted>{l.assigned_name}</Muted> },
  ], []);
  return (
    <ResourcePage<ReferralLead>
      resource="leads"
      title="Partner Referrals"
      singular="referral"
      description="Every Lead A Channel Partner Brought In. Tag A Partner On A Lead To Record A Referral."
      perms={{ create: undefined, edit: undefined, delete: undefined, export: 'leads.export' }}
      columns={columns}
      fields={[]}
      fixed={{ partner: partner && /^\d+$/.test(partner) ? partner : 'any' }}
      searchPlaceholder="Buyer Name, Phone Or City"
      filters={[
        { key: 'kind', label: 'Outcome', options: [{ value: 'open', label: 'In Progress' }, { value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }], allLabel: 'Any Outcome' },
        { key: 'assigned', label: 'Assigned', options: users, allLabel: 'Everyone' },
      ]}
      range={{ label: 'Created' }}
      sorts={[['newest', 'Newest First'], ['activity', 'Recent Activity']]}
      emptyText="referrals"
    />
  );
}

// ------------------------------------------------------------------ commissions & payouts
export interface Commission {
  id: number; partner_id: number; partner_code: string; partner_name: string; source_name: string | null; booking_id: number; booking_no: string; booking_date: string;
  booking_status: string; customer_name: string; project_name: string; unit_no: string; level: number; base_amount: number; rate: number; amount: number; status: string;
  approved_by_name: string | null; payout_no: string | null; notes: string | null;
}
export interface Payout { id: number; payout_no: string; partner_id: number; partner_code: string; partner_name: string; payout_date: string; gross_amount: number; tds_rate: number; tds_amount: number; net_amount: number; method: string | null; reference: string | null; items: number; created_by_name: string | null }

function CancelCommission({ row, onDone }: { row: Commission | null; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { errors, busy, save } = useSave();
  return (
    <Modal open={!!row} onClose={onDone} title="Cancel Commission" description={row ? `${row.booking_no} · ${row.partner_name} · ${inr(row.amount)}` : ''}>
      <form onSubmit={async (e) => { e.preventDefault(); if (row && (await save(() => adminApi.post(`/partner-commissions/${row.id}/cancel`, { note }), 'Commission Cancelled.'))) { setNote(''); onDone(); } }} className="space-y-4">
        <Textarea label="Reason" required rows={3} value={note} error={errors.note} onChange={(e) => setNote(e.target.value)} />
        <DialogActions onCancel={onDone} busy={busy} label="Cancel Commission" />
      </form>
    </Modal>
  );
}

function CommissionList() {
  const { can } = useAuth();
  const [cancel, setCancel] = useState<Commission | null>(null);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const columns: Column<Commission>[] = useMemo(() => [
    { key: 'partner', header: 'Partner', render: (k) => <Main title={k.partner_name} sub={k.level === 0 ? `${k.partner_code} · Direct` : `${k.partner_code} · Override Via ${k.source_name ?? '—'}`} to={`/admin/partners/${k.partner_id}`} /> },
    { key: 'booking', header: 'Booking', render: (k) => <Main title={k.booking_no} sub={`${k.customer_name} · ${k.project_name} ${k.unit_no}`} to={`/admin/bookings/${k.booking_id}`} /> },
    { key: 'stage', header: 'Booking Stage', render: (k) => <Status value={k.booking_status} /> },
    { key: 'calc', header: 'Calculation', render: (k) => <span className="whitespace-nowrap text-xs text-ink-muted">{k.rate}% × {inr(k.base_amount, true)}</span> },
    { key: 'amount', header: 'Commission', render: (k) => <span className="font-medium"><Money v={k.amount} /></span> },
    { key: 'status', header: 'Status', render: (k) => <div className="flex flex-col items-start gap-0.5"><Status value={k.status} />{k.payout_no && <span className="text-[0.7rem] text-ink-soft">{k.payout_no}</span>}{k.notes && k.status !== 'paid' && <span className="max-w-[14rem] truncate text-[0.7rem] text-ink-soft" title={k.notes}>{k.notes}</span>}</div> },
  ], []);
  return (
    <>
      <ResourcePage<Commission>
        key={tick}
        embedded
        resource="partner-commissions"
        title="Commissions"
        singular="commission"
        perms={{ create: undefined, edit: undefined, delete: undefined, export: 'commissions.view' }}
        columns={columns}
        fields={[]}
        searchPlaceholder="Partner, Partner ID, Booking Or Buyer"
        filters={[
          { key: 'status', label: 'Status', options: opts(['pending', 'approved', 'paid', 'cancelled']), allLabel: 'Any Status' },
          { key: 'level', label: 'Type', options: [{ value: 'direct', label: 'Direct' }, { value: 'override', label: 'Override' }], allLabel: 'Direct & Override' },
        ]}
        range={{ label: 'Booked' }}
        sorts={[['newest', 'Newest First'], ['amount', 'Highest Amount'], ['booking', 'Booking Date'], ['partner', 'Partner A–Z']]}
        rowActions={(k) => can('commissions.approve') && (k.status === 'pending' || k.status === 'approved') ? <Button size="sm" variant="ghost" onClick={() => setCancel(k)}>Cancel</Button> : null}
        bulk={can('commissions.approve') ? (ids, done) => (
          <Button size="sm" loading={busy} onClick={async () => {
            try {
              setBusy(true);
              const r = await adminApi.post<{ approved: number; skipped: string[] }>('/partner-commissions/approve', { ids });
              toast(`${r.approved} Commission(s) Approved${r.skipped.length ? ` · ${r.skipped.length} Skipped: ${r.skipped.slice(0, 2).join('; ')}${r.skipped.length > 2 ? '…' : ''}` : ''}`, r.approved ? 'success' : 'error');
              done();
            } catch (e) {
              toast((e as Error).message, 'error');
            } finally {
              setBusy(false);
            }
          }}>Approve Selected</Button>
        ) : undefined}
        emptyText="commissions"
      />
      <CancelCommission row={cancel} onDone={() => { setCancel(null); setTick((t) => t + 1); }} />
    </>
  );
}

interface Payable { items: { id: number; amount: number; level: number; rate: number; booking_no: string; customer_name: string; project_name: string; unit_no: string }[]; partner: { id: number; partner_code: string; name: string; firm_name: string | null; bank_account_name: string | null; bank_account_no: string | null; bank_ifsc: string | null; pan_no: string | null } | null; tds_rate: number }

function PayoutDialog({ open, initialPartner, onClose, onSaved }: { open: boolean; initialPartner: string; onClose: () => void; onSaved: () => void }) {
  const [partner, setPartner] = useState(initialPartner);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [v, setV] = useState({ payout_date: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10), tds_rate: '', method: 'bank_transfer', reference: '', notes: '' });
  const { data, loading } = useAdminQuery<Payable>(partner ? `/partner-commissions/payable?partner=${partner}` : null);
  const { errors, busy, save } = useSave();
  const items = data?.items ?? [];
  const sel = items.filter((i) => picked.has(i.id));
  const gross = Math.round(sel.reduce((s, i) => s + i.amount, 0) * 100) / 100;
  const tdsRate = v.tds_rate === '' ? data?.tds_rate ?? 0 : Number(v.tds_rate) || 0;
  const tds = Math.round(gross * tdsRate) / 100;
  const pickAll = () => setPicked(new Set(items.map((i) => i.id)));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save(() => adminApi.post('/partner-payouts', { partner_id: Number(partner), commission_ids: [...picked], ...v, tds_rate: v.tds_rate === '' ? null : v.tds_rate }), 'Payout Recorded And Posted To Accounts.')) {
      setPicked(new Set());
      onSaved();
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Record Commission Payout" description="Pays A Partner’s Approved Commissions And Posts The Expense To Accounts." size="lg">
      <form onSubmit={submit} className="space-y-4">
        <LookupSelect label="Channel Partner" resource="partners" required value={partner} onChange={(id) => { setPartner(id); setPicked(new Set()); }} error={errors.partner_id} />
        {partner && (
          <div className="rounded-plate ring-1 ring-inset ring-stone-200/80">
            <div className="flex items-center justify-between gap-2 border-b border-stone-200/70 px-3 py-2 text-xs text-ink-muted">
              <span>Approved, Unpaid Commissions</span>
              {items.length > 0 && <button type="button" className="font-medium text-brand-700 hover:underline" onClick={pickAll}>Select All</button>}
            </div>
            {loading ? <Skeleton className="m-3 h-16" /> : items.length === 0 ? <p className="px-3 py-4 text-sm text-ink-muted">Nothing Approved To Pay For This Partner.</p> : (
              <ul className="max-h-64 divide-y divide-stone-200/60 overflow-y-auto text-sm">
                {items.map((i) => (
                  <li key={i.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-white/70">
                      <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={picked.has(i.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(i.id)) n.delete(i.id); else n.add(i.id); return n; })} />
                      <span className="min-w-0 flex-1"><span className="font-medium">{i.booking_no}</span> <span className="text-ink-soft">· {i.customer_name} · {i.level === 0 ? 'Direct' : 'Override'}</span></span>
                      <Money v={i.amount} />
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {errors.commission_ids && <p className="px-3 pb-2 text-xs text-red-700">{errors.commission_ids}</p>}
          </div>
        )}
        {data?.partner && (
          <p className="text-xs text-ink-soft">{data.partner.bank_account_no ? `Bank: ${data.partner.bank_account_name ?? ''} · ${data.partner.bank_account_no} · ${data.partner.bank_ifsc ?? ''}` : 'No Bank Details On File.'}{data.partner.pan_no ? ` · PAN ${data.partner.pan_no}` : ' · No PAN On File (Higher TDS May Apply).'}</p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="Payout Date" type="date" required value={v.payout_date} error={errors.payout_date} onChange={(e) => setV((s) => ({ ...s, payout_date: e.target.value }))} />
          <Select label="Paid By" options={opts(['bank_transfer', 'upi', 'cheque', 'cash', 'other'])} value={v.method} onChange={(e) => setV((s) => ({ ...s, method: e.target.value }))} />
          <Input label="TDS (%)" inputMode="decimal" placeholder={String(data?.tds_rate ?? 5)} hint="Leave Blank For The Default In Settings." value={v.tds_rate} error={errors.tds_rate} onChange={(e) => setV((s) => ({ ...s, tds_rate: e.target.value }))} />
          <Input label="Reference / UTR" value={v.reference} error={errors.reference} onChange={(e) => setV((s) => ({ ...s, reference: e.target.value }))} />
        </div>
        <Textarea label="Notes" rows={2} value={v.notes} onChange={(e) => setV((s) => ({ ...s, notes: e.target.value }))} />
        <div className="grid grid-cols-3 gap-2 rounded-plate bg-brand-50/50 px-3 py-2.5 text-sm ring-1 ring-inset ring-brand-100">
          <div><p className="text-xs text-ink-soft">Gross</p><p className="font-semibold tabular-nums">{inr(gross)}</p></div>
          <div><p className="text-xs text-ink-soft">TDS {tdsRate}%</p><p className="font-semibold tabular-nums">{inr(tds)}</p></div>
          <div><p className="text-xs text-ink-soft">Net To Pay</p><p className="font-semibold tabular-nums text-brand-700">{inr(Math.round((gross - tds) * 100) / 100)}</p></div>
        </div>
        <DialogActions onCancel={onClose} busy={busy} label="Record Payout" />
      </form>
    </Modal>
  );
}

function PayoutList() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const pay = params.get('pay') ?? '';
  const [open, setOpen] = useState(!!pay);
  const [tick, setTick] = useState(0);
  const columns: Column<Payout>[] = useMemo(() => [
    { key: 'no', header: 'Payout', render: (p) => <Main title={p.payout_no} sub={`${p.items} Commission(s)${p.reference ? ` · ${p.reference}` : ''}`} /> },
    { key: 'partner', header: 'Partner', render: (p) => <Main title={p.partner_name} sub={p.partner_code} to={`/admin/partners/${p.partner_id}`} /> },
    { key: 'date', header: 'Date', render: (p) => <DateCell v={p.payout_date} /> },
    { key: 'gross', header: 'Gross', render: (p) => <Money v={p.gross_amount} /> },
    { key: 'tds', header: 'TDS', render: (p) => <span className="whitespace-nowrap text-ink-muted"><Money v={p.tds_amount} /> <span className="text-xs">({p.tds_rate}%)</span></span> },
    { key: 'net', header: 'Net Paid', render: (p) => <span className="font-medium"><Money v={p.net_amount} /></span> },
    { key: 'method', header: 'Method', render: (p) => <Muted>{p.method ? p.method.split('_').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : ''}</Muted> },
  ], []);
  return (
    <>
      <ResourcePage<Payout>
        key={tick}
        embedded
        resource="partner-payouts"
        title="Payouts"
        singular="payout"
        perms={{ create: 'commissions.pay', edit: 'commissions.pay', delete: 'commissions.pay', export: 'commissions.view' }}
        columns={columns}
        fields={[{ name: 'reference', label: 'Reference / UTR' }, { name: 'notes', label: 'Notes', type: 'textarea' }]}
        onCreate={can('commissions.pay') ? () => setOpen(true) : undefined}
        searchPlaceholder="Payout No, Partner Or Reference"
        range={{ label: 'Paid' }}
        sorts={[['newest', 'Newest First'], ['amount', 'Highest Amount']]}
        emptyText="payouts"
      />
      <PayoutDialog open={open} initialPartner={pay} onClose={() => { setOpen(false); if (pay) setParams((p) => { const n = new URLSearchParams(p); n.delete('pay'); return n; }, { replace: true }); }} onSaved={() => { setOpen(false); setTick((t) => t + 1); }} />
    </>
  );
}

export function CommissionsPage() {
  const [params, setParams] = useSearchParams();
  const { data } = useAdminQuery<Summary>('/partners/summary');
  const tab = params.get('tab') === 'payouts' ? 'payouts' : 'commissions';
  const stage: Record<string, string> = { booked: 'Booking', agreement_signed: 'Agreement Signing', registered: 'Registration' };
  return (
    <>
      <PageHeader title="Commissions & Payouts" description={`Calculated Automatically From Partner Bookings. Approve Once The Booking Reaches ${stage[data?.eligibility ?? 'agreement_signed'] ?? 'Agreement Signing'}, Then Pay In A Payout That Posts To Accounts.`} />
      {data?.commissions && (
        <div className="mb-4 grid grid-cols-3 gap-2.5 lg:gap-3">
          <StatCard label="Pending" value={inr(data.commissions.pending, true)} icon={<Clock3 />} hint="Waiting For Approval" />
          <StatCard label="Approved To Pay" value={inr(data.commissions.approved, true)} icon={<BadgeCheck />} hint="Ready For Payout" />
          <StatCard label="Paid" value={inr(data.commissions.paid, true)} icon={<Wallet />} hint="All Payouts" />
        </div>
      )}
      <ModuleTabs label="Commissions" tabs={[['commissions', 'Commission Ledger'], ['payouts', 'Payouts']]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'commissions' ? <CommissionList /> : <PayoutList />}
    </>
  );
}
