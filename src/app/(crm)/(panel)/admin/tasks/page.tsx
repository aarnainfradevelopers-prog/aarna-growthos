'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/TasksPage';

export default function Page() {
  return (
    <RequireAuth perm="tasks.view">
      <Screen />
    </RequireAuth>
  );
}
