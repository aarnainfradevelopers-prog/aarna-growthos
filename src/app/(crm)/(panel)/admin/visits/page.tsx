'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/VisitsPage';

export default function Page() {
  return (
    <RequireAuth perm="visits.view">
      <Screen />
    </RequireAuth>
  );
}
