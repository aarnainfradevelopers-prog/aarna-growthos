import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Page Not Found',
  robots: { index: false, follow: false },
};

/** Any address with no screen: a real 404 that points back to the CRM home. */
export default function NotFound() {
  return (
    <main className="app-bg grid min-h-[100svh] place-items-center px-4 py-10 font-ui text-ink">
      <div className="glass-strong w-full max-w-[26rem] rounded-panel p-6 text-center sm:p-8">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-brand-500 via-brand-600 to-brand-800 font-display text-lg font-semibold text-white shadow-cta" aria-hidden>
          404
        </span>
        <p className="mt-5 text-xs font-semibold tracking-[0.01em] text-brand-700">Page Not Found</p>
        <h1 className="mt-1 font-display text-xl font-semibold">This Page Doesn’t Exist</h1>
        <p className="mt-2 text-sm text-ink-muted">The Address May Be Old Or Mistyped. Everything Lives In The CRM Now.</p>
        <a
          href="/"
          className="mt-6 inline-flex h-10 items-center justify-center rounded-full bg-gradient-to-b from-brand-500 to-brand-600 px-5 text-sm font-medium text-white shadow-cta hover:from-brand-600 hover:to-brand-700"
        >
          Go To CRM Home
        </a>
      </div>
    </main>
  );
}
