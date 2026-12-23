'use client';

import type { ReactNode } from 'react';
import { RequireAuth } from '../auth';
import { AdminLayout } from '../ui/AdminLayout';

/** Signed-in frame (sidebar + header) around every admin module; the login page is outside it. */
export function PanelFrame({ children }: { children: ReactNode }) {
  return (
    <RequireAuth>
      <AdminLayout>{children}</AdminLayout>
    </RequireAuth>
  );
}
