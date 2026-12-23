'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/AvailabilityPage';

export default function Page() {
  return (
    <RequireAuth perm="properties.view">
      <Screen />
    </RequireAuth>
  );
}
