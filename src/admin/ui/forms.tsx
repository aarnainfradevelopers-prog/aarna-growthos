import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/context/ToastContext';
import type { ApiError } from '@/lib/api';

/** Save handler for dialogs: shows field errors under the inputs and a toast for the outcome. */
export function useSave() {
  const toast = useToast();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const save = async (fn: () => Promise<unknown>, success: string): Promise<boolean> => {
    setBusy(true);
    setErrors({});
    try {
      await fn();
      toast(success);
      return true;
    } catch (e) {
      const err = e as ApiError;
      setErrors(err.fields ?? {});
      toast(err.message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { errors, busy, save };
}

/** Cancel / submit row used at the bottom of every dialog form. */
export function DialogActions({ onCancel, busy, label, extra }: { onCancel: () => void; busy: boolean; label: string; extra?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
      {extra && <div className="mr-auto">{extra}</div>}
      <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      <Button type="submit" loading={busy}>{label}</Button>
    </div>
  );
}

/** Segmented control for switching views inside a tab (smaller than ModuleTabs). */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="glass-input inline-flex rounded-plate p-0.5">
      {options.map(([k, text]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)}
          className={value === k ? 'rounded-[8px] bg-white px-2.5 py-1 text-[0.8rem] font-semibold text-brand-700 shadow-sm ring-1 ring-brand-100' : 'rounded-plate px-2.5 py-1 text-[0.8rem] text-ink-muted hover:text-ink'}>
          {text}
        </button>
      ))}
    </div>
  );
}

export const today = () => {
  const d = new Date(Date.now() + 5.5 * 3600e3); // IST
  return d.toISOString().slice(0, 10);
};
