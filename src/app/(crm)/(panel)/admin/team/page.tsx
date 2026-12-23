'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/TeamPage';

export default function Page() {
  return (
    <RequireAuth perm="teams.view">
      <Screen />
    </RequireAuth>
  );
}
