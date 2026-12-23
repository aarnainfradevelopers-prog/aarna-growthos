'use client';

import { RequireAuth } from '@/admin/auth';
import Screen from '@/admin/pages/VisitImagesPage';

export default function Page() {
  return (
    <RequireAuth perm={['visit_photos.upload', 'visit_photos.view_all', 'visit_photos.manage']}>
      <Screen />
    </RequireAuth>
  );
}
