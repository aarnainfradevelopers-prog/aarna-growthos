import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CalendarClock, CheckCircle2, Clock, Lock, PauseCircle, Settings2 } from 'lucide-react';
import { adminApi, qs } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation } from '../useAdmin';
import { Facts, Main, Money, Muted } from '../crm/cells';
import { LookupSelect } from '../crm/fields';
import { label, opts, PROPERTY_TYPES, UNIT_STATUS, UNIT_STYLE, type UnitStatus } from '../crm/labels';
import { idOptions, useOptions } from '../crm/options';
import { DataTable, ExportButtons, FilterSelect, NoResults, PageHeader, Pagination, Panel, SearchBox, type Column } from '../ui/kit';
import { Segmented } from '../ui/forms';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { useToast } from '@/context/ToastContext';
import { Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { Link, useSearchParams } from '@/lib/router';
import { cn } from '@/lib/cn';
import { formatDateTime, inr, parseDate, timeAgo } from '@/lib/format';

export interface Unit {
  id: number; project_id: number; project_name: string; unit_no: string; name: string | null; property_type: string; block: string | null; floor: string | null;
  facing: string | null; bedrooms: number | null; area: number | null; area_unit: string; base_price: number | null; display_location: string | null; location: string | null;
  status: UnitStatus; status_note: string | null; status_changed_at: string; status_changed_by_name: string | null; assigned_to: number | null; assigned_name: string | null;
  reserved_lead_id: number | null; reserved_lead_name: string | null; reserved_customer_id: number | null; reserved_customer_name: string | null; reserved_until: string | null;
  booking_id: number | null; booking_no: string | null; booking_customer_name: string | null; notes: string | null;
}
type Summary = Record<UnitStatus | 'total' | 'available_value' | 'expiring_soon', number>;
interface Data { summary: Summary; projects: ({ id: number; name: string; total: number } & Record<UnitStatus, number>)[]; items: Unit[]; truncated: boolean; version: string }
interface History { id: number; from_status: string | null; to_status: UnitStatus; source: string; note: string | null; created_at: string; user_name: string | null; booking_id: number | null; booking_no: string | null }

const FILTER_KEYS = ['q', 'project', 'status', 'type', 'assigned', 'min_price', 'max_price', 'min_area', 'max_area'];
const STATUS_ICON: Record<UnitStatus, typeof Clock> = { available: CheckCircle2, reserved: Clock, booked: Lock, sold: Lock, on_hold: PauseCircle };
const SOURCE: Record<string, string> = { created: 'Unit Added', manual: 'Manual Change', reservation: 'Reservation', booking: 'Booking', sale: 'Sale Registered', cancellation: 'Booking Cancelled', expiry: 'Reservation Expired' };
const size = (u: Pick<Unit, 'area' | 'area_unit'>) => (u.area ? `${u.area.toLocaleString('en-IN')} ${label(u.area_unit)}` : null);
const reservedFor = (u: Unit) => u.reserved_customer_name ?? u.reserved_lead_name;

export function StatusBadge({ status, large }: { status: UnitStatus; large?: boolean }) {
  const s = UNIT_STYLE[status];
  const Icon = STATUS_ICON[status];
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-semibold ring-1 ring-inset', s.tile.replace(/hover:\S+/g, ''), large ? 'px-3 py-1 text-sm' : 'px-2 py-0.5 text-[0.72rem]')}>
      <Icon className={large ? 'h-4 w-4' : 'h-3 w-3'} aria-hidden />
      {s.label}
    </span>
  );
}

/** Polls a cheap version stamp and reloads when the inventory changed anywhere (another user, a booking, an expiry). */
function useLive(version: string | undefined, reload: () => void) {
  const [checkedAt, setCheckedAt] = useState(() => new Date());
  const last = useRef(version);
  last.current = version ?? last.current;
  useEffect(() => {
    const tick = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const r = await adminApi.get<{ version: string }>('/availability/version');
        setCheckedAt(new Date());
        if (last.current && r.version !== last.current) reload();
      } catch {
        /* offline: try again next tick */
      }
    };
    const id = setInterval(tick, 10_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [reload]);
  return checkedAt;
}

function DebouncedNumber({ label: l, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  useEffect(() => {
    if (v === value) return;
    const t = setTimeout(() => onChange(v.replace(/[^\d.]/g, '')), 500);
    return () => clearTimeout(t);
  }, [v, value, onChange]);
  return (
    <label className="block">
      <span className="sr-only">{l}</span>
      <input inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} aria-label={l} className="glass-input h-9 w-full rounded-plate px-2.5 text-sm placeholder:text-ink-soft/80 focus:border-brand-500 focus:outline-none focus:ring-[3px] focus:ring-brand-500/15 sm:w-28" />
    </label>
  );
}

export default function AvailabilityPage() {
  const { can } = useAuth();
  const o = useOptions();
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const set = useCallback((patch: Record<string, string>) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
      return next;
    }, { replace: true });
  }, [setParams]);
  const filters: Record<string, string> = {};
  for (const k of FILTER_KEYS) if (get(k)) filters[k] = get(k);
  const { data, error, loading, reload } = useAdminQuery<Data>(`/availability${qs(filters)}`);
  const checkedAt = useLive(data?.version, reload);
  const view = get('view') === 'table' ? 'table' : 'layout';
  const unitId = Number(get('unit')) || null;
  const manage = can('availability.manage');
  const filtered = FILTER_KEYS.some((k) => k !== 'status' && get(k));
  const s = data?.summary;

  return (
    <>
      <PageHeader
        title="Availability"
        description="Live Status Of Every Unit. Bookings, Reservations, Cancellations And Sales Update It Automatically."
        actions={
          <>
            <span className="glass-input inline-flex h-9 items-center gap-2 rounded-full px-3 text-xs text-ink-muted" role="status" aria-live="polite">
              <span className="relative flex h-2 w-2" aria-hidden><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" /></span>
              Live · Checked {checkedAt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
            </span>
            <ExportButtons href={`/api/admin/properties/export${qs(filters)}`} label="Export Availability" />
            {can('properties.create') && <ButtonLink to="/admin/inventory?tab=units" variant="outline" size="sm" icon={<Settings2 className="h-4 w-4" aria-hidden />}>Manage Units</ButtonLink>}
          </>
        }
      />

      {/* Summary */}
      <div className="mb-3 grid grid-cols-2 gap-2 sm:gap-2.5 lg:gap-3 sm:grid-cols-3 lg:mb-5 xl:grid-cols-6">
        <SummaryTile label="Total Properties" value={s?.total} active={!get('status')} onClick={() => set({ status: '' })} hint={s ? `${inr(s.available_value, true)} Available` : undefined} />
        {UNIT_STATUS.map((st) => (
          <SummaryTile key={st} status={st} label={UNIT_STYLE[st].label} value={s?.[st]} total={s?.total} active={get('status') === st} onClick={() => set({ status: get('status') === st ? '' : st })}
            hint={st === 'reserved' && s?.expiring_soon ? `${s.expiring_soon} Expiring In 48 h` : undefined} />
        ))}
      </div>

      {/* Filters */}
      <div className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <SearchBox value={get('q')} onChange={(q) => set({ q })} placeholder="Unit, Name, Project, Block" label="Search Units" />
        <FilterSelect label="Project" value={get('project')} onChange={(project) => set({ project })} options={idOptions(o.projects)} allLabel="All Projects" />
        <FilterSelect label="Status" value={get('status')} onChange={(status) => set({ status })} options={opts(UNIT_STATUS)} allLabel="All Statuses" />
        <FilterSelect label="Property Type" value={get('type')} onChange={(type) => set({ type })} options={opts(PROPERTY_TYPES)} allLabel="All Types" />
        <FilterSelect label="Sales Executive" value={get('assigned')} onChange={(assigned) => set({ assigned })} options={[{ value: 'me', label: 'Mine' }, { value: 'none', label: 'Unassigned' }, ...idOptions(o.users)]} allLabel="Any Executive" />
        <div className="col-span-2 flex items-center gap-1.5">
          <DebouncedNumber label="Minimum Price" value={get('min_price')} onChange={(v) => set({ min_price: v })} placeholder="Min ₹" />
          <span className="text-ink-soft" aria-hidden>–</span>
          <DebouncedNumber label="Maximum Price" value={get('max_price')} onChange={(v) => set({ max_price: v })} placeholder="Max ₹" />
        </div>
        <div className="col-span-2 flex items-center gap-1.5">
          <DebouncedNumber label="Minimum Size" value={get('min_area')} onChange={(v) => set({ min_area: v })} placeholder="Min Size" />
          <span className="text-ink-soft" aria-hidden>–</span>
          <DebouncedNumber label="Maximum Size" value={get('max_area')} onChange={(v) => set({ max_area: v })} placeholder="Max Size" />
        </div>
        {(filtered || get('status')) && <button type="button" onClick={() => set(Object.fromEntries(FILTER_KEYS.map((k) => [k, ''])))} className="text-sm font-medium text-brand-700 hover:underline">Clear Filters</button>}
        <div className="col-span-2 sm:ml-auto">
          <Segmented label="View" value={view} onChange={(v) => set({ view: v === 'layout' ? '' : v })} options={[['layout', 'Layout'], ['table', 'Table']]} />
        </div>
      </div>

      {error && <ErrorState message={error.message} onRetry={reload} />}
      {!data && loading && <Skeleton className="h-96 w-full rounded-card" />}
      {data && (
        <>
          {data.truncated && <p className="mb-3 text-sm text-ink-muted">Showing The First 3,000 Units — Narrow The Filters To See The Rest.</p>}
          {view === 'table' ? (
            <UnitTable items={data.items} manage={manage} filtered={filtered || !!get('status')} onOpen={(id) => set({ unit: String(id) })} onChanged={reload} />
          ) : (
            <Layout data={data} filtered={filtered || !!get('status')} onOpen={(id) => set({ unit: String(id) })} />
          )}
        </>
      )}

      <UnitDrawer id={unitId} onClose={() => set({ unit: '' })} onChanged={reload} version={data?.version} />
    </>
  );
}

function SummaryTile({ label: l, value, total, status, active, onClick, hint }: { label: string; value?: number; total?: number; status?: UnitStatus; active: boolean; onClick: () => void; hint?: string }) {
  const pct = status && total ? Math.round(((value ?? 0) / total) * 100) : null;
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className={cn('glass min-w-0 rounded-2xl px-3 py-2.5 text-left transition-shadow hover:shadow-raise sm:px-3.5 lg:rounded-card lg:px-4 lg:py-3.5', active && 'ring-2 ring-brand-400')}>
      <span className="flex min-w-0 items-center gap-1.5 truncate text-[0.72rem] font-medium leading-tight text-ink-muted lg:gap-2 lg:text-[0.78rem]">
        {status && <span className={cn('h-2 w-2 shrink-0 rounded-full lg:h-2.5 lg:w-2.5', UNIT_STYLE[status].dot)} aria-hidden />}
        {l}
      </span>
      <span className="mt-1 flex items-baseline gap-2 lg:mt-2">
        <span className="font-display text-[1.2rem] font-semibold leading-none tabular-nums sm:text-[1.3rem] lg:text-[1.6rem]">{value ?? '—'}</span>
        {pct !== null && <span className="text-xs text-ink-soft">{pct}%</span>}
      </span>
      <span className={cn('mt-1.5 truncate text-[0.68rem] leading-tight text-ink-soft lg:mt-2 lg:text-[0.72rem]', hint || !status ? 'block' : 'hidden sm:block')}>{hint ?? (status ? (active ? 'Showing Only These — Click To Clear' : 'Click To Show Only These') : 'All Statuses')}</span>
    </button>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-muted" aria-label="Status Colours">
      {UNIT_STATUS.map((s) => (
        <li key={s} className="flex items-center gap-1.5"><span className={cn('h-3 w-3 rounded-[4px] ring-1 ring-inset', UNIT_STYLE[s].tile.replace(/hover:\S+/g, ''))} aria-hidden />{UNIT_STYLE[s].label}</li>
      ))}
    </ul>
  );
}

/** Visual layout: projects → blocks → unit tiles coloured by status (with an icon and text, never colour alone). */
function Layout({ data, filtered, onOpen }: { data: Data; filtered: boolean; onOpen: (id: number) => void }) {
  const groups = useMemo(() => {
    const byProject = new Map<number, { name: string; blocks: Map<string, Unit[]> }>();
    for (const u of data.items) {
      const p = byProject.get(u.project_id) ?? { name: u.project_name, blocks: new Map<string, Unit[]>() };
      const b = u.block || '';
      p.blocks.set(b, [...(p.blocks.get(b) ?? []), u]);
      byProject.set(u.project_id, p);
    }
    return [...byProject.entries()];
  }, [data.items]);
  if (!data.items.length) return <div className="glass rounded-card"><NoResults filtered={filtered} what="Units" /></div>;
  return (
    <div className="space-y-5">
      <div className="glass flex flex-wrap items-center justify-between gap-2 rounded-card px-4 py-2.5"><Legend /><span className="text-xs text-ink-soft">Select A Unit For Details And Actions</span></div>
      {groups.map(([pid, g]) => {
        const counts = data.projects.find((p) => p.id === pid);
        return (
          <Panel key={pid} title={g.name} subtitle={counts ? UNIT_STATUS.filter((s) => counts[s]).map((s) => `${counts[s]} ${UNIT_STYLE[s].label.toLowerCase()}`).join(' · ') : undefined}
            actions={counts ? <StackBar counts={counts} /> : undefined}>
            <div className="space-y-4">
              {[...g.blocks.entries()].map(([block, units]) => (
                <section key={block} aria-label={block ? `Block ${block}` : g.name}>
                  {(block || g.blocks.size > 1) && <h3 className="mb-2 text-[0.7rem] font-semibold tracking-[0.01em] text-ink-soft">{block ? `Block ${block}` : 'No Block'}</h3>}
                  <ul className="grid grid-cols-3 gap-2 xs:grid-cols-4 sm:grid-cols-6 lg:grid-cols-8 2xl:grid-cols-10">
                    {units.map((u) => {
                      const Icon = STATUS_ICON[u.status];
                      return (
                        <li key={u.id}>
                          <button type="button" onClick={() => onOpen(u.id)} title={`${u.unit_no} · ${UNIT_STYLE[u.status].label}${u.base_price ? ` · ${inr(u.base_price)}` : ''}`}
                            className={cn('flex h-full w-full flex-col items-start rounded-xl px-2.5 py-2 text-left ring-1 ring-inset transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600', UNIT_STYLE[u.status].tile)}>
                            <span className="flex w-full items-center justify-between gap-1">
                              <span className="truncate text-[0.82rem] font-semibold">{u.unit_no}</span>
                              <Icon className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden />
                            </span>
                            <span className="w-full truncate text-[0.68rem] opacity-80">{[u.bedrooms ? `${u.bedrooms} BHK` : label(u.property_type), size(u)].filter(Boolean).join(' · ')}</span>
                            <span className="mt-0.5 flex w-full items-center justify-between gap-1 text-[0.68rem]">
                              <span className="truncate font-medium">{UNIT_STYLE[u.status].label}</span>
                              {u.base_price ? <span className="whitespace-nowrap tabular-nums opacity-80">{inr(u.base_price, true)}</span> : null}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          </Panel>
        );
      })}
    </div>
  );
}

function StackBar({ counts }: { counts: { total: number } & Record<UnitStatus, number> }) {
  if (!counts.total) return null;
  return (
    <div className="hidden h-2 w-40 overflow-hidden rounded-full bg-stone-200/70 sm:flex" role="img" aria-label={UNIT_STATUS.map((s) => `${counts[s]} ${UNIT_STYLE[s].label}`).join(', ')}>
      {UNIT_STATUS.filter((s) => counts[s]).map((s) => <span key={s} className={cn('h-full', UNIT_STYLE[s].dot)} style={{ width: `${(counts[s] / counts.total) * 100}%` }} />)}
    </div>
  );
}

function UnitTable({ items, manage, filtered, onOpen, onChanged }: { items: Unit[]; manage: boolean; filtered: boolean; onOpen: (id: number) => void; onChanged: () => void }) {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number[]>([]);
  const [hold, setHold] = useState(false);
  const { busy, run } = useMutation();
  const toast = useToast();
  useEffect(() => setPage(1), [items.length]);
  const per = 50;
  const rows = items.slice((page - 1) * per, page * per);
  const toggle = (id: number, on: boolean) => setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)));
  const bulk = async (status: 'available' | 'on_hold', note?: string) => {
    const r = await run(() => adminApi.post<{ changed: number; skipped: string[] }>('/availability/bulk', { ids: selected, status, note }), undefined);
    if (r) {
      setSelected([]);
      setHold(false);
      onChanged();
      toast(`${r.changed} Unit(s) Updated${r.skipped.length ? `; booked or sold units skipped: ${r.skipped.join(', ')}` : ''}.`);
    }
  };
  const columns: Column<Unit>[] = [
    ...(manage ? [{ key: 'sel', header: '', className: 'w-px', render: (u: Unit) => <input type="checkbox" aria-label={`Select ${u.unit_no}`} checked={selected.includes(u.id)} onChange={(e) => toggle(u.id, e.target.checked)} className="h-4 w-4 rounded border-stone-300 text-brand-600 focus:ring-brand-500" /> }] : []),
    { key: 'unit', header: 'Property', render: (u) => <button type="button" onClick={() => onOpen(u.id)} className="text-left"><Main title={<span className="hover:text-brand-700 hover:underline">{u.name ? `${u.name} (${u.unit_no})` : u.unit_no}</span>} sub={[u.project_name, u.block && `Block ${u.block}`, u.floor && `Floor ${u.floor}`].filter(Boolean).join(' · ')} /></button> },
    { key: 'type', header: 'Type', render: (u) => <Muted>{[label(u.property_type), u.bedrooms ? `${u.bedrooms} BHK` : null].filter(Boolean).join(' · ')}</Muted> },
    { key: 'size', header: 'Size', render: (u) => <span className="whitespace-nowrap tabular-nums">{size(u) ?? '—'}</span> },
    { key: 'price', header: 'Price', className: 'text-right', render: (u) => <Money v={u.base_price} /> },
    { key: 'location', header: 'Location', className: 'max-w-[12rem]', render: (u) => <p className="truncate text-ink-muted">{u.display_location ?? '—'}</p> },
    { key: 'status', header: 'Status', render: (u) => (
      <div className="space-y-0.5">
        <StatusBadge status={u.status} />
        {u.status === 'reserved' && <p className="text-[0.7rem] text-ink-soft">{reservedFor(u)} · Until {formatDateTime(u.reserved_until)}</p>}
        {u.booking_id && <Link to={`/admin/bookings/${u.booking_id}`} className="block text-[0.7rem] text-brand-700 hover:underline">{u.booking_no} · {u.booking_customer_name}</Link>}
        {u.status === 'on_hold' && u.status_note && <p className="max-w-[12rem] truncate text-[0.7rem] text-ink-soft">{u.status_note}</p>}
      </div>
    ) },
    { key: 'exec', header: 'Sales Executive', render: (u) => <Muted>{u.assigned_name ?? 'Unassigned'}</Muted> },
    { key: 'changed', header: 'Last Change', render: (u) => <span className="whitespace-nowrap text-xs text-ink-soft" title={formatDateTime(u.status_changed_at)}>{timeAgo(u.status_changed_at)}</span> },
    { key: 'open', header: '', className: 'w-px text-right', render: (u) => <Button variant="quiet" size="sm" onClick={() => onOpen(u.id)}>{manage ? 'Manage' : 'View'}</Button> },
  ];
  return (
    <>
      {manage && selected.length > 0 && (
        <div className="glass mb-3 flex flex-wrap items-center gap-2 rounded-card px-4 py-2.5 text-sm">
          <span className="text-ink-muted">{selected.length} Selected</span>
          <Button size="sm" variant="outline" loading={busy} onClick={() => bulk('available')}>Make Available</Button>
          <Button size="sm" variant="outline" onClick={() => setHold(true)}>Put On Hold</Button>
          <button type="button" className="text-sm text-ink-soft hover:text-ink" onClick={() => setSelected([])}>Clear</button>
        </div>
      )}
      <DataTable caption="Unit Availability" columns={columns} rows={rows} loading={false} error={null} onRetry={onChanged} rowKey={(u) => u.id} empty={<NoResults filtered={filtered} what="Units" />} />
      <Pagination page={page} perPage={per} total={items.length} onPage={setPage} />
      <NoteDialog open={hold} title={`Put ${selected.length} Unit(s) On Hold`} busy={busy} onCancel={() => setHold(false)} onConfirm={(note) => bulk('on_hold', note)} />
    </>
  );
}

function NoteDialog({ open, title, busy, onCancel, onConfirm }: { open: boolean; title: string; busy: boolean; onCancel: () => void; onConfirm: (note: string) => void }) {
  const [note, setNote] = useState('');
  useEffect(() => { if (open) setNote(''); }, [open]);
  return (
    <Modal open={open} onClose={onCancel} title={title} description="Units On Hold Can't Be Reserved Or Booked Until A Manager Makes Them Available Again.">
      <form onSubmit={(e) => { e.preventDefault(); if (note.trim()) onConfirm(note.trim()); }} className="space-y-4">
        <Input label="Reason" required value={note} onChange={(e) => setNote(e.target.value)} placeholder="E.g. Price Revision, Legal Check, Management Quota" />
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onCancel}>Cancel</Button><Button type="submit" loading={busy} disabled={!note.trim()}>Put On Hold</Button></div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ unit drawer
function UnitDrawer({ id, onClose, onChanged, version }: { id: number | null; onClose: () => void; onChanged: () => void; version?: string }) {
  const { data, error, reload } = useAdminQuery<{ item: Unit; history: History[] }>(id ? `/availability/${id}` : null);
  // Another user (or a booking) changed the inventory: refresh the open unit too.
  const seen = useRef(version);
  useEffect(() => {
    if (id && seen.current && version && version !== seen.current) reload();
    seen.current = version;
  }, [version, id, reload]);
  const u = id && data?.item.id === id ? data.item : null;
  return (
    <Modal open={!!id} onClose={onClose} drawer title={u ? (u.name ? `${u.name} · ${u.unit_no}` : `Unit ${u.unit_no}`) : 'Unit'} description={u ? `${u.project_name}${u.block ? ` · Block ${u.block}` : ''}` : undefined}>
      {error && <ErrorState message={error.message} onRetry={reload} />}
      {!u && !error && <Skeleton className="h-64 w-full rounded-card" />}
      {u && data && <UnitDetail u={u} history={data.history} onChanged={() => { reload(); onChanged(); }} />}
    </Modal>
  );
}

function UnitDetail({ u, history, onChanged }: { u: Unit; history: History[]; onChanged: () => void }) {
  const { can } = useAuth();
  const o = useOptions();
  const manage = can('availability.manage');
  const [form, setForm] = useState<'reserve' | 'hold' | null>(null);
  const { busy, run } = useMutation();
  useEffect(() => setForm(null), [u.id, u.status]);
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    if ((await run(fn, msg)) !== undefined) {
      setForm(null);
      onChanged();
    }
  };
  const canBook = can('bookings.create') && (u.status === 'available' || u.status === 'reserved');
  const bookHref = `/admin/bookings?${new URLSearchParams({ add: '1', property: String(u.id), ...(u.reserved_customer_id ? { customer: String(u.reserved_customer_id) } : {}), ...(u.reserved_lead_id ? { lead: String(u.reserved_lead_id) } : {}), ...(u.base_price ? { value: String(u.base_price) } : {}) })}`;
  const until = parseDate(u.reserved_until);
  const hoursLeft = until ? Math.round((until.getTime() - Date.now()) / 3600e3) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <StatusBadge status={u.status} large />
        <span className="text-xs text-ink-soft">Changed {timeAgo(u.status_changed_at)}{u.status_changed_by_name ? ` By ${u.status_changed_by_name}` : ''}</span>
      </div>

      {u.status === 'reserved' && (
        <Callout tone="amber" icon={<CalendarClock className="h-4 w-4" aria-hidden />} title={`Reserved For ${reservedFor(u)}`}>
          Until {formatDateTime(u.reserved_until)}{hoursLeft !== null ? ` (${hoursLeft <= 48 ? `${Math.max(0, hoursLeft)} h` : `${Math.round(hoursLeft / 24)} Days`} Left)` : ''}. Only This Buyer Can Book It; It Becomes Available Automatically When The Reservation Ends.
          {u.status_note && <span className="mt-1 block">Note: {u.status_note}</span>}
          <span className="mt-1 flex gap-3">
            {u.reserved_customer_id && <Link to={`/admin/customers/${u.reserved_customer_id}`} className="font-medium underline">Customer</Link>}
            {u.reserved_lead_id && <Link to={`/admin/leads/${u.reserved_lead_id}`} className="font-medium underline">Lead</Link>}
          </span>
        </Callout>
      )}
      {u.booking_id && (
        <Callout tone="rose" icon={<Lock className="h-4 w-4" aria-hidden />} title={`${u.status === 'sold' ? 'Sold' : 'Booked'} — ${u.booking_no}`}>
          {u.booking_customer_name}. Availability Follows This Booking; Cancel It In Sales & Bookings To Release The Unit.{' '}
          <Link to={`/admin/bookings/${u.booking_id}`} className="font-medium underline">Open Booking</Link>
        </Callout>
      )}
      {u.status === 'on_hold' && <Callout tone="stone" icon={<PauseCircle className="h-4 w-4" aria-hidden />} title="On Hold">{u.status_note ?? 'No Reason Given.'} It Can't Be Reserved Or Booked Until A Manager Makes It Available.</Callout>}

      {(manage || canBook) && (
        <div className="flex flex-wrap gap-2">
          {canBook && <ButtonLink to={bookHref} size="sm" variant="accent">Book This Unit</ButtonLink>}
          {manage && u.status === 'available' && <Button size="sm" variant="outline" onClick={() => setForm('reserve')}>Reserve</Button>}
          {manage && u.status === 'reserved' && <Button size="sm" variant="outline" onClick={() => setForm('reserve')}>Change Reservation</Button>}
          {manage && u.status === 'reserved' && <Button size="sm" variant="outline" loading={busy} onClick={() => act(() => adminApi.post(`/availability/${u.id}/status`, { status: 'available' }), 'Reservation Released.')}>Release</Button>}
          {manage && (u.status === 'available' || u.status === 'reserved') && <Button size="sm" variant="ghost" onClick={() => setForm('hold')}>Put On Hold</Button>}
          {manage && u.status === 'on_hold' && <Button size="sm" variant="outline" loading={busy} onClick={() => act(() => adminApi.post(`/availability/${u.id}/status`, { status: 'available' }), 'Unit Is Available.')}>Make Available</Button>}
        </div>
      )}
      {form === 'reserve' && <ReserveForm u={u} busy={busy} onCancel={() => setForm(null)} onSubmit={(body) => act(() => adminApi.post(`/availability/${u.id}/reserve`, body), 'Unit Reserved.')} />}
      {form === 'hold' && <HoldForm busy={busy} onCancel={() => setForm(null)} onSubmit={(note) => act(() => adminApi.post(`/availability/${u.id}/status`, { status: 'on_hold', note }), 'Unit Put On Hold.')} />}

      <section>
        <h3 className="mb-2 text-sm font-semibold">Property Details</h3>
        <Facts items={[
          ['Project', u.project_name], ['Plot / Flat Number', u.unit_no], ['Property Name', u.name], ['Unit Type', [label(u.property_type), u.bedrooms ? `${u.bedrooms} BHK` : null].filter(Boolean).join(' · ')],
          ['Size', size(u)], ['Price', u.base_price ? inr(u.base_price) : null], ['Block / Floor', [u.block, u.floor && `Floor ${u.floor}`].filter(Boolean).join(' · ')], ['Facing', label(u.facing)],
          ['Location', u.display_location], ['Sales Executive', manage ? (
            <select key="exec" value={u.assigned_to ?? ''} disabled={busy} aria-label="Assigned Sales Executive" onChange={(e) => act(() => adminApi.post(`/availability/${u.id}/assign`, { assigned_to: e.target.value ? Number(e.target.value) : null }), 'Sales Executive Updated.')}
              className="glass-input mt-0.5 h-8 w-full rounded-plate px-2 text-sm">
              <option value="">Unassigned</option>
              {o.users.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          ) : u.assigned_name ?? 'Unassigned'],
        ]} />
        {u.notes && <p className="mt-3 whitespace-pre-wrap rounded-plate bg-white/60 p-3 text-sm text-ink-muted ring-1 ring-inset ring-stone-200/70">{u.notes}</p>}
      </section>

      <section>
        <h3 className="mb-2 text-sm font-semibold">Status History</h3>
        <ol className="space-y-0">
          {history.map((h, i) => (
            <li key={h.id} className="relative flex gap-3 pb-3">
              {i < history.length - 1 && <span className="absolute left-[0.4rem] top-4 h-[calc(100%-0.75rem)] w-px bg-stone-200" aria-hidden />}
              <span className={cn('mt-1 h-3 w-3 shrink-0 rounded-full ring-2 ring-white', UNIT_STYLE[h.to_status]?.dot ?? 'bg-stone-300')} aria-hidden />
              <div className="min-w-0 text-sm">
                <p className="text-ink">{h.from_status ? <>{UNIT_STYLE[h.from_status as UnitStatus]?.label ?? h.from_status} → </> : null}<span className="font-medium">{UNIT_STYLE[h.to_status]?.label ?? h.to_status}</span> <span className="text-ink-soft">· {SOURCE[h.source] ?? h.source}</span></p>
                {(h.note || h.booking_no) && <p className="text-xs text-ink-muted">{h.booking_id && h.booking_no ? <Link to={`/admin/bookings/${h.booking_id}`} className="text-brand-700 hover:underline">{h.booking_no}</Link> : null}{h.booking_no && h.note && h.note !== h.booking_no ? ' · ' : ''}{h.note && h.note !== h.booking_no ? h.note : ''}</p>}
                <p className="text-xs text-ink-soft">{h.user_name ?? 'System'} · {formatDateTime(h.created_at)}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Callout({ tone, icon, title, children }: { tone: 'amber' | 'rose' | 'stone'; icon: ReactNode; title: string; children: ReactNode }) {
  const t = { amber: 'bg-amber-50/80 ring-amber-200 text-amber-900', rose: 'bg-rose-50/80 ring-rose-200 text-rose-900', stone: 'bg-stone-100/80 ring-stone-200 text-stone-800' }[tone];
  return (
    <div className={cn('rounded-card p-3.5 text-sm ring-1 ring-inset', t)}>
      <p className="flex items-center gap-2 font-semibold">{icon}{title}</p>
      <div className="mt-1 opacity-90">{children}</div>
    </div>
  );
}

function ReserveForm({ u, busy, onCancel, onSubmit }: { u: Unit; busy: boolean; onCancel: () => void; onSubmit: (b: Record<string, unknown>) => void }) {
  const [v, setV] = useState({ lead_id: u.reserved_lead_id ? String(u.reserved_lead_id) : '', customer_id: u.reserved_customer_id ? String(u.reserved_customer_id) : '', until: u.reserved_until ? u.reserved_until.replace(' ', 'T').slice(0, 16) : '', note: '' });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({ lead_id: v.lead_id ? Number(v.lead_id) : null, customer_id: v.customer_id ? Number(v.customer_id) : null, ...(v.until ? { reserved_until: v.until.replace('T', ' ') } : {}), ...(v.note ? { note: v.note } : {}) });
  };
  return (
    <form onSubmit={submit} className="glass space-y-3 rounded-card p-4">
      <p className="text-sm font-semibold">Reserve For A Buyer</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <LookupSelect label="Lead" resource="leads" value={v.lead_id} onChange={(x) => setV((s) => ({ ...s, lead_id: x }))} />
        <LookupSelect label="Customer" resource="customers" value={v.customer_id} onChange={(x) => setV((s) => ({ ...s, customer_id: x }))} />
        <Input label="Reserved Until" type="datetime-local" value={v.until} onChange={(e) => setV((s) => ({ ...s, until: e.target.value }))} hint="Default Period From Settings If Empty" />
        <Input label="Note" value={v.note} onChange={(e) => setV((s) => ({ ...s, note: e.target.value }))} placeholder="E.g. Token Cheque Received" />
      </div>
      <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button><Button type="submit" size="sm" loading={busy} disabled={!v.lead_id && !v.customer_id}>Reserve Unit</Button></div>
    </form>
  );
}

function HoldForm({ busy, onCancel, onSubmit }: { busy: boolean; onCancel: () => void; onSubmit: (note: string) => void }) {
  const [note, setNote] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (note.trim()) onSubmit(note.trim()); }} className="glass space-y-3 rounded-card p-4">
      <Input label="Reason For Hold" required value={note} onChange={(e) => setNote(e.target.value)} placeholder="E.g. Price Revision, Legal Check" />
      <div className="flex justify-end gap-2"><Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button><Button type="submit" size="sm" loading={busy} disabled={!note.trim()}>Put On Hold</Button></div>
    </form>
  );
}

