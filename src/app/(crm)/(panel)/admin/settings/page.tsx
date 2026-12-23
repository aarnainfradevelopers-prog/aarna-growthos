'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/SettingsPage';

export default function Page() {
  return (
    <RequireAuth perm={['settings.manage', 'pipeline.manage', 'hr.settings']}>
      <Screen />
    </RequireAuth>
  );
}
