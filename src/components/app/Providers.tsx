'use client';

import { Suspense, type ReactNode } from 'react';
import { LazyMotion, MotionConfig, domAnimation } from 'framer-motion';
import { RouteProgress } from './RouteProgress';

/** App-wide client providers. domAnimation keeps framer-motion small; reducedMotion respects the OS setting. */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">
        <Suspense fallback={null}>
          <RouteProgress />
        </Suspense>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
