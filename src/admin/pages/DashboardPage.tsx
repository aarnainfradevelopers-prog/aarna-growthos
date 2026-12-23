import { useState } from 'react';
import { AlertTriangle, BadgeCheck, Building2, CalendarDays, CheckSquare, FileText, Handshake, IndianRupee, Plus, Target, TrendingUp, Users, Wallet, type LucideIcon } from 'lucide-react';
import { qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery } from '../useAdmin';
import { DateTimeCell, Money, StageBadge } from '../crm/cells';
import { label, UNIT_STYLE } from '../crm/labels';
import { Delta, PageHeader, Panel, RangePicker, rangeParams, StatCard, type RangeValue } from '../ui/kit';
import { Donut, Funnel, GroupedBars, SERIES } from '../ui/Charts';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { ButtonLink } from '@/components/ui/Button';
import { Link } from '@/lib/router';
import { cn } from '@/lib/cn';
import { formatDate, inr, timeAgo } from '@/lib/format';

interface Dash {
  leads?: { total: number; prev: number; won: number; wonPrev: number; open: number; weighted: number; conversion: number; conversionPrev: number; funnel: { id: number; name: string; kind: string; color: string; leads: number; value: number; probability: number }[]; sources: { label: string; value: number }[]; trend: number[] };
  recentLeads?: { id: number; name: string; phone: string; created_at: string; stage_name: string; stage_color: string; source_name: string | null; assigned_name: string | null; project_name: string | null }[];
  activity?: { id: number; type: string; body: string; created_at: string; lead_id: number; lead_name: string; user_name: string | null }[];
  sales?: { bookings: number; bookingsPrev: number; booked: number; bookedPrev: number; collected: number; collectedPrev: number; pending: number; overdue: number; overdueCount: number; monthly: { month: string; booked: number; collected: number }[]; dues: { id: number; milestone: string; amount: number; due_date: string; booking_id: number; booking_no: string; customer_name: string; unit_no: string; project_name: string; is_overdue: number }[] };
  inventory?: { projects: number; units: number; byStatus: { label: string; value: number }[]; availableValue: number };
  tasks?: { today: number; overdue: number; upcoming: number; items: { id: number; title: string; task_type: string; priority: string; due_at: string; lead_id: number | null; lead_name: string | null; customer_name: string | null }[] };
  visits?: { thisWeek: number; upcoming: { id: number; scheduled_at: string; status: string; visitor: string; project_name: string; unit_no: string | null; assigned_name: string | null }[] };
  team?: { user_id: number; name: string; team_name: string | null; leads: number; visits: number; bookings: number; booked: number; achievement: number | null }[];
}

const INVENTORY_COLORS: Record<string, string> = Object.fromEntries(Object.entries(UNIT_STYLE).map(([k, v]) => [k, v.chart]));

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good Morning' : h < 17 ? 'Good Afternoon' : 'Good Evening';
}

/** A compact empty widget that offers the next useful step instead of a large blank panel. */
function EmptyAction({ icon: Icon, text, action, to }: { icon: LucideIcon; text: string; action?: string; to?: string }) {
  return (
    <div className="flex items-center gap-3 px-3 py-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50/80 text-brand-600 ring-1 ring-inset ring-brand-100"><Icon className="h-4 w-4" aria-hidden /></span>
      <p className="min-w-0 flex-1 text-sm text-ink-muted">{text}</p>
      {action && to && <ButtonLink to={to} size="sm" variant="outline" icon={<Plus className="h-3.5 w-3.5" aria-hidden />}>{action}</ButtonLink>}
    </div>
  );
}

interface PartnerSummary { partners: { approved: number; pending: number; ready: number }; referrals: { total: number; last30: number; won: number }; commissions: { pending: number; approved: number; paid: number } | null }

/** Channel partner snapshot: approvals waiting, referrals, commission due. */
function PartnersWidget() {
  const { can } = useAuth();
  const { data } = useAdminQuery<PartnerSummary>(can('partners.view') ? '/partners/summary' : null);
  if (!data) return null;
  const empty = data.partners.approved + data.partners.pending === 0;
  return (
    <Panel title="Channel Partners" subtitle={empty ? undefined : `${data.partners.approved} Active · ${data.referrals.last30} Referrals In 30 Days`} actions={<Link to="/admin/partners" className="text-xs font-medium text-brand-700 hover:underline">Partners</Link>} bodyClass="px-2 pb-3 pt-1">
      {empty ? (
        <EmptyAction icon={BadgeCheck} text="No Channel Partners Yet." action={can('partners.create') ? 'Register Partner' : undefined} to="/admin/partners?add=1" />
      ) : (
        <ul className="divide-y divide-stone-200/60 text-sm">
          <li className="flex items-center justify-between gap-3 px-3 py-2.5">
            <Link to="/admin/partners?status=pending" className="font-medium hover:text-brand-700">Awaiting Approval</Link>
            <span className={cn('tabular-nums font-semibold', data.partners.ready ? 'text-red-700' : 'text-ink')}>{data.partners.pending}{data.partners.ready ? <span className="ml-1 text-xs font-normal text-ink-soft">({data.partners.ready} Ready)</span> : null}</span>
          </li>
          <li className="flex items-center justify-between gap-3 px-3 py-2.5">
            <Link to="/admin/partner-referrals" className="font-medium hover:text-brand-700">Referrals</Link>
            <span className="tabular-nums"><span className="font-semibold">{data.referrals.total}</span> <span className="text-xs text-ink-soft">· {data.referrals.won} Won</span></span>
          </li>
          {data.commissions && (
            <li className="flex items-center justify-between gap-3 px-3 py-2.5">
              <Link to="/admin/commissions" className="font-medium hover:text-brand-700">Commission To Pay</Link>
              <span className="font-semibold tabular-nums">{inr(data.commissions.approved, true)}<span className="ml-1 text-xs font-normal text-ink-soft">+ {inr(data.commissions.pending, true)} Pending</span></span>
            </li>
          )}
        </ul>
      )}
    </Panel>
  );
}

export default function DashboardPage() {
  const { user, can } = useAuth();
  const [range, setRange] = useState<RangeValue>({ range: '30d' });
  const { data, error, loading, reload } = useAdminQuery<Dash>(can('dashboard.view') ? `/dashboard${qs(rangeParams(range))}` : null);
  const d = data ?? {};
  const first = (user?.name ?? '').split(' ')[0];

  if (!can('dashboard.view')) {
    return <PageHeader title={`${greeting()}, ${first}`} description="Use The Menu To Open The Modules Your Role Can Use." />;
  }
  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  const busy = loading && !data;
  const salesEmpty = !!d.sales && d.sales.monthly.every((m) => !m.booked && !m.collected);
  const hasPipeline = !!d.leads && d.leads.funnel.some((s) => s.leads);

  return (
    <>
      <PageHeader
        eyebrow={new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
        title={`${greeting()}, ${first}`}
        description="Your Pipeline, Sales And Day At A Glance."
        actions={
          <>
            <RangePicker value={range} onChange={setRange} />
          </>
        }
      />

      {/* KPIs */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:gap-2.5 md:grid-cols-3 lg:mb-5 lg:gap-3 xl:grid-cols-6">
        {busy && Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[6.5rem] rounded-card" />)}
        {d.leads && <StatCard label="New Leads" value={d.leads.total.toLocaleString('en-IN')} icon={<Users className="h-4 w-4" aria-hidden />} delta={<Delta now={d.leads.total} before={d.leads.prev} />} trend={d.leads.trend} to="/admin/leads" />}
        {d.leads && <StatCard label="Lead Conversion" value={`${d.leads.conversion}%`} icon={<Target className="h-4 w-4" aria-hidden />} delta={<Delta now={d.leads.conversion} before={d.leads.conversionPrev} />} />}
        {d.leads && <StatCard label="Weighted Pipeline" value={inr(d.leads.weighted, true)} icon={<TrendingUp className="h-4 w-4" aria-hidden />} hint={`${d.leads.open} Open Leads`} to="/admin/pipeline" />}
        {d.sales && <StatCard label="Booking Value" value={inr(d.sales.booked, true)} icon={<Handshake className="h-4 w-4" aria-hidden />} delta={<Delta now={d.sales.booked} before={d.sales.bookedPrev} />} to="/admin/bookings" />}
        {d.sales && <StatCard label="Collected" value={inr(d.sales.collected, true)} icon={<IndianRupee className="h-4 w-4" aria-hidden />} delta={<Delta now={d.sales.collected} before={d.sales.collectedPrev} />} to="/admin/bookings?tab=payments" />}
        {d.sales && <StatCard label="Overdue Dues" value={inr(d.sales.overdue, true)} icon={<AlertTriangle className="h-4 w-4" aria-hidden />} tone={d.sales.overdueCount ? 'alert' : undefined} hint={`${d.sales.overdueCount} Instalment(s) · ${inr(d.sales.pending, true)} Pending`} to="/admin/bookings?tab=payments&due=overdue" />}
        {!d.sales && d.tasks && <StatCard label="Tasks Due Today" value={d.tasks.today} icon={<CheckSquare className="h-4 w-4" aria-hidden />} hint={`${d.tasks.overdue} Overdue`} tone={d.tasks.overdue ? 'alert' : undefined} to="/admin/tasks?due=today" />}
        {!d.sales && d.visits && <StatCard label="Visits This Week" value={d.visits.thisWeek} icon={<CalendarDays className="h-4 w-4" aria-hidden />} to="/admin/visits?when=upcoming" />}
      </div>

      {/* Today: follow-ups, visits, money due, partners */}
      <div className="pair-fill mb-4 grid gap-4 md:grid-cols-2 lg:mb-5 lg:gap-5 xl:grid-cols-3">
        {d.tasks && (
          <Panel title="Today’s Follow-Ups" subtitle={`${d.tasks.today} Today · ${d.tasks.overdue} Overdue · ${d.tasks.upcoming} Upcoming`} actions={<Link to="/admin/tasks?assigned=me&due=open" className="text-xs font-medium text-brand-700 hover:underline">All Tasks</Link>} bodyClass="px-2 pb-3 pt-1">
            {d.tasks.items.length === 0 ? <EmptyAction icon={CheckSquare} text="Nothing Due Today." action={can('tasks.create') ? 'Add Follow-Up' : undefined} to="/admin/tasks?add=1" /> : (
              <ul className="divide-y divide-stone-200/60">
                {d.tasks.items.map((t) => {
                  const overdue = new Date(t.due_at.replace(' ', 'T')).getTime() < Date.now();
                  return (
                    <li key={t.id} className="flex items-start gap-3 px-3 py-2.5">
                      <span className={cn('mt-1 h-2 w-2 shrink-0 rounded-full', overdue ? 'bg-red-500' : 'bg-amber-400')} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <Link to={`/admin/tasks?highlight=${t.id}`} className="block truncate text-sm font-medium hover:text-brand-700">{t.title}</Link>
                        <p className="truncate text-xs text-ink-soft">{label(t.task_type)} · <DateTimeCell v={t.due_at} overdue={overdue} />{t.lead_name ? ` · ${t.lead_name}` : t.customer_name ? ` · ${t.customer_name}` : ''}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        )}
        {d.visits && (
          <Panel title="Upcoming Site Visits" subtitle={`${d.visits.thisWeek} This Week`} actions={<Link to="/admin/visits?when=upcoming" className="text-xs font-medium text-brand-700 hover:underline">All Visits</Link>} bodyClass="px-2 pb-3 pt-1">
            {d.visits.upcoming.length === 0 ? <EmptyAction icon={CalendarDays} text="No Visits Scheduled." action={can('visits.create') ? 'Schedule Visit' : undefined} to="/admin/visits?add=1" /> : (
              <ul className="divide-y divide-stone-200/60">
                {d.visits.upcoming.map((v) => (
                  <li key={v.id} className="flex items-center gap-3 px-3 py-2.5">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-center text-[0.65rem] font-semibold leading-tight text-brand-700 ring-1 ring-inset ring-brand-100">
                      {new Date(v.scheduled_at.replace(' ', 'T')).toLocaleDateString('en-IN', { day: 'numeric' })}<br />{new Date(v.scheduled_at.replace(' ', 'T')).toLocaleDateString('en-IN', { month: 'short' })}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{v.visitor}</p>
                      <p className="truncate text-xs text-ink-soft">{v.project_name}{v.unit_no ? ` · ${v.unit_no}` : ''} · {new Date(v.scheduled_at.replace(' ', 'T')).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}{v.assigned_name ? ` · ${v.assigned_name}` : ''}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        )}
        {d.sales && d.sales.dues.length > 0 && (
          <Panel title="Payments Due" subtitle="Overdue And Next 30 Days" actions={<Link to="/admin/bookings?tab=payments&due=pending" className="text-xs font-medium text-brand-700 hover:underline">Schedule</Link>} bodyClass="px-2 pb-3 pt-1">
            <ul className="divide-y divide-stone-200/60">
              {d.sales.dues.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <Link to={`/admin/bookings/${p.booking_id}`} className="block truncate text-sm font-medium hover:text-brand-700">{p.customer_name}</Link>
                    <p className="truncate text-xs text-ink-soft">{p.booking_no} · {p.milestone}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-semibold"><Money v={p.amount} compact /></p>
                    <p className={cn('text-xs', p.is_overdue ? 'font-medium text-red-700' : 'text-ink-soft')}>{p.is_overdue ? 'Overdue · ' : ''}{formatDate(p.due_date)}</p>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <PartnersWidget />
      </div>

      {/* Sales pipeline + bookings trend */}
      {(d.sales || d.leads) && (
        <div className="mb-4 grid gap-4 lg:mb-5 lg:gap-5 xl:grid-cols-3">
          {d.leads && (
            <Panel title="Sales Pipeline" subtitle="Leads In Each Open Stage" actions={<Link to="/admin/pipeline" className="text-xs font-medium text-brand-700 hover:underline">Open Board</Link>} className={salesEmpty || !d.sales ? 'xl:col-span-3' : undefined} bodyClass={hasPipeline ? undefined : 'px-2 pb-3 pt-1'}>
              {hasPipeline ? <Funnel label="Leads By Pipeline Stage" stages={d.leads.funnel.map((s) => ({ label: s.name, value: s.leads }))} /> : <EmptyAction icon={Users} text="No Leads In The Pipeline Yet." action={can('leads.create') ? 'Add First Lead' : undefined} to="/admin/leads?add=1" />}
            </Panel>
          )}
          {d.sales && !salesEmpty && (
            <Panel title="Bookings Vs Collections" subtitle="Last 12 Months" className="xl:order-first xl:col-span-2">
              <GroupedBars label="Booking Value And Collections By Month" data={d.sales.monthly.map((m) => ({ label: m.month, values: [m.booked, m.collected] }))} series={[{ name: 'Booked', color: SERIES[0] }, { name: 'Collected', color: SERIES[1] }]} format={(v) => inr(v, true)} />
            </Panel>
          )}
          {d.sales && salesEmpty && (
            <Panel bodyClass="px-2 py-1" className="xl:col-span-3">
              <EmptyAction icon={Handshake} text="No Bookings In The Last 12 Months. Bookings And Collections Will Chart Here." action={can('bookings.create') ? 'New Booking' : undefined} to="/admin/bookings?add=1" />
            </Panel>
          )}
        </div>
      )}

      {/* Inventory alerts, team, activity */}
      <div className="pair-fill mb-4 grid gap-4 md:grid-cols-2 lg:mb-5 lg:gap-5 xl:grid-cols-3">
        {d.inventory && (
          <Panel title="Inventory" subtitle={d.inventory.units ? `${d.inventory.units} Units In ${d.inventory.projects} Project${d.inventory.projects === 1 ? '' : 's'} · ${inr(d.inventory.availableValue, true)} Available` : undefined} actions={<Link to="/admin/availability" className="text-xs font-medium text-brand-700 hover:underline">Availability</Link>} bodyClass={d.inventory.units ? undefined : 'px-2 pb-3 pt-1'}>
            {d.inventory.units ? (
              <>
                <div className="mb-3 flex flex-wrap gap-1.5">
                  {d.inventory.byStatus.filter((s) => s.value && (s.label === 'reserved' || s.label === 'on_hold' || s.label === 'available')).map((s) => (
                    <Link key={s.label} to={`/admin/availability?status=${s.label}`} className="inline-flex items-center gap-1.5 rounded-full bg-white/80 px-2.5 py-1 text-xs ring-1 ring-inset ring-stone-200 hover:ring-brand-200">
                      <span className="h-2 w-2 rounded-full" style={{ background: INVENTORY_COLORS[s.label] }} aria-hidden />
                      <span className="font-semibold tabular-nums">{s.value}</span> {label(s.label)}
                    </Link>
                  ))}
                </div>
                <Donut label="Units By Status" data={d.inventory.byStatus.filter((s) => s.value).map((s) => ({ label: label(s.label), value: s.value, color: INVENTORY_COLORS[s.label] }))} centerLabel="units" />
              </>
            ) : <EmptyAction icon={Building2} text="No Projects Or Units Yet." action={can('properties.create') ? 'Create Project' : undefined} to="/admin/inventory?tab=projects&add=1" />}
          </Panel>
        )}
        {d.leads && d.leads.sources.length > 0 && (
          <Panel title="Lead Sources" subtitle="In The Selected Period" className="hidden md:block">
            <Donut label="Leads By Source" data={d.leads.sources} centerLabel="leads" />
          </Panel>
        )}
        {d.team && d.team.length > 0 && (
          <Panel title="Top Performers" subtitle="Booking Value In The Selected Period" actions={<Link to="/admin/team" className="text-xs font-medium text-brand-700 hover:underline">Team</Link>} bodyClass="px-2 pb-3 pt-1">
            <ol className="divide-y divide-stone-200/60">
              {d.team.map((m, i) => (
                <li key={m.user_id} className="flex items-center gap-3 px-3 py-2.5">
                  <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-semibold', i === 0 ? 'bg-gradient-to-br from-gold-soft to-gold text-brand-900' : 'bg-white/80 text-ink-muted ring-1 ring-inset ring-stone-200')}>{i + 1}</span>
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{m.name}</p><p className="truncate text-xs text-ink-soft">{m.bookings} Booking{m.bookings === 1 ? '' : 's'} · {m.visits} Visits · {m.leads} Leads</p></div>
                  <span className="text-sm font-semibold tabular-nums">{inr(m.booked, true)}</span>
                </li>
              ))}
            </ol>
          </Panel>
        )}
      </div>

      {/* Recent leads and activity */}
      {((d.recentLeads && d.recentLeads.length > 0) || (d.activity && d.activity.length > 0)) && (
        <div className="mb-4 grid gap-4 lg:mb-5 lg:gap-5 xl:grid-cols-5">
          {d.recentLeads && d.recentLeads.length > 0 && (
            <Panel title="Recent Leads" actions={<Link to="/admin/leads" className="text-xs font-medium text-brand-700 hover:underline">All Leads</Link>} className={d.activity?.length ? 'xl:col-span-3' : 'xl:col-span-5'} bodyClass="px-0 pb-2 pt-1">
              <ul className="divide-y divide-stone-200/60 text-sm md:hidden">
                {d.recentLeads.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <div className="min-w-0"><Link to={`/admin/leads/${l.id}`} className="block truncate font-medium hover:text-brand-700">{l.name}</Link><p className="truncate text-xs text-ink-soft">{[l.project_name, l.source_name].filter(Boolean).join(' · ') || l.phone} · {timeAgo(l.created_at)}</p></div>
                    <StageBadge name={l.stage_name} color={l.stage_color} />
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-stone-200/60">
                    {d.recentLeads.map((l) => (
                      <tr key={l.id} className="hover:bg-white/60">
                        <td className="px-5 py-2.5"><Link to={`/admin/leads/${l.id}`} className="font-medium hover:text-brand-700">{l.name}</Link><p className="text-xs text-ink-soft">{l.phone}</p></td>
                        <td className="px-3 py-2.5"><StageBadge name={l.stage_name} color={l.stage_color} /></td>
                        <td className="px-3 py-2.5 text-ink-muted">{l.project_name ?? '—'}</td>
                        <td className="hidden px-3 py-2.5 text-ink-muted lg:table-cell">{l.source_name ?? '—'}</td>
                        <td className="px-5 py-2.5 text-right text-xs text-ink-soft">{timeAgo(l.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
          {d.activity && d.activity.length > 0 && (
            <Panel title="Recent Activity" bodyClass="px-2 pb-3 pt-1" className={d.recentLeads?.length ? 'xl:col-span-2' : 'xl:col-span-5'}>
              <ul className="divide-y divide-stone-200/60">
                {d.activity.slice(0, 6).map((a) => (
                  <li key={a.id} className="px-3 py-2.5">
                    <p className="line-clamp-2 text-sm"><Link to={`/admin/leads/${a.lead_id}`} className="font-medium hover:text-brand-700">{a.lead_name}</Link> — {a.body}</p>
                    <p className="text-xs text-ink-soft">{label(a.type)} · {a.user_name ?? 'System'} · {timeAgo(a.created_at)}</p>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      )}

      {/* Shortcuts for roles without sales data */}
      {!d.sales && !d.leads && !busy && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-2.5 lg:gap-3">
          {can('accounts.view') && <StatCard label="Accounts" value={<Wallet className="h-6 w-6" />} hint="Income, Expenses And Receivables" to="/admin/accounts" />}
          {can('quotations.view') && <StatCard label="Quotations" value={<FileText className="h-6 w-6" />} hint="Cost Sheets For Buyers" to="/admin/quotations" />}
        </div>
      )}
    </>
  );
}
