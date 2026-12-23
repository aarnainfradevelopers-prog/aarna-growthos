'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/LeavePage';

export default function Page() {
  return (
    <RequireAuth perm={['leave.view_all', 'leave.approve']}>
      <Screen />
    </RequireAuth>
  );
}
