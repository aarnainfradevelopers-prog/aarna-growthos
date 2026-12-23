'use client';

import { RequireAuth } from '@/admin/auth';
import { EmployeeDetailPage as Screen } from '@/admin/pages/EmployeesPage';

export default function Page() {
  return (
    <RequireAuth perm="employees.view">
      <Screen />
    </RequireAuth>
  );
}
