'use client';

import { RequireAuth } from '@/admin/auth';
import { BookingDetailPage as Screen } from '@/admin/pages/BookingsPage';

export default function Page() {
  return (
    <RequireAuth perm="bookings.view">
      <Screen />
    </RequireAuth>
  );
}
