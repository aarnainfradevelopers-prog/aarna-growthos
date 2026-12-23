'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/UsersPage';

export default function Page() {
  return (
    <RequireAuth perm="users.view">
      <Screen />
    </RequireAuth>
  );
}
