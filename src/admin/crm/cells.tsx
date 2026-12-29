import type { ReactNode } from 'react';
import { MessageCircle, Phone } from 'lucide-react';
import { Link } from '@/lib/router';
import { displayPhone, formatDate, formatDateTime, inr, telHref, whatsappHref } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Pill } from '../ui/kit';
import { label } from './labels';

/** Primary cell: bold name (linked when there is a detail page) with a muted second line. */
export function Main({ title, sub, to }: { title: ReactNode; sub?: ReactNode; to?: string }) {
  return (
    <div className="min-w-0">
      {to ? (
        <Link to={to} className="block truncate font-medium text-ink hover:text-brand-700 hover:underline">
          {title}
        </Link>
      ) : (
        <span className="block truncate font-medium text-ink">{title}</span>
      )}
      {sub ? <p className="truncate text-xs text-ink-soft">{sub}</p> : null}
    </div>
  );
}

export const Money = ({ v, compact }: { v: number | null | undefined; compact?: boolean }) => <span className="whitespace-nowrap tabular-nums">{v === null || v === undefined ? '—' : inr(v, compact)}</span>;
export const DateCell = ({ v }: { v: string | null | undefined }) => <span className="whitespace-nowrap">{formatDate(v)}</span>;
export const DateTimeCell = ({ v, overdue }: { v: string | null | undefined; overdue?: boolean }) => <span className={cn('whitespace-nowrap', overdue && 'font-medium text-red-700')}>{formatDateTime(v)}</span>;
export const Muted = ({ children }: { children: ReactNode }) => <span className="text-ink-muted">{children || '—'}</span>;

export function Status({ value }: { value: string | null | undefined }) {
  return <Pill value={value} label={label(value)} />;
}

export function StageBadge({ name, color, kind }: { name: string; color?: string | null; kind?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white/80 px-2 py-0.5 text-[0.72rem] font-medium ring-1 ring-inset ring-stone-200', kind === 'lost' && 'text-ink-muted')}>
      <span className="h-2 w-2 rounded-full" style={{ background: color || '#962626' }} aria-hidden />
      {name}
    </span>
  );
}

/** Phone number with call and WhatsApp shortcuts. */
export function PhoneCell({ phone }: { phone: string | null | undefined }) {
  if (!phone) return <span className="text-ink-soft">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <a href={telHref(phone)} className="tabular-nums text-ink hover:text-brand-700" aria-label={`Call ${displayPhone(phone)}`}>
        {displayPhone(phone)}
      </a>
      <a href={telHref(phone)} className="grid h-6 w-6 place-items-center rounded-full text-ink-soft hover:bg-white hover:text-brand-700" aria-hidden tabIndex={-1}>
        <Phone className="h-3.5 w-3.5" />
      </a>
      <a href={whatsappHref(phone)} target="_blank" rel="noopener noreferrer" className="grid h-6 w-6 place-items-center rounded-full text-ink-soft hover:bg-white hover:text-emerald-700" aria-label={`WhatsApp ${displayPhone(phone)}`}>
        <MessageCircle className="h-3.5 w-3.5" aria-hidden />
      </a>
    </span>
  );
}

/** Key / value list for detail pages. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs text-ink-soft">{k}</dt>
          <dd className="mt-0.5 break-words text-ink">{v === null || v === undefined || v === '' ? <span className="text-ink-soft">—</span> : v}</dd>
        </div>
      ))}
    </dl>
  );
}

export const budget = (min: number | null, max: number | null) =>
  min === null && max === null ? null : min !== null && max !== null ? `${inr(min, true)} – ${inr(max, true)}` : inr((max ?? min) as number, true);
