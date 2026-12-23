'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/AuditLogsPage';

export default function Page() {
  return (
    <RequireAuth perm="audit.view">
      <Screen />
    </RequireAuth>
  );
}
