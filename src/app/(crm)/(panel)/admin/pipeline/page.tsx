'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/PipelinePage';

export default function Page() {
  return (
    <RequireAuth perm="leads.view">
      <Screen />
    </RequireAuth>
  );
}
