import { cn } from '@/lib/cn';

export function Skeleton({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('relative block overflow-hidden rounded-plate bg-stone-200/60', className)}>
      <span className="absolute inset-0 -translate-x-full animate-shimmer bg-gradient-to-r from-transparent via-white/70 to-transparent" />
    </span>
  );
}

export function CardSkeleton() {
  return (
    <div className="glass overflow-hidden rounded-card" aria-hidden>
      <Skeleton className="aspect-[4/3] rounded-none" />
      <div className="space-y-3 p-5">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-10 w-full" />
      </div>
    </div>
  );
}

export function PageSkeleton() {
  return (
    <div className="py-6" role="status" aria-label="Loading Page">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="mt-5 h-12 w-2/3" />
      <Skeleton className="mt-4 h-5 w-1/2" />
      <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <CardSkeleton />
        <CardSkeleton />
        <CardSkeleton />
      </div>
    </div>
  );
}
