'use client';

import { RequireAuth } from '@/admin/auth';
import { CustomerDetailPage as Screen } from '@/admin/pages/CustomersPage';

export default function Page() {
  return (
    <RequireAuth perm="customers.view">
      <Screen />
    </RequireAuth>
  );
}
