import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: path.dirname(fileURLToPath(import.meta.url)),
  // Native / optional server modules are loaded at run time, not bundled.
  serverExternalPackages: ['pg', 'nodemailer'],
  images: { unoptimized: true },
  // Type errors are caught by "npm run typecheck"; a shared host should never fail a deploy over a type annotation.
  typescript: { ignoreBuildErrors: true },
  eslint: { ignoreDuringBuilds: true },
  // Keep "next build" within the memory of a shared hosting plan; import only the icons and motion pieces in use.
  experimental: { webpackMemoryOptimizations: true, cpus: 1, workerThreads: false, optimizePackageImports: ['lucide-react', 'framer-motion'] },
  webpack(config) {
    // The server code uses Node-style "./file.js" imports for its TypeScript files.
    config.resolve.extensionAlias = { ...(config.resolve.extensionAlias ?? {}), '.js': ['.ts', '.tsx', '.js'] };
    return config;
  },
  async redirects() {
    return [{ source: '/admin/integration', destination: '/admin/integrations', permanent: false }];
  },
  async headers() {
    const common = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ];
    return [
      // CRM screens and static files (the API sets its own, stricter headers). The whole app is private: never indexed.
      { source: '/((?!api/).*)', headers: [...common, { key: 'X-Frame-Options', value: 'SAMEORIGIN' }, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }] },
      { source: '/', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      { source: '/admin/:path*', headers: [{ key: 'Cache-Control', value: 'no-store' }] },
      // Icons rarely change: let browsers reuse them for a day.
      { source: '/:icon(favicon.png|apple-touch-icon.png)', headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }] },
    ];
  },
};

export default nextConfig;
