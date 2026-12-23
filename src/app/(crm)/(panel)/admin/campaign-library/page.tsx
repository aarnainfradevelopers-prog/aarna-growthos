'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/CampaignLibraryPage';

export default function Page() {
  return (
    <RequireAuth perm="campaigns.view">
      <Screen />
    </RequireAuth>
  );
}
