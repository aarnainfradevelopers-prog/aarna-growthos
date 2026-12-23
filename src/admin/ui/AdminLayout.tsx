import { memo, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from '@/lib/router';
import { AnimatePresence, m } from 'framer-motion';
import {
  BarChart3, Bell, Briefcase, Building2, CalendarRange, Clock3, FileSpreadsheet, Grid3x3, IdCard, Landmark, CalendarDays, PlugZap, Images, CheckSquare, FileText, Handshake, KanbanSquare, LayoutDashboard, LogOut, Menu, Plus, ScrollText, Search,
  Settings, ShieldCheck, Trophy, UserCog, UserRound, Users, Wallet, X, BadgeCheck, Network, UserPlus, IndianRupee, ChevronDown, Mail, MessageCircle, Smartphone, PhoneCall, PieChart, Workflow, CalendarClock, LibraryBig, type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../auth';
import { adminApi } from '../api';
import { useAdminQuery } from '../useAdmin';
import { timeAgo } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Density } from '@/components/ui/density';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Permission(s) needed to see the module; null = every signed-in user. */
  perm: string | readonly string[] | null;
  /** One line describing the module. */
  blurb: string;
  /** Short name for the phone bottom bar. */
  short?: string;
}

/**
 * Every CRM module, grouped the way a real-estate business works. Groups (other than Overview) fold away in the
 * sidebar so the menu stays short; the group holding the open screen is always expanded.
 */
export const ADMIN_NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Overview',
    items: [
      { to: '/admin/dashboard', label: 'Dashboard', icon: LayoutDashboard, perm: null, blurb: 'Your Pipeline, Sales And Day At A Glance.' },
      { to: '/admin/notifications', label: 'Notifications', icon: Bell, perm: null, blurb: 'Assignments, Reminders And Alerts.' },
    ],
  },
  {
    group: 'Sales CRM',
    items: [
      { to: '/admin/leads', label: 'Lead Management', short: 'Leads', icon: Users, perm: 'leads.view', blurb: 'Every Enquiry And Prospect.' },
      { to: '/admin/pipeline', label: 'Lead Pipeline', icon: KanbanSquare, perm: 'leads.view', blurb: 'Drag Leads Through Your Stages.' },
      { to: '/admin/customers', label: 'Customers', icon: UserRound, perm: 'customers.view', blurb: 'Buyers And Their Bookings.' },
      { to: '/admin/tasks', label: 'Tasks & Follow-Ups', short: 'Tasks', icon: CheckSquare, perm: 'tasks.view', blurb: 'Calls And Meetings Due.' },
      { to: '/admin/visits', label: 'Site Visits', short: 'Visits', icon: CalendarDays, perm: 'visits.view', blurb: 'Scheduled And Completed Visits.' },
      { to: '/admin/visit-images', label: 'Site Visit Images', short: 'Photos', icon: Images, perm: ['visit_photos.upload', 'visit_photos.view_all', 'visit_photos.manage'], blurb: 'Photos From Site Visits, By Project And Date.' },
    ],
  },
  {
    group: 'Projects & Sales',
    items: [
      { to: '/admin/inventory', label: 'Property Inventory', icon: Building2, perm: 'properties.view', blurb: 'Projects And Units.' },
      { to: '/admin/availability', label: 'Availability', icon: Grid3x3, perm: 'properties.view', blurb: 'Live Status Of Every Unit.' },
      { to: '/admin/quotations', label: 'Pricing & Quotations', icon: FileText, perm: 'quotations.view', blurb: 'Cost Sheets And Price Components.' },
      { to: '/admin/bookings', label: 'Sales & Bookings', icon: Handshake, perm: 'bookings.view', blurb: 'Bookings And Payment Schedules.' },
    ],
  },
  {
    group: 'Channel Partners',
    items: [
      { to: '/admin/partners', label: 'Partners & Registration', short: 'Partners', icon: BadgeCheck, perm: 'partners.view', blurb: 'Register, Verify And Approve Brokers.' },
      { to: '/admin/partner-hierarchy', label: 'Partner Hierarchy', icon: Network, perm: 'partners.view', blurb: 'Reporting Tree And Sub-Partners.' },
      { to: '/admin/partner-referrals', label: 'Partner Referrals', short: 'Referrals', icon: UserPlus, perm: ['partners.view', 'leads.view'], blurb: 'Leads Brought In By Partners.' },
    ],
  },
  {
    group: 'Finance',
    items: [
      { to: '/admin/accounts', label: 'Accounts', icon: Wallet, perm: 'accounts.view', blurb: 'Collections, Expenses And Receivables.' },
      { to: '/admin/commissions', label: 'Commissions & Payouts', short: 'Commissions', icon: IndianRupee, perm: 'commissions.view', blurb: 'Partner Commission Ledger And Payouts.' },
    ],
  },
  {
    group: 'Marketing',
    items: [
      { to: '/admin/integrations', label: 'Lead Integrations', short: 'Integrations', icon: PlugZap, perm: ['integrations.manage', 'leads.view_all', 'leads.merge'], blurb: 'Facebook, Instagram, WhatsApp And Portals.' },
    ],
  },
  {
    group: 'Campaigns & Automations',
    items: [
      { to: '/admin/campaigns/email', label: 'Email Campaigns', short: 'Email', icon: Mail, perm: 'campaigns.view', blurb: 'Newsletters And Offers With Open And Click Tracking.' },
      { to: '/admin/campaigns/whatsapp', label: 'WhatsApp Campaigns', short: 'WhatsApp', icon: MessageCircle, perm: 'campaigns.view', blurb: 'Approved Template Messages With Read Receipts.' },
      { to: '/admin/campaigns/sms', label: 'Bulk SMS Campaigns', short: 'SMS', icon: Smartphone, perm: 'campaigns.view', blurb: 'DLT-Approved SMS Through MSG91.' },
      { to: '/admin/campaigns/voice', label: 'AI Voice Call Campaigns', short: 'AI Calls', icon: PhoneCall, perm: 'campaigns.view', blurb: 'AI Caller (Bland AI) With Summaries And Transcripts.' },
      { to: '/admin/campaign-analytics', label: 'Campaign Analytics', short: 'Analytics', icon: PieChart, perm: 'campaigns.view', blurb: 'Delivery, Engagement, Visits And Bookings.' },
      { to: '/admin/automations', label: 'Automation Workflows', short: 'Workflows', icon: Workflow, perm: 'campaigns.view', blurb: 'Automatic Follow-Ups When Leads Arrive Or Move.' },
      { to: '/admin/scheduled-campaigns', label: 'Scheduled Campaigns', short: 'Scheduled', icon: CalendarClock, perm: 'campaigns.view', blurb: 'Everything Waiting To Go Out, Including Repeats.' },
      { to: '/admin/campaign-library', label: 'Templates & Audiences', short: 'Library', icon: LibraryBig, perm: 'campaigns.view', blurb: 'Message Templates, Saved Audiences, Opt-Outs And Setup.' },
    ],
  },
  {
    group: 'Workforce',
    items: [
      { to: '/admin/me', label: 'My Workspace', short: 'Me', icon: Briefcase, perm: null, blurb: 'Check In, Leave And Payslips.' },
      { to: '/admin/employees', label: 'Employees', icon: IdCard, perm: 'employees.view', blurb: 'Profiles, Departments And Salaries.' },
      { to: '/admin/attendance', label: 'Attendance', icon: Clock3, perm: 'attendance.view_all', blurb: 'Check-Ins, Hours, Lates And Corrections.' },
      { to: '/admin/leave', label: 'Leave', icon: CalendarRange, perm: ['leave.view_all', 'leave.approve'], blurb: 'Applications, Approvals And Balances.' },
      { to: '/admin/payroll', label: 'Payroll', icon: Landmark, perm: 'payroll.view', blurb: 'Monthly Salary, Approval And Payment.' },
      { to: '/admin/payslips', label: 'Payslips & Reports', icon: FileSpreadsheet, perm: ['payroll.view', 'hr.reports'], blurb: 'PDF Payslips And Payroll Reports.' },
    ],
  },
  {
    group: 'Insights & Admin',
    items: [
      { to: '/admin/reports', label: 'Reports & Analytics', icon: BarChart3, perm: 'reports.view', blurb: 'Reports With CSV / Excel Export.' },
      { to: '/admin/team', label: 'Team Management', icon: Trophy, perm: 'teams.view', blurb: 'Teams, Targets And Performance.' },
      { to: '/admin/users', label: 'Users', icon: UserCog, perm: 'users.view', blurb: 'Who Can Sign In.' },
      { to: '/admin/roles', label: 'Roles & Permissions', icon: ShieldCheck, perm: 'roles.manage', blurb: 'What Each Role Can Do.' },
      { to: '/admin/audit-logs', label: 'Audit Logs', icon: ScrollText, perm: 'audit.view', blurb: 'Who Changed What, And When.' },
      { to: '/admin/settings', label: 'Settings', icon: Settings, perm: ['settings.manage', 'pipeline.manage', 'hr.settings'], blurb: 'Company, Numbering And Pipeline.' },
    ],
  },
];

/** Groups that are always open (no fold button). */
const PINNED_GROUP = 'Overview';
const NAV_STATE_KEY = 'aarna.nav.open';
const isActivePath = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`);

/** Modules the signed-in user may open, grouped as in the sidebar. */
export function useVisibleNav() {
  const { can } = useAuth();
  return ADMIN_NAV.map((g) => ({ ...g, items: g.items.filter((i) => i.perm === null || can(i.perm)) })).filter((g) => g.items.length > 0);
}

export function BrandMark({ className, iconClassName = 'h-[1.1rem] w-[1.1rem]' }: { className?: string; iconClassName?: string }) {
  return (
    <span className={cn('grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-brand-500 via-brand-600 to-brand-800 text-white shadow-cta', className)} aria-hidden>
      <Building2 className={iconClassName} />
    </span>
  );
}

function Brand() {
  return (
    <Link to="/admin/dashboard" className="flex items-center gap-3 rounded-xl px-2 py-1.5" aria-label="Aarna CRM — Dashboard">
      <BrandMark />
      <span className="leading-tight">
        <span className="block font-display text-[0.95rem] font-semibold tracking-tight text-ink">Aarna CRM</span>
        <span className="block text-[0.7rem] text-ink-soft">Real Estate Sales</span>
      </span>
    </Link>
  );
}

/** Which sidebar groups are unfolded: remembered per browser, and the group of the open screen is always shown. */
function useOpenGroups(groups: { group: string; items: NavItem[] }[]) {
  const { pathname } = useLocation();
  const activeGroup = groups.find((g) => g.items.some((i) => isActivePath(pathname, i.to)))?.group;
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(NAV_STATE_KEY) ?? 'null');
      if (Array.isArray(saved)) return new Set(saved.map(String));
    } catch {
      /* storage unavailable: start folded */
    }
    return new Set<string>();
  });
  useEffect(() => {
    if (activeGroup) setOpen((s) => (s.has(activeGroup) ? s : new Set(s).add(activeGroup)));
  }, [activeGroup]);
  const toggle = useCallback((g: string) => {
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(g)) n.delete(g);
      else n.add(g);
      try {
        window.localStorage.setItem(NAV_STATE_KEY, JSON.stringify([...n]));
      } catch {
        /* ignore */
      }
      return n;
    });
  }, []);
  return { open, toggle, activeGroup };
}

const SidebarNav = memo(function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const groups = useVisibleNav();
  const { open, toggle, activeGroup } = useOpenGroups(groups);
  return (
    <nav aria-label="CRM" className="space-y-1 px-3 pb-4">
      {groups.map(({ group, items }) => {
        const pinned = group === PINNED_GROUP;
        const expanded = pinned || open.has(group) || group === activeGroup;
        const listId = `nav-${group.toLowerCase().replace(/[^a-z]+/g, '-')}`;
        return (
          <div key={group} className={cn(!pinned && 'pt-1')}>
            {pinned ? (
              <p className="px-3 pb-1 text-[0.66rem] font-semibold tracking-[0.01em] text-ink-soft/90">{group}</p>
            ) : (
              <button
                type="button"
                onClick={() => toggle(group)}
                aria-expanded={expanded}
                aria-controls={listId}
                className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-[0.66rem] font-semibold tracking-[0.01em] text-ink-soft/90 hover:bg-white/50 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600"
              >
                <span className="flex items-center gap-1.5">
                  {group}
                  {!expanded && <span className="rounded-full bg-stone-200/70 px-1.5 text-[0.6rem] font-medium text-ink-muted">{items.length}</span>}
                </span>
                <ChevronDown className={cn('h-3.5 w-3.5 transition-transform duration-200', !expanded && '-rotate-90')} aria-hidden />
              </button>
            )}
            {expanded && (
              <ul id={listId} className="mt-0.5 space-y-0.5 pb-1.5">
                {items.map(({ to, label, icon: Icon }) => (
                  <li key={to}>
                    <NavLink
                      to={to}
                      onClick={onNavigate}
                      className={({ isActive }) =>
                        cn(
                          'group relative flex items-center gap-3 rounded-xl px-3 py-2 text-[0.84rem] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
                          isActive ? 'bg-white font-semibold text-brand-700 shadow-sm ring-1 ring-brand-100/80' : 'font-medium text-ink-muted hover:bg-white/60 hover:text-ink',
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && <span className="absolute -left-3 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-gradient-to-b from-gold to-brand-600" aria-hidden />}
                          <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors', isActive ? 'bg-gradient-to-br from-brand-500 to-brand-600 text-white shadow-cta' : 'bg-white/60 text-ink-soft ring-1 ring-inset ring-stone-200/70 group-hover:text-brand-600')}>
                            <Icon className="h-[0.95rem] w-[0.95rem]" aria-hidden />
                          </span>
                          {label}
                        </>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
});

/** Tablets (768–1023px): a slim icon rail so every module stays one tap away without covering content. */
const RailNav = memo(function RailNav() {
  const groups = useVisibleNav();
  return (
    <nav aria-label="CRM" className="flex flex-col items-center gap-1 px-2 pb-3">
      {groups.map(({ group, items }, gi) => (
        <div key={group} className="flex w-full flex-col items-center gap-1">
          {gi > 0 && <span className="my-1.5 h-px w-8 bg-stone-200/80" aria-hidden />}
          {items.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              title={label}
              aria-label={label}
              className={({ isActive }) =>
                cn(
                  'grid h-10 w-10 place-items-center rounded-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
                  isActive ? 'bg-gradient-to-br from-brand-500 to-brand-600 text-white shadow-cta' : 'text-ink-soft hover:bg-white hover:text-brand-600',
                )
              }
            >
              <Icon className="h-[1.1rem] w-[1.1rem]" aria-hidden />
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
});

interface Notice { id: number; type: string; title: string; body: string | null; link: string | null; is_read: boolean; created_at: string }

function Notifications() {
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const { data, reload } = useAdminQuery<{ unread: number; items: Notice[] }>(`/notifications?perPage=8&t=${tick}`);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 60_000); // light polling — shared hosting friendly
    const bump = () => setTick((t) => t + 1);
    window.addEventListener('aarna:notifications', bump);
    return () => {
      clearInterval(id);
      window.removeEventListener('aarna:notifications', bump);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const markRead = async (ids: number[] | 'all') => {
    await adminApi.post('/notifications/read', { ids }).catch(() => undefined);
    reload();
  };
  const unread = data?.unread ?? 0;

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="true" aria-label={`Notifications${unread ? `, ${unread} Unread` : ''}`} className="glass-input relative grid h-9 w-9 place-items-center rounded-full text-ink-muted hover:bg-white hover:text-ink">
        <Bell className="h-[1.1rem] w-[1.1rem]" aria-hidden />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-gradient-to-b from-rose-500 to-rose-600 px-1 text-[10px] font-semibold text-white ring-2 ring-white">{unread > 99 ? '99+' : unread}</span>}
      </button>
      <AnimatePresence>
        {open && (
          <m.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }} className="glass-strong absolute right-0 top-12 z-50 w-[min(24rem,calc(100vw-1.5rem))] overflow-hidden rounded-card">
            <div className="hairline flex items-center justify-between border-b px-4 py-3">
              <h2 className="text-sm font-semibold">Notifications</h2>
              {unread > 0 && (
                <button type="button" onClick={() => markRead('all')} className="text-xs font-medium text-brand-700 hover:underline">
                  Mark All As Read
                </button>
              )}
            </div>
            <ul className="max-h-[60vh] divide-y divide-stone-200/60 overflow-y-auto">
              {(data?.items ?? []).length === 0 && <li className="px-4 py-8 text-center text-sm text-ink-muted">You’re All Caught Up.</li>}
              {(data?.items ?? []).map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => {
                      if (!n.is_read) markRead([n.id]);
                      setOpen(false);
                      if (n.link) navigate(n.link);
                    }}
                    className={cn('block w-full px-4 py-3 text-left hover:bg-white/70', !n.is_read && 'bg-brand-50/50')}
                  >
                    <span className="flex items-start gap-2">
                      {!n.is_read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand-600" aria-label="Unread" />}
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-ink">{n.title}</span>
                        {n.body && <span className="block truncate text-xs text-ink-muted">{n.body}</span>}
                        <span className="mt-0.5 block text-xs text-ink-soft">{timeAgo(n.created_at)}</span>
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <Link to="/admin/notifications" onClick={() => setOpen(false)} className="hairline block border-t px-4 py-2.5 text-center text-xs font-medium text-brand-700 hover:bg-white/70">
              View All Notifications
            </Link>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Header search: jumps to Leads filtered by name, phone, email or city. */
function QuickSearch({ className }: { className?: string }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const [q, setQ] = useState('');
  if (!can('leads.view')) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    navigate(`/admin/leads${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`);
  };
  return (
    <form role="search" onSubmit={submit} className={cn('relative', className)}>
      <label htmlFor="crm-search" className="sr-only">Search Leads</label>
      <Search className="pointer-events-none absolute left-3.5 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-ink-soft" aria-hidden />
      <input id="crm-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Leads By Name Or Phone…" className="glass-input h-10 w-full rounded-full pl-10 pr-4 text-sm text-ink placeholder:text-ink-soft/80 focus:border-brand-400 focus:outline-none focus:ring-[3px] focus:ring-brand-500/15" />
    </form>
  );
}

function initials(name?: string) {
  return (name ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
}

/** Phones: the four screens people use most, one tap away; "More" opens the full menu. */
function BottomBar({ onMore }: { onMore: () => void }) {
  const groups = useVisibleNav();
  const all = groups.flatMap((g) => g.items);
  const pick = (['/admin/dashboard', '/admin/leads', '/admin/tasks', '/admin/visits', '/admin/visit-images', '/admin/me'].map((to) => all.find((i) => i.to === to)).filter(Boolean) as NavItem[]).slice(0, 4);
  return (
    <nav aria-label="Quick Navigation" className="glass-strong fixed inset-x-3 bottom-3 z-40 flex items-stretch justify-around rounded-panel px-1.5 py-1.5 md:hidden" style={{ paddingBottom: 'max(0.375rem, env(safe-area-inset-bottom))' }}>
      {pick.map(({ to, label, short, icon: Icon }) => (
        <NavLink key={to} to={to} className={({ isActive }) => cn('flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-2xl px-1 py-1.5 text-[0.66rem] font-medium', isActive ? 'bg-white text-brand-700 shadow-sm' : 'text-ink-soft')}>
          <Icon className="h-5 w-5" aria-hidden />
          <span className="max-w-full truncate">{short ?? label}</span>
        </NavLink>
      ))}
      <button type="button" onClick={onMore} className="flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-2xl px-1 py-1.5 text-[0.66rem] font-medium text-ink-soft">
        <Menu className="h-5 w-5" aria-hidden />
        More
      </button>
    </nav>
  );
}

export function AdminLayout({ children }: { children: ReactNode }) {
  const { user, logout, can } = useAuth();
  const [mobile, setMobile] = useState(false);
  const closeMobile = useCallback(() => setMobile(false), []);
  const drawer = useRef<HTMLDivElement>(null);
  // `inert` keeps the closed drawer out of the tab order; set directly so it works the same on React 18 and 19.
  useEffect(() => {
    drawer.current?.toggleAttribute('inert', !mobile);
  }, [mobile]);
  const loc = useLocation();
  // Close on navigation (also covers the browser back button); a no-op when already closed.
  useEffect(() => setMobile(false), [loc.pathname]);
  // While the drawer is open: lock page scroll behind it and close on Escape.
  useEffect(() => {
    if (!mobile) return;
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMobile(false);
    document.addEventListener('keydown', onKey);
    return () => {
      root.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
    };
  }, [mobile]);

  const userCard = (
    <div className="glass-input mx-3 mb-3 flex items-center gap-3 rounded-2xl p-2.5">
      <Link to="/admin/account" className="flex min-w-0 flex-1 items-center gap-3" aria-label={`Your Account: ${user?.name}`}>
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand-100 to-amber-100 text-[0.8rem] font-semibold text-brand-700 ring-2 ring-white">{initials(user?.name)}</span>
        <span className="min-w-0">
          <span className="block truncate text-[0.82rem] font-semibold text-ink">{user?.name}</span>
          <span className="block truncate text-[0.7rem] text-ink-soft">{user?.roleName}</span>
        </span>
      </Link>
      <button type="button" onClick={logout} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-white hover:text-red-600" aria-label="Sign Out">
        <LogOut className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );

  return (
    <Density.Provider value="compact">
      <div className="app-bg min-h-screen font-ui text-ink">
        <a href="#admin-main" className="sr-only-focusable fixed left-3 top-3 z-[90] rounded-plate bg-brand-600 px-4 py-2 text-sm text-white">
          Skip To Content
        </a>

        {/* Desktop: floating glass sidebar */}
        <aside className="glass-strong glass-accent fixed inset-y-3 left-3 z-30 hidden w-64 flex-col rounded-panel lg:flex">
          <div className="px-3 pb-3 pt-4"><Brand /></div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <SidebarNav />
          </div>
          {userCard}
        </aside>

        {/* Tablets: icon rail */}
        <aside className="glass-strong glass-accent fixed inset-y-3 left-3 z-30 hidden w-[4.25rem] flex-col items-center rounded-panel md:flex lg:hidden" aria-label="CRM Shortcuts">
          <Link to="/admin/dashboard" className="mb-3 mt-3.5" aria-label="Aarna CRM — Dashboard"><BrandMark /></Link>
          <div className="no-scrollbar min-h-0 w-full flex-1 overflow-y-auto overscroll-contain">
            <RailNav />
          </div>
          <button type="button" onClick={logout} title="Sign Out" className="mb-3 mt-2 grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-white hover:text-red-600" aria-label="Sign Out">
            <LogOut className="h-4 w-4" aria-hidden />
          </button>
        </aside>

        {/* Phones / tablets: drawer, always mounted and moved with transforms (no flash on toggle). */}
        <div className={cn('fixed inset-0 z-50 lg:hidden', mobile ? 'visible' : 'pointer-events-none invisible transition-[visibility] delay-200 duration-0')} aria-hidden={!mobile} ref={drawer}>
          <div className={cn('scrim absolute inset-0 transition-opacity duration-200 ease-out motion-reduce:transition-none', mobile ? 'opacity-100' : 'opacity-0')} onClick={closeMobile} />
          <aside
            className={cn(
              'glass-strong absolute inset-y-2 left-2 flex w-72 max-w-[86vw] flex-col rounded-panel !bg-white transition-transform duration-200 ease-out will-change-transform motion-reduce:transition-none',
              mobile ? 'translate-x-0' : '-translate-x-[110%]',
            )}
            id="admin-mobile-menu"
            aria-label="CRM Menu"
          >
            <div className="flex items-center justify-between px-3 pb-3 pt-3">
              <Brand />
              <button type="button" onClick={closeMobile} className="grid h-9 w-9 place-items-center rounded-full text-ink-muted hover:bg-white hover:text-ink" aria-label="Close Menu">
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <SidebarNav onNavigate={closeMobile} />
            </div>
            {userCard}
          </aside>
        </div>

        <div className="md:pl-[5.25rem] lg:pl-[17.5rem]">
          <header className="sticky top-0 z-30 px-3 pt-3 sm:px-5 md:pl-0">
            <div className="glass-strong glass-accent flex h-14 items-center gap-2 rounded-panel px-2.5 sm:gap-3 sm:px-3">
              <button type="button" onClick={() => setMobile(true)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-white lg:hidden" aria-label="Open Menu" aria-expanded={mobile} aria-controls="admin-mobile-menu">
                <Menu className="h-5 w-5" aria-hidden />
              </button>
              <Link to="/admin/dashboard" className="flex shrink-0 items-center gap-2 md:hidden" aria-label="Aarna CRM — Dashboard">
                <BrandMark className="h-8 w-8" />
                <span className="hidden font-display text-sm font-semibold xs:inline">Aarna CRM</span>
              </Link>
              <QuickSearch className="hidden w-full max-w-md md:block" />
              <div className="ml-auto flex items-center gap-2">
                {can('leads.create') && loc.pathname !== '/admin/leads' && (
                  <Link to="/admin/leads?add=1" title="New Lead" aria-label="New Lead" className="hidden h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-gradient-to-b from-brand-500 to-brand-600 px-2.5 text-[0.82rem] font-medium text-white shadow-cta hover:from-brand-600 hover:to-brand-700 sm:inline-flex xl:px-4">
                    <Plus className="h-4 w-4" aria-hidden /> <span className="hidden xl:inline">New Lead</span>
                  </Link>
                )}
                <Notifications />
                <Link to="/admin/account" className="grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br from-brand-100 to-amber-100 text-[0.75rem] font-semibold text-brand-700 ring-2 ring-white lg:hidden" aria-label={`Your Account: ${user?.name}`}>
                  {initials(user?.name)}
                </Link>
              </div>
            </div>
          </header>
          <main id="admin-main" tabIndex={-1} className="mx-auto w-full max-w-[100rem] px-3 pb-28 pt-5 focus:outline-none sm:px-5 md:pb-10 md:pl-0">
            <div key={loc.pathname} className="page-enter">{children}</div>
          </main>
        </div>
        <BottomBar onMore={() => setMobile(true)} />
      </div>
    </Density.Provider>
  );
}
