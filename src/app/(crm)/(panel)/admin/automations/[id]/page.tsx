'use client';

import { RequireAuth } from '@/admin/auth';
import { AutomationDetailPage as Screen } from '@/admin/pages/AutomationsPage';

export default function Page() {
  return (
    <RequireAuth perm="campaigns.view">
      <Screen />
    </RequireAuth>
  );
}
