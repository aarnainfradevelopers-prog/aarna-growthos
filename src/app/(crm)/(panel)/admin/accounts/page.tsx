'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/AccountsPage';

export default function Page() {
  return (
    <RequireAuth perm="accounts.view">
      <Screen />
    </RequireAuth>
  );
}
