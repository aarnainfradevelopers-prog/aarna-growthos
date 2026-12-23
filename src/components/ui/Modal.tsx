import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m } from 'framer-motion';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useCompact } from './density';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  size?: 'md' | 'lg' | 'xl';
  /** Slide in from the right (admin side panels). */
  drawer?: boolean;
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([tabindex="-1"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// ------------------------------------------------------------------ background scroll lock
// Hiding the page scrollbar would make everything behind the dialog jump sideways by its width (and back on close).
// The page keeps its scrollbar space (`scrollbar-gutter: stable` in index.css); browsers without that get the same
// width as padding. A counter keeps nested dialogs (a confirm inside a form) from unlocking too early.
let locks = 0;
let saved: { overflow: string; padding: string } | null = null;
function lockScroll() {
  if (locks++ > 0) return;
  const root = document.documentElement;
  const gap = window.innerWidth - root.clientWidth;
  saved = { overflow: root.style.overflow, padding: root.style.paddingRight };
  if (gap > 0 && !CSS.supports('scrollbar-gutter: stable')) root.style.paddingRight = `${gap}px`;
  root.style.overflow = 'hidden';
}
function unlockScroll() {
  if (--locks > 0 || !saved) return;
  const root = document.documentElement;
  root.style.overflow = saved.overflow;
  root.style.paddingRight = saved.padding;
  saved = null;
}

/** Accessible dialog: focus trap, Escape to close, focus restore, background scroll lock. */
export function Modal({ open, onClose, title, description, children, size = 'md', drawer }: Props) {
  const titleId = useId();
  const descId = useId();
  const compact = useCompact();
  const panel = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    restore.current = document.activeElement as HTMLElement | null;
    lockScroll();
    // Focus after the panel has finished moving in. Focusing during the animation makes the browser scroll the moving
    // form (a visible jump), and on touch screens it opens the keyboard mid-animation — so phones focus the dialog
    // itself and the keyboard opens only when the user taps a field.
    const touch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    const t = setTimeout(() => {
      const first = touch ? null : panel.current?.querySelector<HTMLElement>('input:not([tabindex="-1"]):not([type="hidden"]),select,textarea');
      (first ?? panel.current)?.focus({ preventScroll: true });
    }, 240);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
      if (e.key === 'Tab' && panel.current) {
        const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', onKey);
      unlockScroll();
      restore.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <div className={cn('fixed inset-0 z-[70] flex', drawer ? 'justify-end' : 'items-end justify-center sm:items-center sm:p-6')}>
          <m.div className="dialog-scrim absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} onClick={onClose} aria-hidden />
          <m.div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? descId : undefined}
            tabIndex={-1}
            initial={drawer ? { x: '100%' } : { opacity: 0, y: 16 }}
            animate={drawer ? { x: 0 } : { opacity: 1, y: 0 }}
            exit={drawer ? { x: '100%' } : { opacity: 0, y: 10 }}
            transition={{ type: 'tween', duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
            className={cn(
              // Solid surface, no backdrop blur: a blurred layer that fades in is re-drawn mid-animation (the "blink").
              'dialog-panel relative flex max-h-[100dvh] w-full flex-col focus:outline-none',
              drawer ? 'h-full max-w-xl' : 'max-h-[92dvh] rounded-t-card sm:rounded-card',
              !drawer && { md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl' }[size],
            )}
          >
            <div className={cn('hairline flex items-start justify-between gap-4 border-b', compact ? 'px-4 py-3 sm:px-5' : 'px-5 py-4 sm:px-6')}>
              <div>
                <h2 id={titleId} className={cn('font-display font-semibold', compact ? 'text-lg' : 'text-step-1')}>
                  {title}
                </h2>
                {description && (
                  <p id={descId} className="mt-0.5 text-sm text-ink-muted">
                    {description}
                  </p>
                )}
              </div>
              <button type="button" onClick={onClose} className="-mr-2 rounded-full p-2 text-ink-muted hover:bg-stone-900/5 hover:text-ink" aria-label="Close Dialog">
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
            <div className={cn('overflow-y-auto overscroll-contain', compact ? 'px-4 py-4 sm:px-5' : 'px-5 py-5 sm:px-6')}>{children}</div>
          </m.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** Confirmation for destructive or irreversible actions. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
  busy,
  danger = true,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
  danger?: boolean;
}) {
  const compact = useCompact();
  return (
    <Modal open={open} onClose={onCancel} title={title}>
      <p className="text-ink-muted">{message}</p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={onCancel} className={cn('rounded-plate font-medium text-ink hover:bg-stone-900/5', compact ? 'h-9 px-4 text-sm' : 'h-11 px-5')}>
          Keep It
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className={cn('rounded-plate font-medium text-white disabled:opacity-60', compact ? 'h-9 px-4 text-sm' : 'h-11 px-5', danger ? 'bg-red-700 hover:bg-red-800' : 'bg-brand-600 hover:bg-brand-700')}
        >
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
