'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/EmployeesPage';

export default function Page() {
  return (
    <RequireAuth perm="employees.view">
      <Screen />
    </RequireAuth>
  );
}
