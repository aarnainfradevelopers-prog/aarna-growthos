import type { ReactNode } from 'react';
import { PanelFrame } from '@/admin/next/PanelFrame';

export default function PanelLayout({ children }: { children: ReactNode }) {
  return <PanelFrame>{children}</PanelFrame>;
}
