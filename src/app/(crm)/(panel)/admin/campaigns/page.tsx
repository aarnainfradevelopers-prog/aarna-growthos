'use client';

import { Navigate } from '@/lib/router';

export default function Page() {
  return <Navigate to="/admin/campaigns/email" replace />;
}
