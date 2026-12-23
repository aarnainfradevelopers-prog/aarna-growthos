import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Loader2, X } from 'lucide-react';
import { adminApi, qs } from '../api';
import { idOptions, useOptions } from './options';
import { toInputDate, toInputDateTime } from './labels';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { cn } from '@/lib/cn';
import { useCompact } from '@/components/ui/density';

export type Values = Record<string, any>;

export type FieldType =
  | 'text' | 'textarea' | 'number' | 'money' | 'date' | 'datetime' | 'month' | 'select' | 'lookup' | 'bool' | 'phone' | 'email' | 'color' | 'password'
  | 'user' | 'project' | 'stage' | 'source' | 'team' | 'role';

export interface FieldDef {
  name: string;
  label: string;
  type?: FieldType;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  /** select: the choices (or a function of the other values). */
  options?: { value: string; label: string }[] | ((v: Values) => { value: string; label: string }[]);
  /** lookup: the resource searched as you type (e.g. "leads", "properties"). */
  lookup?: string;
  /** lookup: extra filters from the other values (e.g. units of the chosen project). */
  lookupParams?: (v: Values) => Record<string, string | number | undefined>;
  /** Full row width in the two-column form. */
  wide?: boolean;
  show?: (v: Values, editing: boolean) => boolean;
  createOnly?: boolean;
  editOnly?: boolean;
  /** Value for a new record. */
  initial?: unknown | (() => unknown);
}

const ID_TYPES: FieldType[] = ['lookup', 'user', 'project', 'stage', 'source', 'team', 'role'];

/** Server row → form values (strings for inputs). */
export function toForm(fields: FieldDef[], row: Values | null): Values {
  const out: Values = {};
  for (const f of fields) {
    const t = f.type ?? 'text';
    const raw = row ? row[f.name] : typeof f.initial === 'function' ? (f.initial as () => unknown)() : f.initial;
    if (t === 'bool') out[f.name] = raw === undefined || raw === null ? false : !!raw;
    else if (raw === null || raw === undefined) out[f.name] = '';
    else if (t === 'date') out[f.name] = toInputDate(String(raw));
    else if (t === 'datetime') out[f.name] = toInputDateTime(String(raw));
    else if (t === 'month') out[f.name] = String(raw).slice(0, 7);
    else out[f.name] = String(raw);
  }
  return out;
}

function toApi(t: FieldType, v: unknown): unknown {
  if (t === 'bool') return !!v;
  if (v === '' || v === null || v === undefined) return null;
  if (ID_TYPES.includes(t) || t === 'number') return Number(v);
  if (t === 'money') return String(v).replace(/[₹,\s]/g, '');
  if (t === 'datetime') return String(v).replace('T', ' ');
  return v;
}

/**
 * Form values → request body. New records leave out empty fields (the server fills defaults);
 * edits send only the fields that changed, so the audit log shows real changes.
 */
export function toPayload(fields: FieldDef[], values: Values, initial: Values | null): Values {
  const out: Values = {};
  for (const f of fields) {
    const t = f.type ?? 'text';
    if (initial && f.createOnly) continue;
    if (!initial && f.editOnly) continue;
    const v = values[f.name];
    if (initial) {
      if (v === initial[f.name]) continue;
      out[f.name] = toApi(t, v);
    } else {
      if (t !== 'bool' && (v === '' || v === undefined || v === null)) continue;
      out[f.name] = toApi(t, v);
    }
  }
  return out;
}

/** Search-as-you-type select backed by /admin/{resource}/lookup. Value is the record id (string). */
export function LookupSelect({ label, resource, value, onChange, error, required, params, hint, placeholder = 'Type To Search…', hideLabel, className }: {
  label: string; resource: string; value: string; onChange: (id: string, item?: { id: number; label: string; sub: string | null }) => void;
  error?: string; required?: boolean; params?: Record<string, string | number | undefined>; hint?: string; placeholder?: string; hideLabel?: boolean; className?: string;
}) {
  const id = useId();
  const compact = useCompact();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<{ id: number; label: string; sub: string | null }[]>([]);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const paramKey = JSON.stringify(params ?? {});

  // Resolve the label of the current value.
  useEffect(() => {
    let live = true;
    if (!value) {
      setText('');
      return;
    }
    adminApi
      .get<{ options: { id: number; label: string; sub: string | null }[] }>(`/${resource}/lookup${qs({ id: value })}`)
      .then((r) => live && setText(r.options[0]?.label ?? `#${value}`))
      .catch(() => live && setText(`#${value}`));
    return () => {
      live = false;
    };
  }, [value, resource]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      adminApi
        .get<{ options: { id: number; label: string; sub: string | null }[] }>(`/${resource}/lookup${qs({ ...(params ?? {}), q: text })}`)
        .then((r) => {
          if (!live) return;
          setItems(r.options);
          setActive(0);
        })
        .catch(() => live && setItems([]))
        .finally(() => live && setBusy(false));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, text, resource, paramKey]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const pick = (it: { id: number; label: string; sub: string | null }) => {
    onChange(String(it.id), it);
    setText(it.label);
    setOpen(false);
  };

  return (
    <div ref={box} className={cn('relative min-w-0', className)}>
      <label htmlFor={id} className={cn('block font-medium text-ink', compact ? 'mb-1 text-[0.8rem]' : 'mb-1.5 text-sm', hideLabel && 'sr-only')}>
        {label}
        {required && <span className="text-brand-600" aria-hidden> *</span>}
      </label>
      <div className="relative">
        <input
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-err` : undefined}
          autoComplete="off"
          value={text}
          placeholder={placeholder}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            if (!e.target.value && value) onChange('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
              setActive((a) => Math.min(a + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter' && open && items[active]) {
              e.preventDefault();
              pick(items[active]);
            } else if (e.key === 'Escape') setOpen(false);
          }}
          className={cn(
            'block w-full rounded-plate border bg-white/85 pr-14 text-ink shadow-[inset_0_1px_1px_rgba(15,23,42,.03)] placeholder:text-ink-soft/80 focus:border-brand-500 focus:bg-white focus:outline-none focus:ring-[3px] focus:ring-brand-500/15',
            compact ? 'px-3 py-[0.45rem] text-sm' : 'px-3.5 py-2.5',
            error ? 'border-red-500' : 'border-stone-300/70',
          )}
        />
        <span className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5 text-ink-soft">
          {busy && open ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          {value ? (
            <button type="button" className="rounded p-0.5 hover:text-ink" aria-label={`Clear ${label}`} onClick={() => { onChange(''); setText(''); }}>
              <X className="h-4 w-4" aria-hidden />
            </button>
          ) : (
            <ChevronDown className="h-4 w-4" aria-hidden />
          )}
        </span>
      </div>
      {open && (
        <ul id={`${id}-list`} role="listbox" className="glass-strong absolute z-[80] mt-1 max-h-64 w-full overflow-y-auto rounded-plate !bg-white/95 py-1 text-sm shadow-raise">
          {items.length === 0 && !busy && <li className="px-3 py-2 text-ink-muted">No Matches</li>}
          {items.map((it, i) => (
            <li key={it.id} role="option" aria-selected={i === active}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(it)} onMouseEnter={() => setActive(i)} className={cn('flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left', i === active && 'bg-brand-50')}>
                <span className="truncate text-ink">{it.label}</span>
                {it.sub && <span className="shrink-0 truncate text-xs text-ink-soft">{it.sub}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {hint && !error && <p className="mt-1 text-xs text-ink-soft">{hint}</p>}
      {error && <p id={`${id}-err`} className="mt-1 text-xs font-medium text-red-700">{error}</p>}
    </div>
  );
}

/** Renders a form's fields in a responsive two-column grid. */
export function FormFields({ fields, values, set, errors, editing }: { fields: FieldDef[]; values: Values; set: (name: string, v: unknown) => void; errors: Record<string, string>; editing: boolean }) {
  const o = useOptions();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields
        .filter((f) => !(editing && f.createOnly) && !(!editing && f.editOnly) && (!f.show || f.show(values, editing)))
        .map((f) => {
          const t = f.type ?? 'text';
          const common = { label: f.label, required: f.required, error: errors[f.name], hint: f.hint, className: f.wide || t === 'textarea' ? 'sm:col-span-2' : undefined };
          const v = values[f.name] ?? '';
          const onText = (e: { target: { value: string } }) => set(f.name, e.target.value);
          const idSelect = (list: { id: number; name: string }[], placeholder = 'Not Set') => <Select key={f.name} {...common} value={v} onChange={onText} options={idOptions(list)} placeholder={placeholder} />;
          switch (t) {
            case 'textarea':
              return <Textarea key={f.name} {...common} value={v} onChange={onText} rows={3} placeholder={f.placeholder} />;
            case 'select':
              return <Select key={f.name} {...common} value={v} onChange={onText} options={(typeof f.options === 'function' ? f.options(values) : f.options) ?? []} placeholder={f.required ? (v ? undefined : 'Choose…') : 'Not Set'} />;
            case 'bool':
              return (
                <label key={f.name} className={cn('flex items-center gap-2 self-end py-2 text-sm', common.className)}>
                  <input type="checkbox" checked={!!values[f.name]} onChange={(e) => set(f.name, e.target.checked)} className="h-4 w-4 rounded border-stone-300 text-brand-600 focus:ring-brand-500" />
                  {f.label}
                </label>
              );
            case 'user':
              return idSelect(o.users, 'Unassigned');
            case 'project':
              return idSelect(o.projects, f.required ? 'Choose A Project' : 'Not Set');
            case 'stage':
              return idSelect(o.stages);
            case 'source':
              return idSelect(o.sources);
            case 'team':
              return idSelect(o.teams, 'No Team');
            case 'role':
              return idSelect(o.roles ?? [], 'Choose A Role');
            case 'lookup':
              return <LookupSelect key={f.name} {...common} resource={f.lookup!} value={v} onChange={(id) => set(f.name, id)} params={f.lookupParams?.(values)} />;
            case 'money':
              return <Input key={f.name} {...common} inputMode="decimal" value={v} onChange={onText} placeholder={f.placeholder ?? '₹'} />;
            case 'number':
              return <Input key={f.name} {...common} type="number" inputMode="numeric" value={v} onChange={onText} placeholder={f.placeholder} />;
            case 'date':
              return <Input key={f.name} {...common} type="date" value={v} onChange={onText} />;
            case 'datetime':
              return <Input key={f.name} {...common} type="datetime-local" value={v} onChange={onText} />;
            case 'month':
              return <Input key={f.name} {...common} type="month" value={v} onChange={onText} />;
            case 'color':
              return (
                <div key={f.name} className={cn('flex items-end gap-2', common.className)}>
                  <Input {...common} className="flex-1" value={v} onChange={onText} placeholder="#962626" />
                  <input type="color" aria-label={`${f.label} Picker`} value={/^#[0-9a-f]{6}$/i.test(v) ? v : '#962626'} onChange={onText} className="mb-0.5 h-9 w-10 cursor-pointer rounded-plate border border-stone-300/70 bg-white p-1" />
                </div>
              );
            case 'password':
              return <Input key={f.name} {...common} type="password" autoComplete="new-password" value={v} onChange={onText} placeholder={f.placeholder} />;
            case 'phone':
              return <Input key={f.name} {...common} type="tel" inputMode="tel" value={v} onChange={onText} placeholder={f.placeholder ?? '98765 43210'} />;
            case 'email':
              return <Input key={f.name} {...common} type="email" value={v} onChange={onText} placeholder={f.placeholder} />;
            default:
              return <Input key={f.name} {...common} value={v} onChange={onText} placeholder={f.placeholder} />;
          }
        })}
    </div>
  );
}

/** Option list for user filters: me, unassigned, then everyone. */
export function useUserFilterOptions(withNone = true) {
  const o = useOptions();
  return [{ value: 'me', label: 'Assigned To Me' }, ...(withNone ? [{ value: 'none', label: 'Unassigned' }] : []), ...idOptions(o.users)];
}
