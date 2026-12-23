'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/BookingsPage';

export default function Page() {
  return (
    <RequireAuth perm="bookings.view">
      <Screen />
    </RequireAuth>
  );
}
