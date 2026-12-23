'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/PayrollPage';

export default function Page() {
  return (
    <RequireAuth perm="payroll.view">
      <Screen />
    </RequireAuth>
  );
}
