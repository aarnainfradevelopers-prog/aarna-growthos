'use client';

import { RequireAuth } from '@/admin/auth';
import { PartnerDetailPage as Screen } from '@/admin/pages/PartnersPage';

export default function Page() {
  return (
    <RequireAuth perm="partners.view">
      <Screen />
    </RequireAuth>
  );
}
