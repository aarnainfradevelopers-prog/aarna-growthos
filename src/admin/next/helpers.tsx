'use client';

import { Link, Navigate } from '@/lib/router';
import { PageHeader } from '../ui/kit';

/** /admin itself has no screen of its own: every role starts on the dashboard. */
export function AdminHome() {
  return <Navigate to="/admin/dashboard" replace />;
}

export function AdminNotFound() {
  return (
    <PageHeader
      title="Page Not Found"
      description="This CRM Page Doesn’t Exist. Use The Menu, Or Go Back To The Dashboard."
      actions={<Link to="/admin/dashboard" className="text-sm font-medium text-brand-700 hover:underline">Dashboard</Link>}
    />
  );
}
