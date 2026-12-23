'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/PayslipsPage';

export default function Page() {
  return (
    <RequireAuth perm={['payroll.view', 'hr.reports']}>
      <Screen />
    </RequireAuth>
  );
}
