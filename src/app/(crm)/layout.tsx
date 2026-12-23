import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AdminRoot } from '@/admin/next/AdminRoot';

export const metadata: Metadata = {
  title: { absolute: 'Aarna CRM — Real Estate Sales CRM' },
  robots: { index: false, follow: false },
};

/** Session and toasts for every CRM screen: the home page, the modules and the sign-in page. */
export default function CrmLayout({ children }: { children: ReactNode }) {
  return <AdminRoot>{children}</AdminRoot>;
}
