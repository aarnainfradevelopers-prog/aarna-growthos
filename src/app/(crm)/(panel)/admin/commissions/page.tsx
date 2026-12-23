'use client';

import { RequireAuth } from '@/admin/auth';
import { CommissionsPage as Screen } from '@/admin/pages/PartnersPage';

export default function Page() {
  return (
    <RequireAuth perm="commissions.view">
      <Screen />
    </RequireAuth>
  );
}
