'use client';

import { RequireAuth } from '@/admin/auth';
import { WhatsAppCampaignsPage as Screen } from '@/admin/pages/CampaignsPage';

export default function Page() {
  return (
    <RequireAuth perm="campaigns.view">
      <Screen />
    </RequireAuth>
  );
}
