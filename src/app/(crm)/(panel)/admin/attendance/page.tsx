'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/AttendancePage';

export default function Page() {
  return (
    <RequireAuth perm="attendance.view_all">
      <Screen />
    </RequireAuth>
  );
}
