'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/QuotationsPage';

export default function Page() {
  return (
    <RequireAuth perm="quotations.view">
      <Screen />
    </RequireAuth>
  );
}
