import { useMemo } from 'react';
import { Check } from 'lucide-react';
import { adminApi } from '../api';
import { useAuth } from '../auth';
import { useMutation } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { DateTimeCell, Main, Muted, Status } from '../crm/cells';
import { useUserFilterOptions, type FieldDef } from '../crm/fields';
import { label, opts, PRIORITY, TASK_STATUS, TASK_TYPES } from '../crm/labels';
import type { Column } from '../ui/kit';
import { Link } from '@/lib/router';

export interface Task {
  id: number; title: string; description: string | null; task_type: string; priority: string; status: string; due_at: string; completed_at: string | null;
  assigned_to: number | null; assigned_name: string | null; lead_id: number | null; lead_name: string | null; customer_id: number | null; customer_name: string | null;
  booking_id: number | null; booking_no: string | null; is_overdue: number;
}

const tomorrow10 = () => {
  const d = new Date(Date.now() + 86400e3);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T10:00`;
};

export function taskFields(canAssign: boolean, canBookings: boolean): FieldDef[] {
  return [
    { name: 'title', label: 'Task', required: true, wide: true, placeholder: 'E.g. Call Back About The Corner Plot' },
    { name: 'task_type', label: 'Type', type: 'select', options: opts(TASK_TYPES), required: true, initial: 'follow_up' },
    { name: 'due_at', label: 'Due', type: 'datetime', required: true, initial: tomorrow10 },
    { name: 'priority', label: 'Priority', type: 'select', options: opts(PRIORITY), required: true, initial: 'medium' },
    { name: 'status', label: 'Status', type: 'select', options: opts(TASK_STATUS), required: true, editOnly: true },
    ...(canAssign ? [{ name: 'assigned_to', label: 'Assigned To', type: 'user', hint: 'Leave Empty To Assign It To Yourself.' } as FieldDef] : []),
    { name: 'lead_id', label: 'Lead', type: 'lookup', lookup: 'leads' },
    { name: 'customer_id', label: 'Customer', type: 'lookup', lookup: 'customers' },
    ...(canBookings ? [{ name: 'booking_id', label: 'Booking', type: 'lookup', lookup: 'bookings' } as FieldDef] : []),
    { name: 'description', label: 'Details', type: 'textarea' },
  ];
}

export function DoneButton({ task, onDone }: { task: { id: number; status: string }; onDone: () => void }) {
  const { busy, run } = useMutation();
  if (task.status === 'done' || task.status === 'cancelled') return null;
  return (
    <button type="button" disabled={busy} onClick={async () => (await run(() => adminApi.patch(`/tasks/${task.id}`, { status: 'done' }), 'Task Completed.')) !== undefined && onDone()} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-emerald-50 hover:text-emerald-700" aria-label="Mark Done" title="Mark Done">
      <Check className="h-4 w-4" aria-hidden />
    </button>
  );
}

export default function TasksPage() {
  const { can } = useAuth();
  const users = useUserFilterOptions(false);
  const fields = useMemo(() => taskFields(can('tasks.view_all'), can('bookings.view')), [can]);
  const columns: Column<Task>[] = useMemo(() => [
    { key: 'title', header: 'Task', render: (t) => <Main title={<span className={t.status === 'done' ? 'line-through decoration-ink-soft/60' : ''}>{t.title}</span>} sub={t.description} /> },
    { key: 'type', header: 'Type', render: (t) => <Muted>{label(t.task_type)}</Muted> },
    { key: 'due', header: 'Due', render: (t) => <DateTimeCell v={t.due_at} overdue={!!t.is_overdue} /> },
    { key: 'priority', header: 'Priority', render: (t) => <Status value={t.priority} /> },
    { key: 'status', header: 'Status', render: (t) => <Status value={t.is_overdue ? 'overdue' : t.status} /> },
    { key: 'about', header: 'Related To', render: (t) => (
      <div className="space-y-0.5 text-[0.8rem]">
        {t.lead_id && <Link to={`/admin/leads/${t.lead_id}`} className="block text-brand-700 hover:underline">{t.lead_name}</Link>}
        {t.customer_id && <Link to={`/admin/customers/${t.customer_id}`} className="block text-brand-700 hover:underline">{t.customer_name}</Link>}
        {t.booking_id && <Link to={`/admin/bookings/${t.booking_id}`} className="block text-brand-700 hover:underline">{t.booking_no}</Link>}
        {!t.lead_id && !t.customer_id && !t.booking_id && <Muted>—</Muted>}
      </div>
    ) },
    { key: 'assigned', header: 'Assigned', render: (t) => <Muted>{t.assigned_name}</Muted> },
  ], []);
  return (
    <ResourcePage<Task>
      resource="tasks"
      title="Tasks & Follow-Ups"
      singular="task"
      description="Calls, Meetings And Follow-Ups — What’s Overdue, Due Today And Coming Up."
      perms={{ create: 'tasks.create', edit: 'tasks.edit', delete: 'tasks.delete', export: 'tasks.view' }}
      columns={columns}
      fields={fields}
      searchPlaceholder="Task, Lead, Customer Or Booking"
      filters={[
        { key: 'due', label: 'Due', options: [{ value: 'overdue', label: 'Overdue' }, { value: 'today', label: 'Due Today' }, { value: 'upcoming', label: 'Upcoming' }, { value: 'open', label: 'All Open' }, { value: 'done', label: 'Done Or Cancelled' }], allLabel: 'Any Time' },
        { key: 'type', label: 'Type', options: opts(TASK_TYPES), allLabel: 'All Types' },
        { key: 'priority', label: 'Priority', options: opts(PRIORITY), allLabel: 'Any Priority' },
        ...(can('tasks.view_all') ? [{ key: 'assigned', label: 'Assigned', options: users, allLabel: 'Everyone' }] : []),
      ]}
      sorts={[['due', 'Due Soonest'], ['latest_due', 'Due Latest'], ['priority', 'Priority'], ['newest', 'Newest']]}
      rowActions={(t, reload) => <DoneButton task={t} onDone={reload} />}
      emptyText="tasks"
    />
  );
}
