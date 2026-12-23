import { useMemo } from 'react';
import { useAuth } from '../auth';
import { ResourcePage } from '../crm/ResourcePage';
import { Main, Muted, Status } from '../crm/cells';
import type { FieldDef } from '../crm/fields';
import { idOptions, refreshOptions, useOptions } from '../crm/options';
import { Pill, type Column } from '../ui/kit';
import { ButtonLink } from '@/components/ui/Button';
import { timeAgo } from '@/lib/format';

interface User {
  id: number; name: string; email: string; phone: string | null; designation: string | null; is_active: boolean; role_id: number; role: string; role_name: string;
  team_id: number | null; team_name: string | null; last_login_at: string | null; created_at: string; locked: boolean;
}

const FIELDS: FieldDef[] = [
  { name: 'name', label: 'Full Name', required: true },
  { name: 'email', label: 'Email (Sign-In)', type: 'email', required: true, createOnly: true },
  { name: 'phone', label: 'Mobile', type: 'phone' },
  { name: 'designation', label: 'Designation', placeholder: 'E.g. Senior Sales Executive' },
  { name: 'role_id', label: 'Role', type: 'role', required: true },
  { name: 'team_id', label: 'Team', type: 'team' },
  { name: 'password', label: 'Password', type: 'password', hint: 'At Least 12 Characters With Letters And Numbers. When Editing, Leave Empty To Keep The Current Password.', wide: true },
  { name: 'is_active', label: 'Active (Can Sign In)', type: 'bool', editOnly: true },
  { name: 'unlock', label: 'Unlock (After Too Many Failed Sign-Ins)', type: 'bool', editOnly: true },
];

export default function UsersPage() {
  const { user: me, can } = useAuth();
  const o = useOptions();
  const columns: Column<User>[] = useMemo(() => [
    { key: 'name', header: 'User', render: (u) => <Main title={<>{u.name}{u.id === me?.id && <span className="ml-1.5 text-xs font-normal text-ink-soft">(You)</span>}</>} sub={u.email} /> },
    { key: 'role', header: 'Role', render: (u) => <Main title={u.role_name} sub={u.designation} /> },
    { key: 'team', header: 'Team', render: (u) => <Muted>{u.team_name}</Muted> },
    { key: 'status', header: 'Status', render: (u) => (u.locked ? <Pill value="overdue" label="Locked" /> : <Status value={u.is_active ? 'active' : 'cancelled'} />) },
    { key: 'login', header: 'Last Sign-In', render: (u) => <Muted>{u.last_login_at ? timeAgo(u.last_login_at) : 'Never'}</Muted> },
  ], [me?.id]);
  return (
    <ResourcePage<User>
      resource="users"
      title="Users"
      singular="user"
      description="Everyone Who Can Sign In To The CRM, Their Role And Their Team."
      perms={{ create: 'users.manage', edit: 'users.manage', delete: 'users.manage' }}
      columns={columns}
      fields={FIELDS}
      searchPlaceholder="Name, Email Or Phone"
      filters={[
        { key: 'role', label: 'Role', options: idOptions(o.roles ?? []), allLabel: 'All Roles' },
        { key: 'team', label: 'Team', options: idOptions(o.teams), allLabel: 'All Teams' },
        { key: 'active', label: 'Status', options: [{ value: '1', label: 'Active' }, { value: '0', label: 'Inactive' }], allLabel: 'Active & Inactive' },
      ]}
      sorts={[['name', 'Name'], ['recent', 'Recently Signed In'], ['newest', 'Newest']]}
      canDelete={(u) => u.id !== me?.id}
      onChanged={refreshOptions}
      above={() => can('roles.manage') ? <div className="mb-3 flex justify-end"><ButtonLink to="/admin/roles" variant="quiet" size="sm">Roles & Permissions</ButtonLink></div> : null}
      emptyText="users"
    />
  );
}
