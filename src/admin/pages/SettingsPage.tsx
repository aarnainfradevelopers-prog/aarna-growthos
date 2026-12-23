import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { Main, Muted, StageBadge, Status } from '../crm/cells';
import type { FieldDef } from '../crm/fields';
import { opts } from '../crm/labels';
import { refreshOptions } from '../crm/options';
import { ModuleTabs, PageHeader, Panel, type Column } from '../ui/kit';
import { useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { ErrorState } from '@/components/ui/States';
import { PageSkeleton } from '@/components/ui/Skeleton';
import { useSearchParams } from '@/lib/router';

const GROUPS: { title: string; subtitle?: string; fields: [string, string, string?, ('textarea' | 'eligibility')?][] }[] = [
  { title: 'Company', subtitle: 'Printed On Quotations', fields: [['company_name', 'Company Name'], ['company_phone', 'Phone'], ['company_email', 'Email'], ['company_gstin', 'GSTIN'], ['company_address', 'Address', undefined, 'textarea']] },
  { title: 'Documents & Defaults', fields: [
    ['quote_prefix', 'Quotation Number Prefix', 'e.g. QT- gives QT-2026-0001'], ['booking_prefix', 'Booking Number Prefix', 'e.g. BK- gives BK-2026-0001'],
    ['default_tax_rate', 'Default Tax Rate (%)', 'Applied To New Quotations'], ['quote_validity_days', 'Quotation Validity (Days)'],
    ['reservation_days', 'Reservation Period (Days)', 'Default Length Of A Unit Reservation'],
    ['quote_terms', 'Default Quotation Terms', undefined, 'textarea'],
  ] },
  { title: 'Channel Partners', subtitle: 'Partner IDs, Referral Protection And Commission Payouts', fields: [
    ['partner_prefix', 'Partner ID Prefix', 'e.g. CP- gives CP-2026-0001'], ['payout_prefix', 'Payout Number Prefix', 'e.g. CPP- gives CPP-2026-0001'],
    ['partner_referral_days', 'Referral Protection (Days)', 'A Tagged Referral Can Only Be Moved By A Manager For This Long'],
    ['tds_rate_commission', 'TDS On Commission (%)', 'Default Deduction On Payouts (Section 194H)'],
    ['commission_eligibility', 'Commission Can Be Approved From', 'Booking Stage Needed Before Accounts Approve A Commission', 'eligibility'],
  ] },
];
const ELIGIBILITY = [{ value: 'booked', label: 'Booking' }, { value: 'agreement_signed', label: 'Agreement Signed' }, { value: 'registered', label: 'Registration' }];

interface StageRow { id: number; name: string; kind: string; probability: number; color: string; sort_order: number; is_active: boolean; leads: number }
interface SourceRow { id: number; name: string; is_active: boolean; sort_order: number; leads: number }

const STAGE_FIELDS: FieldDef[] = [
  { name: 'name', label: 'Stage Name', required: true },
  { name: 'kind', label: 'Kind', type: 'select', options: opts(['open', 'won', 'lost']), required: true, initial: 'open', hint: 'Won And Lost Stages Close A Lead.' },
  { name: 'probability', label: 'Probability (%)', type: 'number', initial: '20' },
  { name: 'color', label: 'Colour', type: 'color', initial: '#962626' },
  { name: 'sort_order', label: 'Order', type: 'number', initial: '10' },
  { name: 'is_active', label: 'Active', type: 'bool', initial: true },
];
const SOURCE_FIELDS: FieldDef[] = [
  { name: 'name', label: 'Source Name', required: true, placeholder: 'E.g. Property Expo, 99acres, Channel Partner' },
  { name: 'sort_order', label: 'Order', type: 'number', initial: '10' },
  { name: 'is_active', label: 'Active', type: 'bool', initial: true },
];

export default function SettingsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs: ['company' | 'stages' | 'sources' | 'hr', string][] = [
    ...(can('settings.manage') ? [['company', 'Company & Documents'] as ['company', string]] : []),
    ...(can('pipeline.manage') ? [['stages', 'Pipeline Stages'] as ['stages', string], ['sources', 'Lead Sources'] as ['sources', string]] : []),
    ...(can('hr.settings') ? [['hr', 'HR & Payroll'] as ['hr', string]] : []),
  ];
  const tab = (tabs.find(([k]) => k === params.get('tab'))?.[0] ?? tabs[0]?.[0]) as 'company' | 'stages' | 'sources' | 'hr';
  return (
    <>
      <PageHeader title="Settings" description="Company Details For Documents, Numbering, Defaults, And How Your Pipeline Is Set Up." />
      {tabs.length > 1 && <ModuleTabs label="Settings" tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />}
      {tab === 'company' && <Company />}
      {tab === 'stages' && <Stages />}
      {tab === 'sources' && <Sources />}
      {tab === 'hr' && <HrSettings />}
    </>
  );
}

function Company() {
  const { data, error, loading, reload } = useAdminQuery<{ settings: Record<string, string | null> }>('/settings');
  const [v, setV] = useState<Record<string, string>>({});
  const { errors, busy, save } = useSave();
  useEffect(() => {
    if (data) setV(Object.fromEntries(Object.entries(data.settings).map(([k, x]) => [k, x ?? ''])));
  }, [data]);
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  if (loading || !data) return <PageSkeleton />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save(() => adminApi.put('/settings', { settings: v }), 'Settings Saved.')) reload();
  };
  return (
    <form onSubmit={submit} className="grid gap-4 xl:grid-cols-2">
      {GROUPS.map((g) => (
        <Panel key={g.title} title={g.title} subtitle={g.subtitle}>
          <div className="grid gap-x-4 gap-y-3 md:grid-cols-2">
            {g.fields.map(([k, label, hint, type]) =>
              type === 'textarea' ? (
                <Textarea key={k} className="md:col-span-2" label={label} hint={hint} rows={3} value={v[k] ?? ''} error={errors[k]} onChange={(e) => setV((s) => ({ ...s, [k]: e.target.value }))} />
              ) : type === 'eligibility' ? (
                <Select key={k} label={label} hint={hint} options={ELIGIBILITY} value={v[k] || 'agreement_signed'} error={errors[k]} onChange={(e) => setV((s) => ({ ...s, [k]: e.target.value }))} />
              ) : (
                <Input key={k} label={label} hint={hint} value={v[k] ?? ''} error={errors[k]} onChange={(e) => setV((s) => ({ ...s, [k]: e.target.value }))} />
              ),
            )}
          </div>
        </Panel>
      ))}
      <div className="flex justify-end xl:col-span-2"><Button type="submit" loading={busy}>Save Settings</Button></div>
    </form>
  );
}

function Stages() {
  const columns: Column<StageRow>[] = useMemo(() => [
    { key: 'order', header: '#', render: (s) => <Muted>{s.sort_order}</Muted> },
    { key: 'name', header: 'Stage', render: (s) => <StageBadge name={s.name} color={s.color} kind={s.kind} /> },
    { key: 'kind', header: 'Kind', render: (s) => <Status value={s.kind} /> },
    { key: 'prob', header: 'Probability', render: (s) => <span className="tabular-nums">{s.probability}%</span> },
    { key: 'leads', header: 'Leads', render: (s) => <span className="tabular-nums">{s.leads}</span> },
    { key: 'active', header: 'Status', render: (s) => <Status value={s.is_active ? 'active' : 'on_hold'} /> },
  ], []);
  return (
    <ResourcePage<StageRow>
      embedded
      resource="stages"
      title="Pipeline Stages"
      singular="stage"
      description="Stages Appear On The Pipeline Board In This Order. Probability Weights The Forecast."
      perms={{ create: 'pipeline.manage', edit: 'pipeline.manage', delete: 'pipeline.manage' }}
      columns={columns}
      fields={STAGE_FIELDS}
      searchPlaceholder="Stage Name"
      canDelete={(s) => s.leads === 0}
      onChanged={refreshOptions}
      formSize="md"
    />
  );
}

function Sources() {
  const columns: Column<SourceRow>[] = useMemo(() => [
    { key: 'name', header: 'Source', render: (s) => <Main title={s.name} /> },
    { key: 'leads', header: 'Leads', render: (s) => <span className="tabular-nums">{s.leads}</span> },
    { key: 'active', header: 'Status', render: (s) => <Status value={s.is_active ? 'active' : 'on_hold'} /> },
  ], []);
  return (
    <ResourcePage<SourceRow>
      embedded
      resource="lead-sources"
      title="Lead Sources"
      singular="lead source"
      description="Where Leads Come From. Inactive Sources Stay On Old Leads But Can’t Be Chosen For New Ones."
      perms={{ create: 'pipeline.manage', edit: 'pipeline.manage', delete: 'pipeline.manage', export: 'pipeline.manage' }}
      columns={columns}
      fields={SOURCE_FIELDS}
      searchPlaceholder="Source Name"
      canDelete={(s) => s.leads === 0}
      onChanged={refreshOptions}
      formSize="md"
    />
  );
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
interface LeaveTypeRow { id: number; code: string; name: string; is_paid: boolean; monthly_credit: number; carry_forward: boolean; is_active: boolean; requests: number }
const LEAVE_TYPE_FIELDS: FieldDef[] = [
  { name: 'code', label: 'Code', required: true, placeholder: 'E.g. PL' },
  { name: 'name', label: 'Name', required: true },
  { name: 'is_paid', label: 'Paid Leave', type: 'bool', initial: true },
  { name: 'monthly_credit', label: 'Days Credited Per Month', type: 'money', initial: '0', hint: '0 = No Balance (E.g. Unpaid Leave).' },
  { name: 'carry_forward', label: 'Unused Days Carry Forward Within The Year', type: 'bool' },
  { name: 'is_active', label: 'Active', type: 'bool', initial: true },
];

function HrSettings() {
  const { data, error, loading, reload } = useAdminQuery<{ settings: Record<string, string> }>('/hr-settings');
  const [v, setV] = useState<Record<string, string>>({});
  const { errors, busy, save } = useSave();
  useEffect(() => {
    if (data) setV(data.settings);
  }, [data]);
  const leaveColumns: Column<LeaveTypeRow>[] = useMemo(() => [
    { key: 'name', header: 'Leave Type', render: (t) => <Main title={t.name} sub={t.code} /> },
    { key: 'paid', header: 'Paid', render: (t) => <Status value={t.is_paid ? 'paid' : 'pending'} /> },
    { key: 'credit', header: 'Credit', render: (t) => (t.monthly_credit ? `${t.monthly_credit} / month (${t.monthly_credit * 12} a year)` : <Muted>No Balance</Muted>) },
    { key: 'carry', header: 'Unused Credit', render: (t) => (t.monthly_credit ? (t.carry_forward ? 'Carries Forward Within The Year' : 'Lapses At Month End') : <Muted>—</Muted>) },
    { key: 'active', header: 'Status', render: (t) => <Status value={t.is_active ? 'active' : 'on_hold'} /> },
  ], []);
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  if (loading || !data) return <PageSkeleton />;
  const off = (v.hr_weekly_off ?? '0').split(',').filter(Boolean);
  const toggleOff = (d: string) => setV((s) => ({ ...s, hr_weekly_off: (off.includes(d) ? off.filter((x) => x !== d) : [...off, d]).sort().join(',') }));
  const field = (k: string, label: string, hint?: string, type = 'text') => <Input key={k} label={label} hint={hint} type={type} value={v[k] ?? ''} error={errors[k]} onChange={(e) => setV((s) => ({ ...s, [k]: e.target.value }))} />;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save(() => adminApi.put('/hr-settings', { settings: v }), 'HR Settings Saved.')) reload();
  };
  return (
    <div className="space-y-5">
      <form onSubmit={submit} className="grid gap-4 xl:grid-cols-2">
        <Panel title="Office Hours & Attendance">
          <div className="grid gap-x-4 gap-y-3 md:grid-cols-2">
            {field('hr_work_start', 'Work starts', 'Check-ins after this + grace are late', 'time')}
            {field('hr_work_end', 'Work ends', undefined, 'time')}
            {field('hr_grace_minutes', 'Grace period (minutes)')}
            {field('hr_lates_per_half_day', 'Late arrivals per ½ day pay cut', '0 = no penalty')}
            {field('hr_full_day_hours', 'Hours for a full day')}
            {field('hr_half_day_hours', 'Hours for a half day', 'Fewer hours count as absent')}
          </div>
          <fieldset className="mt-4">
            <legend className="mb-1.5 text-[0.8rem] font-medium">Weekly Off</legend>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAY_NAMES.map((d, i) => (
                <button key={d} type="button" aria-pressed={off.includes(String(i))} onClick={() => toggleOff(String(i))} className={off.includes(String(i)) ? 'rounded-full bg-brand-600 px-3 py-1 text-xs font-medium text-white' : 'glass-input rounded-full px-3 py-1 text-xs text-ink-muted hover:text-ink'}>{d.slice(0, 3)}</button>
              ))}
            </div>
            {errors.hr_weekly_off && <p className="mt-1 text-xs text-red-700">{errors.hr_weekly_off}</p>}
          </fieldset>
        </Panel>
        <Panel title="Payroll">
          <div className="grid gap-x-4 gap-y-3 md:grid-cols-2">
            {field('employee_prefix', 'Employee ID prefix', 'e.g. EMP- gives EMP-0001')}
            {field('hr_pf_rate', 'PF rate (%)', 'Employee share, on earned basic')}
            {field('hr_pf_wage_cap', 'PF wage ceiling (₹ / month)', 'Basic above this isn’t counted for PF')}
          </div>
          <p className="mt-4 text-xs text-ink-soft">Loss Of Pay = Absent Days + Unpaid Leave + Days With A Missing Check-Out + The Late-Arrival Penalty. Weekly Offs, Holidays And Paid Leave Are Paid.</p>
        </Panel>
        <div className="flex justify-end xl:col-span-2"><Button type="submit" loading={busy}>Save HR Settings</Button></div>
      </form>
      <ResourcePage<LeaveTypeRow>
        embedded resource="leave-types" title="Leave Types" singular="leave type"
        description="Default Policy: Paid Leave — 1 Day Credited Every Month (12 A Year), Unused Monthly Credit Lapses At Month End. Unpaid Leave Reduces Salary."
        perms={{ create: 'hr.settings', edit: 'hr.settings', delete: 'hr.settings' }}
        columns={leaveColumns} fields={LEAVE_TYPE_FIELDS} searchPlaceholder="Leave Type" canDelete={(t) => t.requests === 0} formSize="md"
      />
    </div>
  );
}
