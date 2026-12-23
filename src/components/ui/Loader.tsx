import { cn } from '@/lib/cn';

/**
 * Branded loading indicators, drawn with CSS only (no images, no extra JavaScript):
 *   <Spinner />     maroon → gold ring, for buttons, panels and inline waits
 *   <PageLoader />  centred spinner with a label, for a module that is still loading
 *   <AppSplash />   full-screen brand mark, shown while the session is checked on first load
 */
export function Spinner({ className, label }: { className?: string; label?: string }) {
  return <span className={cn('brand-spinner h-5 w-5', className)} role={label ? 'status' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

export function PageLoader({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div className={cn('grid min-h-[45vh] place-items-center', className)} role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-3 text-sm text-ink-muted">
        <Spinner className="h-9 w-9" />
        <span>{label}</span>
      </div>
    </div>
  );
}

export function AppSplash({ label = 'Loading Your Workspace…' }: { label?: string }) {
  return (
    <div className="app-bg fixed inset-0 z-[80] grid place-items-center font-ui" role="status" aria-live="polite">
      <div className="splash-in flex flex-col items-center">
        <span className="relative grid h-[4.5rem] w-[4.5rem] place-items-center">
          <span className="brand-spinner absolute inset-0 h-full w-full" aria-hidden />
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-brand-500 via-brand-600 to-brand-800 text-white shadow-cta" aria-hidden>
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" />
              <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
              <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
              <path d="M10 6h4M10 10h4M10 14h4M10 18h4" />
            </svg>
          </span>
        </span>
        <p className="mt-5 font-display text-base font-semibold tracking-tight text-ink">Aarna CRM</p>
        <p className="mt-1 text-[0.8rem] text-ink-soft">{label}</p>
      </div>
    </div>
  );
}
