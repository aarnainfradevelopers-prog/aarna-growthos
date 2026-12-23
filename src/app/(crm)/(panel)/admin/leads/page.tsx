'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/LeadsPage';

export default function Page() {
  return (
    <RequireAuth perm="leads.view">
      <Screen />
    </RequireAuth>
  );
}
