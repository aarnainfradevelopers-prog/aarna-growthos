import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';
import { useCompact } from './density';

const controlBase =
  'block w-full rounded-plate border bg-white/95 font-ui text-ink shadow-[inset_0_1px_1px_rgba(15,23,42,.03)] placeholder:text-ink-soft/80 transition-[border-color,box-shadow,background-color] hover:border-stone-400/60 focus:border-brand-500 focus:bg-white focus:outline-none disabled:bg-stone-100/70 disabled:text-ink-muted';
const controlSize = { comfortable: 'px-3.5 py-2.5 text-[0.95rem] focus:ring-4 focus:ring-brand-500/15', compact: 'px-3 py-[0.45rem] text-sm focus:ring-[3px] focus:ring-brand-500/15' };
function useControl() {
  return cn(controlBase, controlSize[useCompact() ? 'compact' : 'comfortable']);
}

interface Wrap {
  label: string;
  error?: string | null;
  hint?: string;
  required?: boolean;
  className?: string;
  hideLabel?: boolean;
}

function Shell({ id, label, error, hint, required, className, hideLabel, children }: Wrap & { id: string; children: ReactNode }) {
  const compact = useCompact();
  return (
    <div className={cn('min-w-0', className)}>
      <label htmlFor={id} className={cn('block font-ui font-medium text-ink', compact ? 'mb-1 text-[0.8rem]' : 'mb-1.5 text-sm', hideLabel && 'sr-only')}>
        {label}
        {required && <span className="text-brand-600" aria-hidden> *</span>}
        {required && <span className="sr-only"> (Required)</span>}
      </label>
      {children}
      {hint && !error && <p id={`${id}-hint`} className={cn('mt-1 text-ink-soft', compact ? 'text-xs' : 'text-step--1')}>{hint}</p>}
      {error && (
        <p id={`${id}-error`} className={cn('mt-1 font-medium text-red-700', compact ? 'text-xs' : 'text-step--1')}>
          {error}
        </p>
      )}
    </div>
  );
}

function aria(id: string, error?: string | null, hint?: string) {
  return {
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : hint ? `${id}-hint` : undefined,
  };
}

type InputProps = Wrap & Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> & { inputClassName?: string };

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ label, error, hint, required, className, hideLabel, inputClassName, id, ...rest }, ref) {
  const auto = useId();
  const control = useControl();
  const fid = id ?? auto;
  return (
    <Shell id={fid} label={label} error={error} hint={hint} required={required} className={className} hideLabel={hideLabel}>
      <input ref={ref} id={fid} required={required} className={cn(control, error ? 'border-red-500' : 'border-stone-300/70', inputClassName)} {...aria(fid, error, hint)} {...rest} />
    </Shell>
  );
});

type SelectProps = Wrap & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'className'> & { options: { value: string; label: string }[]; placeholder?: string };

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ label, error, hint, required, className, hideLabel, options, placeholder, id, ...rest }, ref) {
  const auto = useId();
  const control = useControl();
  const fid = id ?? auto;
  return (
    <Shell id={fid} label={label} error={error} hint={hint} required={required} className={className} hideLabel={hideLabel}>
      <select ref={ref} id={fid} required={required} className={cn(control, 'pr-9', error ? 'border-red-500' : 'border-stone-300/70')} {...aria(fid, error, hint)} {...rest}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Shell>
  );
});

type TextareaProps = Wrap & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'>;

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ label, error, hint, required, className, hideLabel, id, rows = 4, ...rest }, ref) {
  const auto = useId();
  const control = useControl();
  const fid = id ?? auto;
  return (
    <Shell id={fid} label={label} error={error} hint={hint} required={required} className={className} hideLabel={hideLabel}>
      <textarea ref={ref} id={fid} rows={rows} required={required} className={cn(control, 'resize-y', error ? 'border-red-500' : 'border-stone-300/70')} {...aria(fid, error, hint)} {...rest} />
    </Shell>
  );
});
