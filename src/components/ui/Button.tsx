import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from '@/lib/router';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useCompact } from './density';

type Variant = 'primary' | 'accent' | 'outline' | 'outlineLight' | 'ghost' | 'danger' | 'quiet';
type Size = 'sm' | 'md' | 'lg';

const base =
  'items-center justify-center gap-2 whitespace-nowrap rounded-plate font-ui font-medium transition-[background-color,box-shadow,transform,color] duration-200 active:translate-y-0 disabled:pointer-events-none disabled:opacity-55 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';
const variants: Record<Variant, string> = {
  primary: 'bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-cta hover:-translate-y-px hover:from-brand-600 hover:to-brand-700 focus-visible:outline-brand-600',
  accent: 'bg-gradient-to-b from-gold-soft to-gold text-brand-900 shadow-[0_8px_18px_-10px_rgba(185,134,26,.6)] hover:-translate-y-px focus-visible:outline-gold-deep',
  outline: 'border border-stone-300/70 bg-white/70 text-ink hover:border-brand-300 hover:bg-white hover:text-brand-700 focus-visible:outline-brand-600',
  outlineLight: 'bg-white/10 text-white ring-1 ring-inset ring-white/45 hover:bg-white/20 focus-visible:outline-white',
  ghost: 'text-ink-muted hover:bg-white/70 hover:text-ink focus-visible:outline-brand-600',
  danger: 'bg-gradient-to-b from-red-500 to-red-600 text-white shadow-[0_8px_18px_-10px_rgba(220,38,38,.6)] hover:from-red-600 hover:to-red-700 focus-visible:outline-red-600',
  quiet: 'bg-white/60 text-ink ring-1 ring-inset ring-stone-300/50 hover:bg-white focus-visible:outline-brand-600',
};
const sizes: Record<Size, string> = {
  sm: 'h-9 px-3 text-sm',
  md: 'h-10 px-4 text-[0.9rem]',
  lg: 'h-11 px-5 text-[0.95rem] sm:px-6',
};
/** Admin (compact density): same variants, shorter controls. */
const compactSizes: Record<Size, string> = {
  sm: 'h-8 px-2.5 text-[0.8rem]',
  md: 'h-9 px-3.5 text-sm',
  lg: 'h-10 px-4 text-sm',
};

/** Display mode comes from `extra` when it sets one (e.g. "hidden sm:inline-flex"), so classes never fight over it. */
const DISPLAY = /(^|\s)(hidden|flex|inline-flex|block|grid)(\s|$)/;
export function buttonClass(variant: Variant = 'primary', size: Size = 'md', extra?: string, compact = false) {
  return cn(DISPLAY.test(extra ?? '') ? '' : 'inline-flex', base, variants[variant], (compact ? compactSizes : sizes)[size], extra);
}

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, Props>(function Button(
  { variant = 'primary', size = 'md', loading, icon, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  const compact = useCompact();
  return (
    <button ref={ref} type={type} className={buttonClass(variant, size, className, compact)} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

interface LinkProps {
  to: string;
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
  external?: boolean;
  ariaLabel?: string;
}

/** Internal routes use <Link>; tel:, mailto: and https: use a plain anchor. */
export function ButtonLink({ to, variant = 'primary', size = 'md', icon, className, children, external, ariaLabel }: LinkProps) {
  const cls = buttonClass(variant, size, className, useCompact());
  if (/^(https?:|tel:|mailto:)/.test(to)) {
    return (
      <a href={to} className={cls} aria-label={ariaLabel} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
        {icon}
        {children}
      </a>
    );
  }
  return (
    <Link to={to} className={cls} aria-label={ariaLabel}>
      {icon}
      {children}
    </Link>
  );
}
