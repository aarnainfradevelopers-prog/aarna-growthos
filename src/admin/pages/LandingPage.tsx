import type { ReactNode } from 'react';
import {
  ArrowRight, BarChart3, Building2, CalendarClock, CalendarDays, FileClock, FileText, Handshake, KanbanSquare, KeyRound, LayoutDashboard, LockKeyhole,
  LogIn, ShieldCheck, Trophy, UserCog, UserRound, Users, Wallet,
} from 'lucide-react';
import { Link } from '@/lib/router';
import { useAuth } from '../auth';
import { BrandMark } from '../ui/AdminLayout';

const MODULES: { icon: typeof Users; title: string; text: string }[] = [
  { icon: LayoutDashboard, title: 'Dashboard', text: 'Pipeline, Bookings, Collections, Tasks And Visits At A Glance.' },
  { icon: Users, title: 'Lead Management', text: 'Every Enquiry, De-Duplicated By Phone, With Owner, Budget And Full Activity History.' },
  { icon: KanbanSquare, title: 'Lead Pipeline', text: 'A Drag-And-Drop Board Of Your Own Stages, Weighted By Probability.' },
  { icon: CalendarDays, title: 'Site Visits', text: 'Schedule Visits, Record Who Went, The Outcome And Feedback.' },
  { icon: CalendarClock, title: 'Tasks & Follow-Ups', text: 'Calls And Meetings Due Today, Overdue And Upcoming, With Reminders.' },
  { icon: UserRound, title: 'Customers', text: 'Buyers, KYC Details, Bookings And Linked Leads In One Place.' },
  { icon: Building2, title: 'Property Inventory', text: 'Projects And Every Unit Or Plot With Live Availability.' },
  { icon: FileText, title: 'Pricing & Quotations', text: 'Cost Sheets From Standard Price Components, Ready To Print.' },
  { icon: Handshake, title: 'Sales & Bookings', text: 'Bookings With Payment Schedules — Received, Pending And Overdue.' },
  { icon: Wallet, title: 'Accounts', text: 'Income And Expenses; Booking Receipts Post Automatically.' },
  { icon: BarChart3, title: 'Reports & Analytics', text: 'Eight Ready Reports With CSV And Excel Export.' },
  { icon: Trophy, title: 'Team Management', text: 'Teams, Monthly Targets And A Performance Leaderboard.' },
];

const SECURITY: { icon: typeof Users; title: string; text: string }[] = [
  { icon: LockKeyhole, title: 'Encrypted Sessions', text: 'Secure, HTTP-Only Cookies; Only A Hash Of Each Session Is Stored.' },
  { icon: UserCog, title: 'Roles & Permissions', text: 'Built-In And Custom Roles With A Per-Module Permission Matrix; Sales Staff See Only Their Own Records.' },
  { icon: KeyRound, title: 'Lockout Protection', text: 'Accounts Lock After Repeated Failed Sign-Ins; Sessions End When Idle.' },
  { icon: FileClock, title: 'Full Audit Trail', text: 'Every Sign-In And Every Change Is Logged With Who, When And What.' },
];

function LoginButton({ size = 'md', children = 'Login' }: { size?: 'md' | 'lg'; children?: ReactNode }) {
  return (
    <Link
      to="/admin/login"
      className={
        size === 'lg'
          ? 'inline-flex h-12 shrink-0 items-center whitespace-nowrap justify-center gap-2 rounded-full bg-gradient-to-b from-brand-500 to-brand-600 px-7 text-[0.95rem] font-semibold text-white shadow-cta transition hover:-translate-y-px hover:from-brand-600 hover:to-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600'
          : 'inline-flex h-10 shrink-0 items-center whitespace-nowrap justify-center gap-2 rounded-full bg-gradient-to-b from-brand-500 to-brand-600 px-5 text-sm font-semibold text-white shadow-cta transition hover:-translate-y-px hover:from-brand-600 hover:to-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600'
      }
    >
      <LogIn className={size === 'lg' ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden />
      {children}
    </Link>
  );
}

function DashboardButton({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <Link
      to="/admin/dashboard"
      className={`inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-gradient-to-b from-brand-500 to-brand-600 font-semibold text-white shadow-cta transition hover:-translate-y-px hover:from-brand-600 hover:to-brand-700 ${size === 'lg' ? 'h-12 px-7 text-[0.95rem]' : 'h-10 px-5 text-sm'}`}
    >
      <LayoutDashboard className={size === 'lg' ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden />
      Open Dashboard
    </Link>
  );
}

/** Decorative glass "screen" for the hero — illustrative shapes only, no real or invented figures. */
function HeroArt() {
  return (
    <div className="relative mx-auto w-full max-w-xl" aria-hidden>
      <div className="absolute -left-6 -top-6 hidden h-40 w-40 rounded-full bg-gold/30 blur-2xl lg:block" />
      <div className="absolute -bottom-8 -right-4 hidden h-48 w-48 rounded-full bg-brand-400/25 blur-2xl lg:block" />
      <div className="glass-strong relative rounded-panel p-4 sm:p-5">
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-brand-300" /><span className="h-2.5 w-2.5 rounded-full bg-gold-soft" /><span className="h-2.5 w-2.5 rounded-full bg-stone-300" />
          <span className="ml-3 h-2 w-28 rounded-full bg-stone-200/80" />
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2.5">
          {[Wallet, Users, Handshake].map((Icon, i) => (
            <div key={i} className="glass rounded-2xl p-3">
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-brand-50 text-brand-600 ring-1 ring-brand-100"><Icon className="h-3.5 w-3.5" /></span>
              <span className="mt-3 block h-2 w-3/4 rounded-full bg-stone-200/90" />
              <span className="mt-2 block h-3.5 w-1/2 rounded-full bg-ink/80" />
            </div>
          ))}
        </div>
        <div className="glass mt-2.5 rounded-2xl p-3">
          <svg viewBox="0 0 320 110" className="h-auto w-full">
            <defs>
              <linearGradient id="hero-a" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#962626" stopOpacity=".16" /><stop offset="1" stopColor="#962626" stopOpacity="0" /></linearGradient>
            </defs>
            {[20, 50, 80].map((y) => <line key={y} x1="0" x2="320" y1={y} y2={y} stroke="rgba(168,153,140,.3)" />)}
            <path d="M0,86 C30,80 50,70 80,74 S130,52 160,58 S215,34 250,40 S300,18 320,14 L320,110 L0,110 Z" fill="url(#hero-a)" />
            <path d="M0,86 C30,80 50,70 80,74 S130,52 160,58 S215,34 250,40 S300,18 320,14" fill="none" stroke="#962626" strokeWidth="2.2" strokeLinecap="round" />
            <path d="M0,96 C40,92 60,84 90,86 S140,72 170,74 S220,60 255,62 S300,46 320,44" fill="none" stroke="#E0A82E" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        </div>
        <div className="mt-2.5 grid grid-cols-2 gap-2.5">
          {[CalendarDays, CalendarClock].map((Icon, i) => (
            <div key={i} className="glass flex items-center gap-2.5 rounded-2xl p-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-white/80 text-brand-600 ring-1 ring-stone-200/80"><Icon className="h-4 w-4" /></span>
              <span className="min-w-0 flex-1"><span className="block h-2 w-4/5 rounded-full bg-stone-300/80" /><span className="mt-1.5 block h-2 w-1/2 rounded-full bg-stone-200/80" /></span>
            </div>
          ))}
        </div>
      </div>
      <div className="glass-strong absolute -bottom-5 -left-3 hidden items-center gap-2.5 rounded-2xl px-3.5 py-2.5 sm:flex">
        <span className="grid h-8 w-8 place-items-center rounded-full bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100"><ShieldCheck className="h-4 w-4" /></span>
        <span className="text-[0.78rem] font-medium text-ink">Role-Based Access</span>
      </div>
    </div>
  );
}

/**
 * "/" — the CRM home page and main landing page. Public, but shows no business data: it explains the CRM and
 * leads to the sign-in page. A signed-in user gets "Open dashboard" instead of "Login".
 */
export default function LandingPage() {
  const { user, ready } = useAuth();
  const signedIn = ready && !!user;
  const year = new Date().getFullYear();

  return (
    <div className="app-bg min-h-[100svh] font-ui text-ink">
      <a href="#home-main" className="sr-only-focusable fixed left-3 top-3 z-[90] rounded-plate bg-brand-600 px-4 py-2 text-sm text-white">Skip To Content</a>

      <header className="sticky top-0 z-30 px-3 pt-3 sm:px-5">
        <div className="glass-strong mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 rounded-panel px-3 sm:px-4">
          <Link to="/" className="flex items-center gap-3 rounded-xl px-1 py-1" aria-label="Aarna CRM Home">
            <BrandMark />
            <span className="leading-tight">
              <span className="block font-display text-[0.98rem] font-semibold tracking-tight">Aarna CRM</span>
              <span className="hidden text-[0.7rem] text-ink-soft xs:block">Real Estate Sales</span>
            </span>
          </Link>
          <nav aria-label="Home" className="flex items-center gap-2">
            <a href="#modules" className="hidden rounded-full px-3 py-2 text-sm font-medium text-ink-muted hover:bg-white/60 hover:text-ink md:inline-block">Modules</a>
            <a href="#security" className="hidden rounded-full px-3 py-2 text-sm font-medium text-ink-muted hover:bg-white/60 hover:text-ink md:inline-block">Security</a>
            {signedIn ? (
              <>
                <span className="hidden text-sm text-ink-muted lg:inline">Signed In As <span className="font-medium text-ink">{user!.name}</span></span>
                <DashboardButton />
              </>
            ) : (
              <LoginButton />
            )}
          </nav>
        </div>
      </header>

      <main id="home-main">
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 pb-16 pt-12 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:pb-24 lg:pt-20">
          <div>
            <span className="glass inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[0.75rem] font-semibold text-brand-700">
              <span className="h-1.5 w-1.5 rounded-full bg-brand-600" aria-hidden /> Real Estate Sales CRM
            </span>
            <h1 className="mt-5 font-display text-[2.2rem] font-semibold leading-[1.08] tracking-tight sm:text-[3rem] lg:text-[3.4rem]">
              Every Lead, Site Visit And Booking,{' '}<span className="bg-gradient-to-r from-brand-600 to-gold-deep bg-clip-text text-transparent">In One Place.</span>
            </h1>
            <p className="mt-5 max-w-xl text-[1.02rem] leading-relaxed text-ink-muted">
              Aarna CRM Keeps Your Sales Team On Top Of Enquiries, Follow-Ups, Site Visits, Bookings And Collections — With A Live Dashboard For The Whole Pipeline.
            </p>
            <div className="mt-8 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
              {signedIn ? <DashboardButton size="lg" /> : <LoginButton size="lg">Login To CRM</LoginButton>}
              <p className="text-[0.82rem] text-ink-soft">{signedIn ? `Signed In As ${user!.name} · ${user!.roleName}` : 'Authorised Staff Only. Your Administrator Creates Your Account.'}</p>
            </div>
          </div>
          <HeroArt />
        </section>

        <section id="modules" className="mx-auto max-w-6xl scroll-mt-24 px-4 pb-16 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-[0.72rem] font-semibold tracking-[0.01em] text-brand-600">Modules</p>
            <h2 className="mt-2 font-display text-[1.6rem] font-semibold tracking-tight sm:text-[1.9rem]">Everything The Sales Team Works With</h2>
            <p className="mt-2 text-ink-muted">From The First Enquiry To The Last Instalment.</p>
          </div>
          <ul className="mt-8 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            {MODULES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="glass rounded-card p-4 transition-shadow hover:shadow-raise sm:p-5">
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-cta"><Icon className="h-[1.1rem] w-[1.1rem]" aria-hidden /></span>
                <h3 className="mt-4 font-display text-[1rem] font-semibold">{title}</h3>
                <p className="mt-1.5 text-[0.8rem] leading-relaxed text-ink-muted sm:text-[0.86rem]">{text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="security" className="mx-auto max-w-6xl scroll-mt-24 px-4 pb-16 sm:px-6">
          <div className="glass-strong rounded-panel p-6 sm:p-8">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
              <div className="max-w-xl">
                <p className="text-[0.72rem] font-semibold tracking-[0.01em] text-brand-600">Security</p>
                <h2 className="mt-2 font-display text-[1.6rem] font-semibold tracking-tight">Private By Design</h2>
                <p className="mt-2 text-ink-muted">Only Signed-In Staff Can Open The CRM, And Each Role Sees Only The Modules It Is Allowed To Use.</p>
              </div>
              {!signedIn && <LoginButton size="lg">Login To CRM</LoginButton>}
            </div>
            <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {SECURITY.map(({ icon: Icon, title, text }) => (
                <li key={title} className="rounded-2xl bg-white/55 p-4 ring-1 ring-inset ring-white/80">
                  <span className="grid h-9 w-9 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-brand-100"><Icon className="h-4 w-4" aria-hidden /></span>
                  <h3 className="mt-3 text-[0.92rem] font-semibold">{title}</h3>
                  <p className="mt-1 text-[0.82rem] leading-relaxed text-ink-muted">{text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>

      <footer className="mx-auto max-w-6xl px-4 pb-8 sm:px-6">
        <div className="glass flex flex-col items-center justify-between gap-3 rounded-card px-5 py-4 text-[0.8rem] text-ink-soft sm:flex-row">
          <p>© {year} Aarna CRM · For Authorised Staff</p>
          <Link to={signedIn ? '/admin/dashboard' : '/admin/login'} className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline">
            {signedIn ? 'Open Dashboard' : 'Staff Login'} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      </footer>
    </div>
  );
}
