import { useState } from 'react';
import { ArrowLeftRight, CheckCircle2, GitMerge, Mail, Phone, UserRound } from 'lucide-react';
import { adminApi } from '../api';
import { useAdminQuery, useMutation } from '../useAdmin';
import { StageBadge } from '../crm/cells';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/Modal';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { CardSkeleton } from '@/components/ui/Skeleton';
import { Link } from '@/lib/router';
import { formatDate, timeAgo } from '@/lib/format';
import { cn } from '@/lib/cn';

interface DupLead {
  id: number; name: string; phone: string; phone_display: string; email: string | null; city: string | null; created_at: string; last_activity_at: string | null;
  enquiry_count: number; origin_channel: string | null; stage_name: string; stage_kind: string; stage_color: string | null; source_name: string | null;
  assigned_name: string | null; project_name: string | null; activities: number;
}
interface Group { reason: 'phone' | 'email' | 'name'; leads: DupLead[] }

const REASON: Record<Group['reason'], { label: string; icon: typeof Phone }> = {
  phone: { label: 'Same Mobile Number', icon: Phone },
  email: { label: 'Same E-Mail', icon: Mail },
  name: { label: 'Same Name And City', icon: UserRound },
};

/** Pairs of leads that look like the same person; merge one into the other or mark them as different people. */
export function DuplicatesPanel() {
  const { data, error, loading, reload } = useAdminQuery<{ groups: Group[]; total: number }>('/leads/duplicates');
  const m = useMutation();
  const [merge, setMerge] = useState<{ keep: DupLead; other: DupLead } | null>(null);
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  if (loading && !data) return <div className="grid gap-3 lg:grid-cols-2"><CardSkeleton /><CardSkeleton /></div>;
  const groups = data?.groups ?? [];
  if (!groups.length)
    return (
      <div className="glass rounded-card">
        <EmptyState title="No Duplicate Leads" message="Leads Sharing A Mobile Number, An E-Mail, Or The Same Name And City Appear Here For Review." icon={<CheckCircle2 className="h-6 w-6" aria-hidden />} />
      </div>
    );
  const doMerge = async () => {
    if (!merge) return;
    const ok = await m.run(() => adminApi.post('/leads/merge', { keep_id: merge.keep.id, merge_id: merge.other.id }), `Merged Into ${merge.keep.name}.`);
    setMerge(null);
    if (ok) reload();
  };
  const dismiss = async (g: Group) => {
    if (await m.run(() => adminApi.post('/leads/duplicates/dismiss', { a: g.leads[0].id, b: g.leads[1].id }), 'Marked As Different People.')) reload();
  };
  return (
    <div className="space-y-3">
      <p className="text-[0.82rem] text-ink-muted">{data?.total} Possible {data?.total === 1 ? 'Duplicate' : 'Duplicates'}. Merging Moves The Timeline, Tasks, Site Visits, Quotations And Bookings To The Lead You Keep.</p>
      {groups.map((g) => {
        const R = REASON[g.reason];
        const [a, b] = g.leads;
        if (!a || !b) return null;
        return (
          <article key={`${a.id}-${b.id}`} className="glass rounded-card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-[0.75rem] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200"><R.icon className="h-3.5 w-3.5" aria-hidden />{R.label}</span>
              <Button size="sm" variant="ghost" disabled={m.busy} onClick={() => dismiss(g)}>Not Duplicates</Button>
            </div>
            <div className="grid items-stretch gap-3 lg:grid-cols-[1fr_auto_1fr]">
              <LeadCard lead={a} reason={g.reason} onKeep={() => setMerge({ keep: a, other: b })} />
              <span className="hidden place-self-center text-ink-soft lg:block"><ArrowLeftRight className="h-5 w-5" aria-hidden /></span>
              <LeadCard lead={b} reason={g.reason} onKeep={() => setMerge({ keep: b, other: a })} />
            </div>
          </article>
        );
      })}
      <ConfirmDialog
        open={!!merge}
        danger={false}
        title={merge ? `Keep “${merge.keep.name}”?` : ''}
        message={merge ? `“${merge.other.name}” (${merge.other.phone_display}) Will Be Merged Into It: Its Timeline, Tasks, Visits, Quotations And Bookings Move Across, Empty Details Are Filled In, And The Duplicate Is Removed. This Can’t Be Undone.` : ''}
        confirmLabel="Merge Leads"
        busy={m.busy}
        onCancel={() => setMerge(null)}
        onConfirm={doMerge}
      />
    </div>
  );
}

function LeadCard({ lead, reason, onKeep }: { lead: DupLead; reason: Group['reason']; onKeep: () => void }) {
  const hl = 'rounded bg-amber-100/80 px-1 text-amber-900';
  return (
    <div className="flex min-w-0 flex-col rounded-2xl bg-white/70 p-3.5 ring-1 ring-inset ring-stone-200/70">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={`/admin/leads/${lead.id}`} className="block truncate font-display text-[0.95rem] font-semibold hover:text-brand-700">{lead.name}</Link>
          <p className="text-[0.75rem] text-ink-soft">Added {formatDate(lead.created_at)}{lead.source_name ? ` · ${lead.source_name}` : ''}</p>
        </div>
        <StageBadge name={lead.stage_name} color={lead.stage_color} kind={lead.stage_kind} />
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[0.78rem]">
        <dt className="text-ink-soft">Phone</dt><dd className="truncate"><span className={cn(reason === 'phone' && hl)}>{lead.phone_display}</span></dd>
        <dt className="text-ink-soft">E-Mail</dt><dd className="truncate"><span className={cn(reason === 'email' && lead.email && hl)}>{lead.email ?? '—'}</span></dd>
        <dt className="text-ink-soft">City</dt><dd className="truncate">{lead.city ?? '—'}</dd>
        <dt className="text-ink-soft">Project</dt><dd className="truncate">{lead.project_name ?? '—'}</dd>
        <dt className="text-ink-soft">Owner</dt><dd className="truncate">{lead.assigned_name ?? 'Unassigned'}</dd>
        <dt className="text-ink-soft">History</dt><dd className="truncate">{lead.activities} {lead.activities === 1 ? 'Activity' : 'Activities'} · {lead.enquiry_count} {lead.enquiry_count === 1 ? 'Enquiry' : 'Enquiries'}</dd>
        <dt className="text-ink-soft">Last Activity</dt><dd className="truncate">{lead.last_activity_at ? timeAgo(lead.last_activity_at) : '—'}</dd>
      </dl>
      <Button size="sm" variant="quiet" className="mt-3 w-full" icon={<GitMerge className="h-4 w-4" aria-hidden />} onClick={onKeep}>Keep This One</Button>
    </div>
  );
}
