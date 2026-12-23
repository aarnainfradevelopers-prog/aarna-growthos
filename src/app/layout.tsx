import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@/index.css';
import { Providers } from '@/components/app/Providers';

// Every screen reads live data (sessions, leads, settings): render per request, never at build time.
export const dynamic = 'force-dynamic';

// The CRM is a private, signed-in application: nothing here is meant for search engines.
export const metadata: Metadata = {
  title: { default: 'Aarna CRM', template: '%s | Aarna CRM' },
  robots: { index: false, follow: false },
  icons: { icon: '/favicon.png', apple: '/apple-touch-icon.png' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#800000',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
