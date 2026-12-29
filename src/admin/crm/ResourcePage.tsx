import { useCallback, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUpDown, Pencil, Plus, Trash2 } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, type Paged } from '../useAdmin';
import { DataTable, ExportButtons, FilterSelect, NoResults, PageHeader, Pagination, RangePicker, SearchBox, type Column, type RangeValue } from '../ui/kit';
import { DialogActions, useSave } from '../ui/forms';
import { FormFields, toForm, toPayload, type FieldDef, type Values } from './fields';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog, Modal } from '@/components/ui/Modal';
import { useSearchParams } from '@/lib/router';
import { useToast } from '@/context/ToastContext';
import type { ApiError } from '@/lib/api';

export interface FilterDef {
  key: string;
  label: string;
  options: { value: string; label: string }[];
  allLabel?: string;
}

type Perm = string | null | undefined;

export interface ResourceConfig<T extends { id: number }> {
  /** API path under /api/admin (e.g. "leads", "pricing-items"). */
  resource: string;
  title: string;
  description?: string;
  /** "lead", "site visit" — used in buttons and messages. */
  singular: string;
  perms: { create?: Perm; edit?: Perm; delete?: Perm; export?: Perm };
  columns: Column<T>[];
  fields: FieldDef[];
  filters?: FilterDef[];
  /** Adds a date-range filter (the resource's "range" filter on the server). */
  range?: { label: string };
  sorts?: [string, string][];
  searchPlaceholder?: string;
  /** Always-applied filters (e.g. a tab showing only one status). */
  fixed?: Record<string, string>;
  rowActions?: (row: T, reload: () => void) => ReactNode;
  canEdit?: (row: T) => boolean;
  canDelete?: (row: T) => boolean;
  /** Values for a new record, merged over the field defaults (e.g. from ?project=). */
  newValues?: () => Values;
  formSize?: 'md' | 'lg' | 'xl';
  /** Rendered between the filters and the table (summary tiles, bulk bars…). */
  above?: (ctx: { reload: () => void; params: Record<string, string> }) => ReactNode;
  /** Replaces the page header (when the list sits inside a tabbed module). */
  embedded?: boolean;
  /** Called after any create, update or delete. */
  onChanged?: () => void;
  emptyText?: string;
  /** Row selection with a bulk-action bar (e.g. assign many leads at once). */
  bulk?: (ids: number[], done: () => void) => ReactNode;
  /** Replace the built-in dialogs (e.g. quotations open a full-page editor). */
  onCreate?: () => void;
  onEdit?: (row: T) => void;
}

const PAGE_KEYS = ['q', 'page', 'sort', 'range', 'from', 'to'];

/** Generic module screen: search, filters, sorting, pagination, export, and create / edit / delete dialogs. */
export function ResourcePage<T extends { id: number }>(cfg: ResourceConfig<T>) {
  const { can } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const allowed = (p: Perm) => p === null || (!!p && can(p));
  const get = (k: string) => params.get(k) ?? '';
  const update = useCallback(
    (patch: Record<string, string>, resetPage = true) => {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
        if (resetPage && !('page' in patch)) next.delete('page');
        next.delete('add');
        return next;
      }, { replace: true });
    },
    [setParams],
  );

  const filterKeys = (cfg.filters ?? []).map((f) => f.key);
  const query: Record<string, string> = { ...(cfg.fixed ?? {}) };
  for (const k of [...PAGE_KEYS, ...filterKeys]) if (get(k)) query[k] = get(k);
  if (cfg.range && !query.range) query.range = 'all';
  const path = `/${cfg.resource}${qs(query)}`;
  const { data, error, loading, reload } = useAdminQuery<Paged<T>>(path);

  const [editing, setEditing] = useState<T | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<T | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const addOpen = creating || (get('add') === '1' && !cfg.onCreate);

  const changed = () => {
    reload();
    cfg.onChanged?.();
  };

  const remove = async () => {
    if (!deleting) return;
    setDelBusy(true);
    try {
      await adminApi.del(`/${cfg.resource}/${deleting.id}`);
      toast(`${cap(cfg.singular)} Deleted.`);
      setDeleting(null);
      changed();
    } catch (e) {
      toast((e as ApiError).message, 'error');
    } finally {
      setDelBusy(false);
    }
  };

  const canEdit = allowed(cfg.perms.edit);
  const canDelete = allowed(cfg.perms.delete);
  const [selected, setSelected] = useState<number[]>([]);
  const pageIds = (data?.items ?? []).map((r) => r.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));
  const columns = useMemo<Column<T>[]>(() => {
    const extra = !!cfg.rowActions || canEdit || canDelete;
    const select: Column<T>[] = cfg.bulk
      ? [{
          key: '__select',
          header: '',
          className: 'w-px',
          render: (row: T) => (
            <input type="checkbox" aria-label="Select Row" checked={selected.includes(row.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, row.id] : s.filter((x) => x !== row.id)))} className="h-4 w-4 rounded border-stone-300 text-brand-600 focus:ring-brand-500" />
          ),
        }]
      : [];
    if (!extra) return [...select, ...cfg.columns];
    return [
      ...select,
      ...cfg.columns,
      {
        key: '__actions',
        header: 'Actions',
        className: 'w-px whitespace-nowrap text-right',
        render: (row: T) => (
          <div className="flex items-center justify-end gap-0.5">
            {cfg.rowActions?.(row, changed)}
            {canEdit && (!cfg.canEdit || cfg.canEdit(row)) && (
              <button type="button" onClick={() => (cfg.onEdit ? cfg.onEdit(row) : setEditing(row))} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-brand-700" aria-label={`Edit ${cap(cfg.singular)}`} title="Edit">
                <Pencil className="h-4 w-4" aria-hidden />
              </button>
            )}
            {canDelete && (!cfg.canDelete || cfg.canDelete(row)) && (
              <button type="button" onClick={() => setDeleting(row)} className="grid h-8 w-8 place-items-center rounded-plate text-ink-soft hover:bg-white hover:text-red-600" aria-label={`Delete ${cap(cfg.singular)}`} title="Delete">
                <Trash2 className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>
        ),
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.columns, canEdit, canDelete, cfg.rowActions, selected]);

  const filtered = filterKeys.some((k) => get(k)) || !!get('q') || (!!get('range') && get('range') !== 'all');
  const rangeValue: RangeValue = { range: get('range') || 'all', from: get('from') || undefined, to: get('to') || undefined };
  const exportQuery = { ...query };
  delete exportQuery.page;

  const actions = (
    <>
      {allowed(cfg.perms.export) && <ExportButtons href={`/api/admin/${cfg.resource}/export${qs(exportQuery)}`} label={`Export ${cfg.title.toLowerCase()}`} />}
      {allowed(cfg.perms.create) && (
        <Button icon={<Plus className="h-4 w-4" aria-hidden />} onClick={() => (cfg.onCreate ? cfg.onCreate() : setCreating(true))}>
          New {cap(cfg.singular)}
        </Button>
      )}
    </>
  );

  return (
    <>
      {cfg.embedded ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {cfg.description ? <p className="text-[0.84rem] text-ink-muted">{cfg.description}</p> : <span />}
          <div className="flex flex-wrap gap-2">{actions}</div>
        </div>
      ) : (
        <PageHeader title={cfg.title} description={cfg.description} actions={actions} />
      )}

      <div className="filter-grid mb-3">
        <SearchBox value={get('q')} onChange={(q) => update({ q })} placeholder={cfg.searchPlaceholder ?? 'Search'} label={`Search ${cfg.title.toLowerCase()}`} />
        {(cfg.filters ?? []).map((f) => (
          <FilterSelect key={f.key} label={f.label} value={get(f.key)} onChange={(v) => update({ [f.key]: v })} options={f.options} allLabel={f.allLabel ?? `All ${f.label.toLowerCase()}`} />
        ))}
        {cfg.range && (
          <div className="filter-range col-span-2 flex items-center gap-2 sm:col-span-1">
            <span className="shrink-0 text-xs text-ink-soft">{cfg.range.label}</span>
            <RangePicker value={rangeValue} onChange={(r) => update({ range: r.range === 'all' ? '' : r.range, from: r.from ?? '', to: r.to ?? '' })} allowAll />
          </div>
        )}
        {cfg.sorts && cfg.sorts.length > 1 && (
          <label className="col-span-2 flex items-center gap-1.5 sm:col-span-1">
            <ArrowUpDown className="h-4 w-4 text-ink-soft" aria-hidden />
            <span className="sr-only">Sort</span>
            <select value={get('sort')} onChange={(e) => update({ sort: e.target.value })} className="glass-input h-9 w-full rounded-plate px-2.5 text-sm sm:w-auto" aria-label="Sort By">
              {cfg.sorts.map(([v, l], i) => (
                <option key={v} value={i === 0 ? '' : v}>{l}</option>
              ))}
            </select>
          </label>
        )}
        {filtered && (
          <button type="button" onClick={() => update(Object.fromEntries([...filterKeys, 'q', 'range', 'from', 'to'].map((k) => [k, ''])))} className="justify-self-start text-sm font-medium text-brand-700 hover:underline">
            Clear Filters
          </button>
        )}
      </div>

      {cfg.above?.({ reload, params: query })}
      {cfg.bulk && pageIds.length > 0 && (
        <div className="glass mb-3 flex flex-wrap items-center gap-3 rounded-card px-4 py-2.5 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={allOnPage} onChange={(e) => setSelected(e.target.checked ? [...new Set([...selected, ...pageIds])] : selected.filter((x) => !pageIds.includes(x)))} className="h-4 w-4 rounded border-stone-300 text-brand-600 focus:ring-brand-500" />
            Select Page
          </label>
          <span className="text-ink-muted">{selected.length} Selected</span>
          {selected.length > 0 && cfg.bulk(selected, () => { setSelected([]); changed(); })}
        </div>
      )}

      <DataTable
        caption={cfg.title}
        columns={columns}
        rows={data?.items}
        loading={loading}
        error={error}
        onRetry={reload}
        rowKey={(r) => r.id}
        highlight={get('highlight') || null}
        empty={cfg.emptyText && !filtered ? <NoResults filtered={false} what={cap(cfg.emptyText)} /> : <NoResults filtered={filtered} what={cfg.title} />}
      />
      {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={(p) => update({ page: String(p) }, false)} />}

      <RecordDialog
        open={addOpen || !!editing}
        title={editing ? `Edit ${cap(cfg.singular)}` : `New ${cap(cfg.singular)}`}
        resource={cfg.resource}
        fields={cfg.fields}
        row={editing}
        newValues={cfg.newValues?.()}
        size={cfg.formSize}
        onClose={() => {
          setCreating(false);
          setEditing(null);
          if (get('add')) update({}, false);
        }}
        onSaved={() => {
          setCreating(false);
          setEditing(null);
          if (get('add')) update({}, false);
          changed();
        }}
      />
      <ConfirmDialog
        open={!!deleting}
        title={`Delete This ${cap(cfg.singular)}?`}
        message="It Will Disappear From Lists And Reports. This Can’t Be Undone From The CRM."
        confirmLabel="Delete"
        busy={delBusy}
        onConfirm={remove}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}

/** Title Case for the record name used in buttons and titles ("site visit" → "Site Visit"). */
const cap = (s: string) => s.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/** Create / edit dialog for any resource. */
export function RecordDialog({ open, title, resource, fields, row, newValues, size = 'lg', onClose, onSaved, description }: {
  open: boolean; title: string; resource: string; fields: FieldDef[]; row: Values | null; newValues?: Values; size?: 'md' | 'lg' | 'xl';
  onClose: () => void; onSaved: (id: number) => void; description?: string;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} description={description} size={size}>
      {open && <RecordForm key={row ? `e${row.id}` : 'new'} resource={resource} fields={fields} row={row} newValues={newValues} onCancel={onClose} onSaved={onSaved} />}
    </Modal>
  );
}

function RecordForm({ resource, fields, row, newValues, onCancel, onSaved }: { resource: string; fields: FieldDef[]; row: Values | null; newValues?: Values; onCancel: () => void; onSaved: (id: number) => void }) {
  const initial = useMemo(() => (row ? toForm(fields, row) : null), [row, fields]);
  const [values, setValues] = useState<Values>(() => ({ ...toForm(fields, row), ...(row ? {} : newValues ?? {}) }));
  const { errors, busy, save } = useSave();
  const set = (name: string, v: unknown) => setValues((s) => ({ ...s, [name]: v }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = toPayload(fields, values, initial);
    if (row && !Object.keys(body).length) {
      onCancel();
      return;
    }
    let id = row ? Number(row.id) : 0;
    const ok = await save(async () => {
      if (row) await adminApi.patch(`/${resource}/${row.id}`, body);
      else id = (await adminApi.post<{ id: number }>(`/${resource}`, body)).id;
    }, row ? 'Changes Saved.' : 'Saved.');
    if (ok) onSaved(id);
  };
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <FormFields fields={fields} values={values} set={set} errors={errors} editing={!!row} />
      <DialogActions onCancel={onCancel} busy={busy} label={row ? 'Save Changes' : 'Save'} />
    </form>
  );
}
