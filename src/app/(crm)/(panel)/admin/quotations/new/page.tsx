'use client';

import { RequireAuth } from '@/admin/auth';
import { QuotationEditorPage as Screen } from '@/admin/pages/QuotationsPage';

export default function Page() {
  return (
    <RequireAuth perm="quotations.create">
      <Screen />
    </RequireAuth>
  );
}
