import { useMemo, useState } from 'react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useMutation } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { budget, DateCell, DateTimeCell, Main, Muted, PhoneCell, StageBadge, Status } from '../crm/cells';
import { useUserFilterOptions, type FieldDef } from '../crm/fields';
import { label, opts, PRIORITY, PROPERTY_TYPES } from '../crm/labels';
import { idOptions, useOptions } from '../crm/options';
import type { Column } from '../ui/kit';
import { Button, ButtonLink } from '@/components/ui/Button';
import { GitMerge, PlugZap } from 'lucide-react';
import { parseDate } from '@/lib/format';

export interface Lead {
  id: number; name: string; phone: string; email: string | null; city: string | null; source_id: number | null; source_name: string | null;
  stage_id: number; stage_name: string; stage_kind: string; stage_color: string; probability: number; project_id: number | null; project_name: string | null;
  property_type: string | null; budget_min: number | null; budget_max: number | null; priority: string; assigned_to: number | null; assigned_name: string | null;
  expected_close_date: string | null; lost_reason: string | null; notes: string | null; customer_id: number | null; next_task_at: string | null;
  last_activity_at: string | null; created_at: string;
  partner_id?: number | null; partner_code?: string | null; partner_name?: string | null; partner_tagged_at?: string | null;
  utm_source?: string | null; utm_medium?: string | null; utm_campaign?: string | null; click_id?: string | null;
  enquiry_count?: number; last_enquiry_at?: string | null; origin_channel?: string | null; origin_detail?: string | null;
}

/** Lead form fields; assigning to someone else needs leads.assign. */
export function leadFields(canAssign: boolean, canTagPartner = false): FieldDef[] {
  return [
    { name: 'name', label: 'Full Name', required: true },
    { name: 'phone', label: 'Mobile', type: 'phone', required: true },
    { name: 'email', label: 'Email', type: 'email' },
    { name: 'city', label: 'City' },
    { name: 'source_id', label: 'Source', type: 'source' },
    { name: 'utm_campaign', label: 'Campaign', placeholder: 'e.g. Diwali Plots 2026 · Newspaper Ad', hint: 'Filled Automatically For Google Ads, LinkedIn And Website Leads.' },
    { name: 'stage_id', label: 'Stage', type: 'stage', hint: 'Leave Empty To Start At The First Stage.' },
    { name: 'project_id', label: 'Interested In Project', type: 'project' },
    { name: 'property_type', label: 'Property Type', type: 'select', options: opts(PROPERTY_TYPES) },
    { name: 'budget_min', label: 'Budget From', type: 'money' },
    { name: 'budget_max', label: 'Budget Up To', type: 'money' },
    { name: 'priority', label: 'Priority', type: 'select', options: opts(PRIORITY), required: true, initial: 'medium' },
    ...(canAssign ? [{ name: 'assigned_to', label: 'Assigned To', type: 'user' } as FieldDef] : []),
    ...(canTagPartner ? [{ name: 'partner_id', label: 'Referred By Channel Partner', type: 'lookup', lookup: 'partners', hint: 'Approved Partners Only. The Referral Is Then Protected For Them.' } as FieldDef] : []),
    { name: 'expected_close_date', label: 'Expected Closing', type: 'date' },
    { name: 'lost_reason', label: 'Lost Reason', editOnly: true, show: (v) => !!v.lost_reason },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ];
}

export default function LeadsPage() {
  const { can } = useAuth();
  const o = useOptions();
  const users = useUserFilterOptions();
  const fields = useMemo(() => leadFields(can('leads.assign'), can('partners.create') || can('partners.edit')), [can]);

  const columns: Column<Lead>[] = useMemo(() => [
    { key: 'name', header: 'Lead', className: 'max-w-[200px] xl:max-w-[230px]', render: (l) => <Main title={l.name} sub={[l.city, l.email].filter(Boolean).join(' · ')} to={`/admin/leads/${l.id}`} /> },
    { key: 'phone', header: 'Phone', className: 'whitespace-nowrap', render: (l) => <PhoneCell phone={l.phone} /> },
    { key: 'stage', header: 'Stage', className: 'whitespace-nowrap', render: (l) => (
      <div className="flex flex-col items-start gap-1">
        <StageBadge name={l.stage_name} color={l.stage_color} kind={l.stage_kind} />
        <Status value={l.priority} />
      </div>
    ) },
    { key: 'interest', header: 'Interest / Owner', className: 'max-w-[155px]', render: (l) => (
      <Main
        title={l.project_name ?? <Muted>Any Project</Muted>}
        sub={[l.assigned_name ?? 'Unassigned', label(l.property_type), budget(l.budget_min, l.budget_max)].filter(Boolean).join(' · ')}
      />
    ) },
    { key: 'source', header: 'Source', className: 'max-w-[155px]', render: (l) => <Main title={<Muted>{l.partner_name ? `CP · ${l.partner_name}` : l.source_name}</Muted>} sub={(l.enquiry_count ?? 1) > 1 ? `${l.enquiry_count} Enquiries` : l.partner_code ?? undefined} /> },
    { key: 'next', header: 'Follow-Up / Added', className: 'whitespace-nowrap', render: (l) => (
      <div className="leading-snug">
        <div>{l.next_task_at ? <DateTimeCell v={l.next_task_at} overdue={(parseDate(l.next_task_at)?.getTime() ?? 0) < Date.now()} /> : <Muted>No Follow-Up</Muted>}</div>
        <div className="text-xs text-ink-soft">Added <DateCell v={l.created_at} /></div>
      </div>
    ) },
  ], []);

  return (
    <ResourcePage<Lead>
      resource="leads"
      title="Leads"
      singular="lead"
      description="Every Enquiry And Prospect, From First Contact To Booking."
      perms={{ create: 'leads.create', edit: 'leads.edit', delete: 'leads.delete', export: 'leads.export' }}
      columns={columns}
      fields={fields}
      searchPlaceholder="Name, Phone, Email Or City"
      filters={[
        { key: 'stage', label: 'Stage', options: idOptions(o.stages), allLabel: 'All Stages' },
        { key: 'kind', label: 'Status', options: [{ value: 'open', label: 'Open' }, { value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }], allLabel: 'Open, Won & Lost' },
        { key: 'source', label: 'Source', options: idOptions(o.sources), allLabel: 'All Sources' },
        { key: 'channel', label: 'Integration', options: [['facebook', 'Facebook Lead Ads'], ['instagram', 'Instagram Lead Ads'], ['whatsapp', 'WhatsApp Business'], ['99acres', '99acres'], ['magicbricks', 'MagicBricks'], ['housing', 'Housing.com'], ['nobroker', 'NoBroker'], ['squareyards', 'Square Yards'], ['justdial', 'Justdial'], ['opv', 'OPV Website'], ['opvairealtytech', 'OPV AI Realty Tech'], ['aarnainfra', 'Aarna Infra Website'], ['google_ads', 'Google Ads'], ['linkedin', 'LinkedIn Lead Gen']].map(([value, l]) => ({ value, label: l })), allLabel: 'Any Channel' },
        { key: 'project', label: 'Project', options: idOptions(o.projects), allLabel: 'All Projects' },
        { key: 'priority', label: 'Priority', options: opts(PRIORITY), allLabel: 'Any Priority' },
        ...(can('leads.view_all') ? [{ key: 'assigned', label: 'Assigned', options: users, allLabel: 'Everyone' }] : []),
        ...(can('partners.view') ? [{ key: 'partner', label: 'Partner', options: [{ value: 'any', label: 'Partner Referrals' }, { value: 'none', label: 'Direct (No Partner)' }], allLabel: 'With Or Without Partner' }] : []),
      ]}
      range={{ label: 'Added' }}
      sorts={[['newest', 'Newest First'], ['enquiries', 'Most Enquiries'], ['oldest', 'Oldest First'], ['activity', 'Recent Activity'], ['name', 'Name A–Z'], ['budget', 'Highest Budget'], ['closing', 'Closing Soonest']]}
      bulk={can('leads.assign') ? (ids, done) => <BulkAssign ids={ids} done={done} /> : undefined}
      formSize="lg"
      emptyText="leads"
      above={() => (can('integrations.manage') || can('leads.merge') ? (
        <div className="mb-3 flex flex-wrap gap-2">
          {can('integrations.manage') && <ButtonLink to="/admin/integrations" size="sm" variant="quiet" icon={<PlugZap className="h-4 w-4" aria-hidden />}>Lead Integrations</ButtonLink>}
          {can('leads.merge') && <ButtonLink to="/admin/integrations?tab=duplicates" size="sm" variant="quiet" icon={<GitMerge className="h-4 w-4" aria-hidden />}>Review Duplicates</ButtonLink>}
        </div>
      ) : null)}
    />
  );
}

function BulkAssign({ ids, done }: { ids: number[]; done: () => void }) {
  const o = useOptions();
  const [user, setUser] = useState('');
  const { busy, run } = useMutation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select value={user} onChange={(e) => setUser(e.target.value)} className="glass-input h-8 rounded-plate px-2 text-sm" aria-label="Assign Selected Leads To">
        <option value="">Assign To…</option>
        {o.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
      <Button size="sm" disabled={!user} loading={busy} onClick={async () => {
        const r = await run(() => adminApi.post<{ assigned: number }>('/leads/assign', { ids, assigned_to: Number(user) }), 'Leads Assigned.');
        if (r) done();
      }}>
        Assign
      </Button>
    </div>
  );
}
