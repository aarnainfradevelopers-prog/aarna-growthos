import { useMemo } from 'react';
import { useAuth } from '../auth';
import { ResourcePage } from '../crm/ResourcePage';
import { DateTimeCell, Main, Muted, PhoneCell, Status } from '../crm/cells';
import { useUserFilterOptions, type FieldDef } from '../crm/fields';
import { opts, VISIT_OUTCOME, VISIT_STATUS } from '../crm/labels';
import { idOptions, useOptions } from '../crm/options';
import type { Column } from '../ui/kit';
import { VisitSectionTabs } from './VisitImagesPage';

export interface Visit {
  id: number; lead_id: number | null; lead_name: string | null; lead_phone: string | null; customer_id: number | null; customer_name: string | null; customer_phone: string | null;
  project_id: number; project_name: string; property_id: number | null; unit_no: string | null; scheduled_at: string; status: string; outcome: string | null;
  assigned_to: number | null; assigned_name: string | null; feedback: string | null;
}

export function visitFields(canAssign: boolean): FieldDef[] {
  return [
    { name: 'lead_id', label: 'Lead', type: 'lookup', lookup: 'leads', hint: 'Choose The Lead Or The Customer.' },
    { name: 'customer_id', label: 'Customer', type: 'lookup', lookup: 'customers' },
    { name: 'project_id', label: 'Project', type: 'project', required: true },
    { name: 'property_id', label: 'Unit To Show', type: 'lookup', lookup: 'properties', lookupParams: (v) => ({ project: v.project_id || undefined }) },
    { name: 'scheduled_at', label: 'Date & Time', type: 'datetime', required: true },
    ...(canAssign ? [{ name: 'assigned_to', label: 'Accompanied By', type: 'user' } as FieldDef] : []),
    { name: 'status', label: 'Status', type: 'select', options: opts(VISIT_STATUS), required: true, editOnly: true },
    { name: 'outcome', label: 'Outcome', type: 'select', options: opts(VISIT_OUTCOME), editOnly: true },
    { name: 'feedback', label: 'Feedback', type: 'textarea' },
  ];
}

export default function VisitsPage() {
  const { can } = useAuth();
  const o = useOptions();
  const users = useUserFilterOptions(false);
  const fields = useMemo(() => visitFields(can('visits.view_all')), [can]);
  const columns: Column<Visit>[] = useMemo(() => [
    { key: 'when', header: 'When', render: (v) => <DateTimeCell v={v.scheduled_at} /> },
    { key: 'who', header: 'Visitor', render: (v) => <Main title={v.lead_name ?? v.customer_name} to={v.lead_id ? `/admin/leads/${v.lead_id}` : v.customer_id ? `/admin/customers/${v.customer_id}` : undefined} sub={v.lead_id ? 'Lead' : 'Customer'} /> },
    { key: 'phone', header: 'Phone', render: (v) => <PhoneCell phone={v.lead_phone ?? v.customer_phone} /> },
    { key: 'project', header: 'Project / Unit', render: (v) => <Main title={v.project_name} sub={v.unit_no ? `Unit ${v.unit_no}` : undefined} /> },
    { key: 'status', header: 'Status', render: (v) => <Status value={v.status} /> },
    { key: 'outcome', header: 'Outcome', render: (v) => (v.outcome ? <Status value={v.outcome} /> : <Muted>—</Muted>) },
    { key: 'assigned', header: 'With', render: (v) => <Muted>{v.assigned_name}</Muted> },
    { key: 'feedback', header: 'Feedback', className: 'max-w-[16rem]', render: (v) => <p className="line-clamp-2 text-[0.8rem] text-ink-muted">{v.feedback || '—'}</p> },
  ], []);
  return (
    <>
    <VisitSectionTabs active="visits" />
    <ResourcePage<Visit>
      resource="visits"
      title="Site Visits"
      singular="site visit"
      description="Scheduled And Completed Visits, Who Went, And How They Went."
      perms={{ create: 'visits.create', edit: 'visits.edit', delete: 'visits.delete', export: 'visits.view' }}
      columns={columns}
      fields={fields}
      searchPlaceholder="Visitor, Phone Or Project"
      filters={[
        { key: 'when', label: 'When', options: [{ value: 'upcoming', label: 'Upcoming' }, { value: 'today', label: 'Today' }, { value: 'past', label: 'Past' }], allLabel: 'Any Time' },
        { key: 'status', label: 'Status', options: opts(VISIT_STATUS), allLabel: 'All Statuses' },
        { key: 'project', label: 'Project', options: idOptions(o.projects), allLabel: 'All Projects' },
        ...(can('visits.view_all') ? [{ key: 'assigned', label: 'With', options: users, allLabel: 'Everyone' }] : []),
      ]}
      range={{ label: 'Scheduled' }}
      sorts={[['latest', 'Latest First'], ['soonest', 'Soonest First']]}
      emptyText="site visits"
    />
    </>
  );
}
