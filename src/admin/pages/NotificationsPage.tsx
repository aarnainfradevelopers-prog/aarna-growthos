import { useState } from 'react';
import { Bell, CheckCheck, Mail, MailOpen, Trash2 } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAdminQuery, useMutation, type Paged } from '../useAdmin';
import { FilterSelect, PageHeader, Pagination, SearchBox } from '../ui/kit';
import { Button } from '@/components/ui/Button';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { useNavigate } from '@/lib/router';
import { cn } from '@/lib/cn';
import { formatDateTime, timeAgo } from '@/lib/format';

export interface Notice { id: number; type: string; title: string; body: string | null; link: string | null; is_read: boolean; created_at: string }

const TYPES = [
  { value: 'lead_assigned', label: 'Lead Assigned' }, { value: 'task_assigned', label: 'Task Assigned' }, { value: 'task_overdue', label: 'Task Overdue' },
  { value: 'visit_scheduled', label: 'Site Visit' }, { value: 'booking_created', label: 'Booking' }, { value: 'unit_reserved', label: 'Unit Reserved' }, { value: 'reservation_expired', label: 'Reservation Expired' }, { value: 'unit_assigned', label: 'Unit Assigned' }, { value: 'leave_applied', label: 'Leave Applied' }, { value: 'leave_decided', label: 'Leave Decision' }, { value: 'attendance_correction', label: 'Attendance Correction' }, { value: 'payroll_approved', label: 'Payroll Approved' }, { value: 'payslip_ready', label: 'Payslip Ready' }, { value: 'payment_overdue', label: 'Payment Overdue' }, { value: 'lead_repeat', label: 'Repeat Enquiry' }, { value: 'lead_unassigned', label: 'Unassigned Lead' }, { value: 'integration_error', label: 'Integration Problem' },
];

export default function NotificationsPage() {
  const navigate = useNavigate();
  const [f, setF] = useState({ q: '', type: '', unread: '', page: 1 });
  const { data, error, loading, reload } = useAdminQuery<Paged<Notice> & { unread: number }>(`/notifications${qs({ ...f, perPage: 30 })}`);
  const { busy, run } = useMutation();
  const act = async (fn: () => Promise<unknown>, msg?: string) => {
    await run(fn, msg);
    reload();
    window.dispatchEvent(new Event('aarna:notifications'));
  };
  return (
    <>
      <PageHeader
        title="Notifications"
        description={data ? `${data.unread} Unread` : 'Assignments, Reminders And Alerts For You.'}
        actions={
          <>
            <Button variant="outline" size="sm" loading={busy} icon={<CheckCheck className="h-4 w-4" aria-hidden />} disabled={!data?.unread} onClick={() => act(() => adminApi.post('/notifications/read', { ids: 'all' }), 'All Marked As Read.')}>Mark All Read</Button>
            <Button variant="ghost" size="sm" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => act(() => adminApi.del('/notifications'), 'Read Notifications Cleared.')}>Clear Read</Button>
          </>
        }
      />
      <div className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <SearchBox value={f.q} onChange={(q) => setF((s) => ({ ...s, q, page: 1 }))} placeholder="Search Notifications" />
        <FilterSelect label="Type" value={f.type} onChange={(type) => setF((s) => ({ ...s, type, page: 1 }))} options={TYPES} allLabel="All Types" />
        <FilterSelect label="Read" value={f.unread} onChange={(unread) => setF((s) => ({ ...s, unread, page: 1 }))} options={[{ value: '1', label: 'Unread Only' }]} allLabel="Read & Unread" />
      </div>
      {error && <ErrorState message={error.message} onRetry={reload} />}
      <div className="glass overflow-hidden rounded-card">
        {!data && loading && <div className="space-y-2 p-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>}
        {data?.items.length === 0 && <EmptyState icon={<Bell className="h-6 w-6" aria-hidden />} title="You’re All Caught Up" message="New Assignments And Reminders Will Appear Here." />}
        <ul className="divide-y divide-stone-200/60">
          {data?.items.map((n) => (
            <li key={n.id} className={cn('flex items-start gap-3 px-4 py-3', !n.is_read && 'bg-brand-50/50')}>
              <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.is_read ? 'bg-transparent' : 'bg-brand-600')} aria-label={n.is_read ? undefined : 'Unread'} />
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { if (!n.is_read) act(() => adminApi.post('/notifications/read', { ids: [n.id] })); if (n.link) navigate(n.link); }}>
                <span className="block text-sm font-medium text-ink">{n.title}</span>
                {n.body && <span className="block text-sm text-ink-muted">{n.body}</span>}
                <span className="mt-0.5 block text-xs text-ink-soft" title={formatDateTime(n.created_at)}>{timeAgo(n.created_at)}</span>
              </button>
              <div className="flex shrink-0 gap-1">
                <button type="button" onClick={() => act(() => adminApi.post(n.is_read ? '/notifications/unread' : '/notifications/read', { ids: [n.id] }))} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-brand-700" aria-label={n.is_read ? 'Mark As Unread' : 'Mark As Read'} title={n.is_read ? 'Mark As Unread' : 'Mark As Read'}>
                  {n.is_read ? <Mail className="h-4 w-4" aria-hidden /> : <MailOpen className="h-4 w-4" aria-hidden />}
                </button>
                <button type="button" onClick={() => act(() => adminApi.del(`/notifications/${n.id}`))} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-red-600" aria-label="Delete Notification" title="Delete">
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
      {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={(page) => setF((s) => ({ ...s, page }))} />}
    </>
  );
}
