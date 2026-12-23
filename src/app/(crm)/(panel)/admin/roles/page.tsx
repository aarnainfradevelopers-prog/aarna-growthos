'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/RolesPage';

export default function Page() {
  return (
    <RequireAuth perm="roles.manage">
      <Screen />
    </RequireAuth>
  );
}
