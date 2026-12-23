import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Lock, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { adminApi } from '../api';
import { useAdminQuery, useMutation } from '../useAdmin';
import { refreshOptions } from '../crm/options';
import { PageHeader, Panel } from '../ui/kit';
import { DialogActions, useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Field';
import { ConfirmDialog, Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { cn } from '@/lib/cn';

interface Role { id: number; slug: string; name: string; description: string | null; is_system: boolean; users: number; permissions: string[] }
interface Perm { id: number; slug: string; module: string; label: string }

const MODULES: Record<string, string> = {
  dashboard: 'Dashboard', leads: 'Lead Management', pipeline: 'Lead Pipeline', customers: 'Customers', properties: 'Property Inventory & Availability', visits: 'Site Visits',
  tasks: 'Tasks & Follow-Ups', quotations: 'Pricing & Quotations', bookings: 'Sales & Bookings', accounts: 'Accounts', reports: 'Reports & Analytics',
  teams: 'Team Management', employees: 'Employees', attendance: 'Attendance', leave: 'Leave', payroll: 'Payroll & Payslips', users: 'Users', roles: 'Roles & Permissions', audit: 'Audit Logs', settings: 'Settings', integrations: 'Lead Integrations', visit_photos: 'Site Visit Images',
};

export default function RolesPage() {
  const { data, error, loading, reload } = useAdminQuery<{ roles: Role[]; permissions: Perm[] }>('/roles');
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { busy, run } = useMutation();
  const role = data?.roles.find((r) => r.id === selected) ?? data?.roles[0];

  useEffect(() => {
    if (role) {
      setSelected(role.id);
      setDraft(new Set(role.permissions));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role?.id, data]);

  const groups = useMemo(() => {
    const m = new Map<string, Perm[]>();
    for (const p of data?.permissions ?? []) m.set(p.module, [...(m.get(p.module) ?? []), p]);
    return [...m.entries()];
  }, [data]);

  if (error) return <ErrorState message={error.message} onRetry={reload} className="mt-10" />;
  if (!data || !role) return loading ? <Skeleton className="h-96 w-full rounded-card" /> : null;
  const locked = role.slug === 'super_admin';
  const dirty = !locked && (draft.size !== role.permissions.length || role.permissions.some((p) => !draft.has(p)));
  const toggle = (slug: string, on: boolean) => setDraft((s) => {
    const n = new Set(s);
    if (on) n.add(slug);
    else n.delete(slug);
    // Any action in a module needs its view permission.
    const [mod] = slug.split('.');
    if (on && !slug.endsWith('.view') && data.permissions.some((p) => p.slug === `${mod}.view`)) n.add(`${mod}.view`);
    if (!on && slug.endsWith('.view')) data.permissions.filter((p) => p.module === mod).forEach((p) => n.delete(p.slug));
    return n;
  });
  const save = async () => {
    const r = await run(() => adminApi.patch(`/roles/${role.id}`, { permissions: [...draft] }), `Saved ${role.name}. Its users will sign in again.`);
    if (r !== undefined) reload();
  };
  const remove = async () => {
    const r = await run(() => adminApi.del(`/roles/${role.id}`), 'Role Deleted.');
    setDeleting(false);
    if (r !== undefined) {
      setSelected(null);
      reload();
      refreshOptions();
    }
  };

  return (
    <>
      <PageHeader title="User Roles & Permissions" description="Decide What Each Role Can See And Do. Changes Apply The Next Time Its Users Sign In (They Are Signed Out Now)." actions={<Button icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => setCreating(true)}>New Role</Button>} />
      <div className="grid gap-5 lg:grid-cols-[18rem_1fr]">
        <nav aria-label="Roles" className="space-y-2">
          {data.roles.map((r) => (
            <button key={r.id} type="button" onClick={() => setSelected(r.id)} aria-current={r.id === role.id ? 'true' : undefined}
              className={cn('glass block w-full rounded-card p-3 text-left transition-shadow hover:shadow-raise', r.id === role.id && 'ring-2 ring-brand-400')}>
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-semibold text-ink">{r.slug === 'super_admin' ? <Lock className="h-4 w-4 text-brand-600" aria-hidden /> : <ShieldCheck className="h-4 w-4 text-ink-soft" aria-hidden />}{r.name}</span>
                <span className="text-xs text-ink-soft">{r.users} User{r.users === 1 ? '' : 's'}</span>
              </span>
              <span className="mt-0.5 block text-xs text-ink-muted">{r.description || `${r.permissions.length} Permissions`}</span>
            </button>
          ))}
        </nav>
        <Panel
          title={role.name}
          subtitle={locked ? 'Super Admin Always Has Every Permission And Cannot Be Changed.' : `${draft.size} Of ${data.permissions.length} Permissions`}
          actions={!locked && (
            <div className="flex gap-2">
              {!role.is_system && <Button variant="ghost" size="sm" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setDeleting(true)}>Delete</Button>}
              {dirty && <Button variant="ghost" size="sm" onClick={() => setDraft(new Set(role.permissions))}>Reset</Button>}
              <Button size="sm" loading={busy} disabled={!dirty} onClick={save}>Save Permissions</Button>
            </div>
          )}
        >
          <div className="grid gap-4 md:grid-cols-2">
            {groups.map(([mod, perms]) => (
              <fieldset key={mod} className="rounded-xl bg-white/60 p-3 ring-1 ring-inset ring-stone-200/70">
                <legend className="sr-only">{MODULES[mod] ?? mod}</legend>
                <p className="mb-2 flex items-center justify-between text-sm font-semibold text-ink">
                  {MODULES[mod] ?? mod}
                  {!locked && (
                    <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => perms.forEach((p) => toggle(p.slug, !perms.every((x) => draft.has(x.slug))))}>
                      {perms.every((x) => draft.has(x.slug)) ? 'None' : 'All'}
                    </button>
                  )}
                </p>
                <ul className="space-y-1.5">
                  {perms.map((p) => (
                    <li key={p.slug}>
                      <label className={cn('flex items-start gap-2 text-sm', locked ? 'text-ink-muted' : 'cursor-pointer text-ink')}>
                        <input type="checkbox" disabled={locked} checked={locked || draft.has(p.slug)} onChange={(e) => toggle(p.slug, e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-stone-300 text-brand-600 focus:ring-brand-500" />
                        <span>{p.label}<span className="ml-1.5 font-mono text-[0.68rem] text-ink-soft">{p.slug}</span></span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            ))}
          </div>
        </Panel>
      </div>
      <NewRole open={creating} roles={data.roles} onClose={() => setCreating(false)} onSaved={(id) => { setCreating(false); setSelected(id); reload(); refreshOptions(); }} />
      <ConfirmDialog open={deleting} title={`Delete The ${role.name} Role?`} message={role.users ? 'Move Its Users To Another Role First.' : 'Nobody Uses This Role.'} confirmLabel="Delete Role" busy={busy} onConfirm={remove} onCancel={() => setDeleting(false)} />
    </>
  );
}

function NewRole({ open, roles, onClose, onSaved }: { open: boolean; roles: Role[]; onClose: () => void; onSaved: (id: number) => void }) {
  const [v, setV] = useState({ name: '', description: '', copy: '' });
  const { errors, busy, save } = useSave();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let id = 0;
    const from = roles.find((r) => String(r.id) === v.copy);
    const ok = await save(async () => {
      id = (await adminApi.post<{ id: number }>('/roles', { name: v.name, description: v.description, permissions: from?.permissions ?? ['dashboard.view'] })).id;
    }, 'Role Created.');
    if (ok) {
      setV({ name: '', description: '', copy: '' });
      onSaved(id);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="New Role">
      <form onSubmit={submit} className="space-y-3">
        <Input label="Name" required value={v.name} onChange={(e) => setV((s) => ({ ...s, name: e.target.value }))} error={errors.name} placeholder="E.g. Channel Partner Manager" />
        <Input label="Description" value={v.description} onChange={(e) => setV((s) => ({ ...s, description: e.target.value }))} error={errors.description} />
        <Select label="Start From" value={v.copy} onChange={(e) => setV((s) => ({ ...s, copy: e.target.value }))} options={roles.map((r) => ({ value: String(r.id), label: `Copy ${r.name}` }))} placeholder="Dashboard Only" />
        <DialogActions onCancel={onClose} busy={busy} label="Create Role" />
      </form>
    </Modal>
  );
}
