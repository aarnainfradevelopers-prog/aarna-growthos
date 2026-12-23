import { useState } from 'react';
import { LogOut, Monitor, ShieldCheck, Smartphone } from 'lucide-react';
import { useAuth } from '../auth';
import { adminApi } from '../api';
import { useAdminQuery, useMutation } from '../useAdmin';
import { PageHeader, Panel } from '../ui/kit';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import type { ApiError } from '@/lib/api';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatDateTime, humanize, timeAgo } from '@/lib/format';

const MODULE_LABEL: Record<string, string> = {
  leads: 'Leads', pipeline: 'Pipeline Setup', properties: 'Inventory', visits: 'Site Visits', tasks: 'Tasks', quotations: 'Quotations', bookings: 'Sales & Bookings',
  accounts: 'Accounts', reports: 'Reports', teams: 'Teams', users: 'Users', roles: 'Roles & Permissions', audit: 'Audit Logs', integrations: 'Lead Integrations', visit_photos: 'Site Visit Images',
};

interface Session { current: boolean; ip: string | null; device: string; signedInAt: string; lastSeenAt: string; expiresAt: string }

/** Your account: who you are, what your role allows, password, and where you are signed in. */
export default function AccountPage() {
  const { user, logout } = useAuth();
  const { data, loading, reload } = useAdminQuery<{ sessions: Session[] }>('/auth/sessions');
  const { busy, run } = useMutation();
  const others = (data?.sessions ?? []).filter((s) => !s.current).length;
  const modules = Array.from(new Set<string>((user?.permissions ?? []).map((p) => p.split('.')[0])));

  return (
    <>
      <PageHeader eyebrow="Account" title="Your Account" description="Your Profile, Access, Password And Signed-In Devices."
        actions={<Button variant="outline" onClick={logout} icon={<LogOut className="h-4 w-4" aria-hidden />}>Sign Out</Button>} />
      <div className="grid gap-5 xl:grid-cols-3">
        <Panel title="Profile">
          <div className="flex items-center gap-3">
            <span className="grid h-12 w-12 place-items-center rounded-full bg-gradient-to-br from-brand-50 to-amber-100 text-base font-semibold text-brand-700 ring-2 ring-white" aria-hidden>
              {(user?.name ?? '?').split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase()}
            </span>
            <div className="min-w-0">
              <p className="truncate font-semibold">{user?.name}</p>
              <p className="truncate text-sm text-ink-muted">{user?.email}</p>
            </div>
          </div>
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-ink-muted">Role</dt><dd className="font-medium">{user?.roleName}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-ink-muted">Permissions</dt><dd className="font-medium tabular-nums">{user?.permissions.length ?? 0}</dd></div>
          </dl>
          <p className="mt-4 text-[0.72rem] font-semibold tracking-[0.01em] text-ink-soft">You Can Use</p>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {modules.map((m) => <li key={m} className="rounded-full bg-white/70 px-2.5 py-0.5 text-[0.75rem] text-ink-muted ring-1 ring-inset ring-stone-200/80">{MODULE_LABEL[m] ?? humanize(m)}</li>)}
          </ul>
          <p className="mt-4 text-[0.75rem] text-ink-soft">Roles And Permissions Are Managed In User Roles &amp; Permissions.</p>
        </Panel>

        <Panel title="Signed-In Devices" subtitle={data ? `${data.sessions.length} Active Session${data.sessions.length === 1 ? '' : 's'}` : undefined} className="xl:col-span-2" bodyClass="pb-3"
          actions={others > 0 && (
            <Button size="sm" variant="outline" loading={busy} onClick={async () => { if (await run(() => adminApi.post('/auth/logout-others'), 'Signed Out Of All Other Devices')) reload(); }}>
              Sign Out Other Devices
            </Button>
          )}>
          {loading && !data ? <div className="space-y-3 px-5 pb-3"><Skeleton className="h-12" /><Skeleton className="h-12" /></div> : (
            <ul className="divide-y divide-stone-200/60">
              {(data?.sessions ?? []).map((s, i) => {
                const Icon = /Android|iOS/.test(s.device) ? Smartphone : Monitor;
                return (
                  <li key={i} className="flex items-center gap-3 px-5 py-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/80 text-ink-muted ring-1 ring-inset ring-stone-200/80"><Icon className="h-4 w-4" aria-hidden /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2 text-[0.88rem] font-medium">
                        {s.device}
                        {s.current && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[0.68rem] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">This Device</span>}
                      </span>
                      <span className="block truncate text-[0.75rem] text-ink-soft">{s.ip ?? 'Unknown Network'} · Signed In {formatDateTime(s.signedInAt)} · Active {timeAgo(s.lastSeenAt)}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mx-5 mt-2 flex items-start gap-2 rounded-plate bg-white/55 px-3 py-2 text-[0.75rem] text-ink-muted ring-1 ring-inset ring-white/80">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-600" aria-hidden />
            Sessions End Automatically After A Period Of Inactivity And At Most A Few Hours After Signing In. Changing Your Password Signs Out Every Other Device.
          </p>
        </Panel>
      </div>
      <ChangePassword />
    </>
  );
}

export function ChangePassword() {
  const [v, setV] = useState({ currentPassword: '', newPassword: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { busy, run } = useMutation();
  return (
    <Panel title="Your Password" className="mt-5">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setErrors({});
          try {
            await adminApi.post('/auth/password', v);
            await run(async () => true, 'Password Changed. Other Devices Were Signed Out.');
            setV({ currentPassword: '', newPassword: '' });
          } catch (err) {
            setErrors((err as ApiError).fields ?? {});
            await run(() => Promise.reject(err));
          }
        }}
        className="grid gap-x-4 gap-y-3 md:grid-cols-[1fr_1fr_auto] md:items-end xl:max-w-4xl"
      >
        <Input label="Current Password" type="password" autoComplete="current-password" value={v.currentPassword} error={errors.currentPassword} onChange={(e) => setV((s) => ({ ...s, currentPassword: e.target.value }))} />
        <Input label="New Password" type="password" autoComplete="new-password" value={v.newPassword} error={errors.newPassword} onChange={(e) => setV((s) => ({ ...s, newPassword: e.target.value }))} />
        <Button type="submit" loading={busy}>Change Password</Button>
      </form>
    </Panel>
  );
}
