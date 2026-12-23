import { useMemo, useState } from 'react';
import { Target, Trophy, Users } from 'lucide-react';
import { qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { ResourcePage } from '../crm/ResourcePage';
import { Main, Money, Muted } from '../crm/cells';
import type { FieldDef } from '../crm/fields';
import { idOptions, refreshOptions, useOptions } from '../crm/options';
import { FilterSelect, ModuleTabs, PageHeader, Panel, RangePicker, rangeParams, StatCard, type Column, type RangeValue } from '../ui/kit';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { useSearchParams } from '@/lib/router';
import { cn } from '@/lib/cn';
import { inr } from '@/lib/format';

interface Member {
  user_id: number; name: string; designation: string | null; role_name: string; team_id: number | null; team_name: string | null; leads: number; open_leads: number; visits: number;
  bookings: number; booked: number; conversion: number; overdue_tasks: number; done_tasks: number; target_bookings: number | null; target_value: number | null;
  month_bookings: number; month_value: number; achievement: number | null;
}
interface Perf { members: Member[]; teams: { team_id: number | null; name: string; members: number; leads: number; visits: number; bookings: number; booked: number }[]; totals: { leads: number; visits: number; bookings: number; booked: number; overdue_tasks: number; conversion: number } }
interface Team { id: number; name: string; description: string | null; leader_id: number | null; leader_name: string | null; members: number }
interface TargetRow { id: number; user_id: number | null; user_name: string | null; team_id: number | null; team_name: string | null; period_month: string; target_bookings: number; target_value: number }

const TEAM_FIELDS: FieldDef[] = [
  { name: 'name', label: 'Team Name', required: true },
  { name: 'leader_id', label: 'Team Leader', type: 'user', hint: 'The Leader Is Added To The Team.' },
  { name: 'description', label: 'Description', wide: true },
];
const thisMonth = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
const TARGET_FIELDS: FieldDef[] = [
  { name: 'period_month', label: 'Month', type: 'month', required: true, initial: thisMonth },
  { name: 'user_id', label: 'Salesperson', type: 'user', hint: 'Choose A Person Or A Team.' },
  { name: 'team_id', label: 'Team', type: 'team' },
  { name: 'target_bookings', label: 'Target Bookings', type: 'number', initial: '0' },
  { name: 'target_value', label: 'Target Booking Value', type: 'money', initial: '0' },
];

export default function TeamPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as 'performance' | 'teams' | 'targets') || 'performance';
  return (
    <>
      <PageHeader title="Team Management" description="Sales Teams, Monthly Targets And How Each Person Is Performing." />
      <ModuleTabs label="Team" tabs={[['performance', 'Performance'], ['teams', 'Teams'], ['targets', 'Targets']]} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />
      {tab === 'teams' ? <Teams canManage={can('teams.manage')} /> : tab === 'targets' ? <Targets /> : <Performance />}
    </>
  );
}

function Performance() {
  const o = useOptions();
  const [range, setRange] = useState<RangeValue>({ range: '30d' });
  const [team, setTeam] = useState('');
  const { data, error, loading, reload } = useAdminQuery<Perf>(`/team-performance${qs({ ...rangeParams(range), team })}`);
  if (error) return <ErrorState message={error.message} onRetry={reload} />;
  const t = data?.totals;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <RangePicker value={range} onChange={setRange} />
        <FilterSelect label="Team" value={team} onChange={setTeam} options={idOptions(o.teams)} allLabel="All Teams" />
      </div>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:gap-2.5 lg:gap-3 lg:mb-5 lg:grid-cols-4">
        <StatCard label="Leads Assigned" value={t?.leads ?? '—'} icon={<Users className="h-4 w-4" aria-hidden />} />
        <StatCard label="Site Visits Done" value={t?.visits ?? '—'} />
        <StatCard label="Bookings" value={t?.bookings ?? '—'} hint={t ? `${t.conversion}% Of Leads` : undefined} icon={<Trophy className="h-4 w-4" aria-hidden />} />
        <StatCard label="Booking Value" value={t ? inr(t.booked, true) : '—'} hint={t?.overdue_tasks ? `${t.overdue_tasks} Overdue Tasks Across The Team` : 'No Overdue Tasks'} tone={t?.overdue_tasks ? 'alert' : undefined} />
      </div>
      <Panel title="Leaderboard" subtitle="Targets And Achievement Are For The Current Month" bodyClass="px-0 pb-2 pt-1">
        {!data && loading ? <Skeleton className="mx-5 h-48 rounded-card" /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead><tr className="border-b border-stone-200/70 text-left text-[0.7rem] tracking-[0.01em] text-ink-soft">
                {['#', 'Salesperson', 'Leads', 'Open', 'Visits', 'Bookings', 'Value', 'Conversion', 'Overdue Tasks', 'This Month Vs Target'].map((h) => <th key={h} className="px-4 py-2 font-semibold">{h}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-stone-200/60">
                {data?.members.length === 0 && <tr><td colSpan={10} className="px-4 py-8 text-center text-ink-muted">No Active Users.</td></tr>}
                {data?.members.map((m, i) => (
                  <tr key={m.user_id} className="hover:bg-white/60">
                    <td className="px-4 py-2.5 text-ink-soft tabular-nums">{i + 1}</td>
                    <td className="px-4 py-2.5"><Main title={m.name} sub={[m.designation ?? m.role_name, m.team_name].filter(Boolean).join(' · ')} /></td>
                    <td className="px-4 py-2.5 tabular-nums">{m.leads}</td>
                    <td className="px-4 py-2.5 tabular-nums">{m.open_leads}</td>
                    <td className="px-4 py-2.5 tabular-nums">{m.visits}</td>
                    <td className="px-4 py-2.5 tabular-nums">{m.bookings}</td>
                    <td className="px-4 py-2.5"><Money v={m.booked} compact /></td>
                    <td className="px-4 py-2.5 tabular-nums">{m.conversion}%</td>
                    <td className={cn('px-4 py-2.5 tabular-nums', m.overdue_tasks > 0 && 'font-medium text-red-700')}>{m.overdue_tasks}</td>
                    <td className="px-4 py-2.5">
                      {m.target_value ? (
                        <div className="min-w-[9rem]">
                          <div className="flex justify-between text-[0.72rem] text-ink-soft"><span>{inr(m.month_value, true)} / {inr(m.target_value, true)}</span><span>{m.achievement}%</span></div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone-200/70"><div className="h-full rounded-full bg-gradient-to-r from-gold to-brand-600" style={{ width: `${Math.min(100, m.achievement ?? 0)}%` }} /></div>
                        </div>
                      ) : <Muted>No Target</Muted>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {data && data.teams.length > 1 && (
        <Panel title="By Team" className="mt-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.teams.map((tm) => (
              <div key={String(tm.team_id)} className="rounded-xl bg-white/70 p-4 ring-1 ring-inset ring-stone-200/70">
                <p className="font-semibold">{tm.name}</p>
                <p className="text-xs text-ink-soft">{tm.members} Member{tm.members === 1 ? '' : 's'}</p>
                <p className="mt-2 font-display text-xl font-semibold tabular-nums">{inr(tm.booked, true)}</p>
                <p className="text-xs text-ink-muted">{tm.bookings} Bookings · {tm.visits} Visits · {tm.leads} Leads</p>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </>
  );
}

function Teams({ canManage }: { canManage: boolean }) {
  const columns: Column<Team>[] = useMemo(() => [
    { key: 'name', header: 'Team', render: (t) => <Main title={t.name} sub={t.description} /> },
    { key: 'leader', header: 'Leader', render: (t) => <Muted>{t.leader_name}</Muted> },
    { key: 'members', header: 'Members', render: (t) => <span className="tabular-nums">{t.members}</span> },
  ], []);
  return (
    <ResourcePage<Team>
      embedded
      resource="teams"
      title="Teams"
      singular="team"
      description={canManage ? 'Add People To A Team From Users & Roles.' : undefined}
      perms={{ create: 'teams.manage', edit: 'teams.manage', delete: 'teams.manage', export: 'teams.view' }}
      columns={columns}
      fields={TEAM_FIELDS}
      searchPlaceholder="Team Or Leader"
      sorts={[['name', 'Name'], ['size', 'Largest']]}
      onChanged={refreshOptions}
      emptyText="teams"
    />
  );
}

function Targets() {
  const o = useOptions();
  const columns: Column<TargetRow>[] = useMemo(() => [
    { key: 'month', header: 'Month', render: (t) => <span className="font-medium"><Target className="mr-1.5 inline h-4 w-4 text-brand-600" aria-hidden />{new Date(`${t.period_month.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</span> },
    { key: 'who', header: 'For', render: (t) => <Main title={t.user_name ?? t.team_name} sub={t.user_id ? 'Salesperson' : 'Team'} /> },
    { key: 'bookings', header: 'Bookings', render: (t) => <span className="tabular-nums">{t.target_bookings}</span> },
    { key: 'value', header: 'Booking Value', render: (t) => <Money v={t.target_value} /> },
  ], []);
  return (
    <ResourcePage<TargetRow>
      embedded
      resource="targets"
      title="Targets"
      singular="target"
      description="Monthly Booking Targets Per Salesperson Or Team. Achievement Shows On The Performance Tab."
      perms={{ create: 'teams.manage', edit: 'teams.manage', delete: 'teams.manage', export: 'teams.view' }}
      columns={columns}
      fields={TARGET_FIELDS}
      searchPlaceholder="Person Or Team"
      filters={[
        { key: 'user', label: 'Person', options: idOptions(o.users), allLabel: 'Everyone' },
        { key: 'team', label: 'Team', options: idOptions(o.teams), allLabel: 'All Teams' },
      ]}
      sorts={[['month', 'Latest Month'], ['value', 'Highest Value']]}
      formSize="md"
      emptyText="targets"
    />
  );
}
