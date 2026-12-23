import type { ReactNode } from 'react';
import { AlertTriangle, Inbox, RotateCw } from 'lucide-react';
import { cn } from '@/lib/cn';

export function ErrorState({ title = 'This Section Could Not Load', message, onRetry, className }: { title?: string; message: string; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn('glass mx-auto max-w-md rounded-card p-6 text-center', className)}>
      <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-red-50 text-red-600 ring-1 ring-red-100"><AlertTriangle className="h-5 w-5" aria-hidden /></span>
      <h2 className="mt-3 font-display text-lg font-semibold">{title}</h2>
      <p className="mt-1.5 text-sm text-ink-muted">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="mt-5 inline-flex h-9 items-center gap-2 rounded-plate bg-gradient-to-b from-brand-500 to-brand-600 px-4 text-sm font-medium text-white shadow-cta hover:from-brand-600 hover:to-brand-700">
          <RotateCw className="h-4 w-4" aria-hidden /> Try Again
        </button>
      )}
    </div>
  );
}

export function EmptyState({ title, message, action, icon, className }: { title: string; message?: string; action?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div className={cn('mx-auto max-w-md px-4 py-10 text-center', className)}>
      <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-brand-50 to-amber-50 text-brand-600 ring-1 ring-brand-100">{icon ?? <Inbox className="h-6 w-6" aria-hidden />}</span>
      <h3 className="mt-4 font-display text-base font-semibold">{title}</h3>
      {message && <p className="mt-1.5 text-sm text-ink-muted">{message}</p>}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}
