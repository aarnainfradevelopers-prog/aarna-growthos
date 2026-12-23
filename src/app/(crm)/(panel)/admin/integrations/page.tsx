'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/IntegrationsPage';

export default function Page() {
  return (
    <RequireAuth perm={['integrations.manage', 'leads.view_all', 'leads.merge']}>
      <Screen />
    </RequireAuth>
  );
}
