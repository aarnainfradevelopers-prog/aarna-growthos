'use client';

import { RequireAuth } from '@/admin/auth';
import { PartnerReferralsPage as Screen } from '@/admin/pages/PartnersPage';

export default function Page() {
  return (
    <RequireAuth perm="leads.view">
      <Screen />
    </RequireAuth>
  );
}
