import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type TouchEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Camera, ChevronLeft, ChevronRight, Download, Images, ImagePlus, Loader2, MapPin, Pencil, Trash2, UserRound, X, CheckCircle2, AlertTriangle,
} from 'lucide-react';
import { adminApi, qs, uploadBinary } from '../api';
import { useAuth } from '../auth';
import { useAdminQuery, useMutation, type Paged } from '../useAdmin';
import { idOptions, useOptions } from '../crm/options';
import { compressImage, formatSize } from '../crm/imageCompress';
import { FilterSelect, PageHeader, Pagination, SearchBox, StatCard } from '../ui/kit';
import { useSave } from '../ui/forms';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { ConfirmDialog, Modal } from '@/components/ui/Modal';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { Skeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/context/ToastContext';
import { Link, useSearchParams } from '@/lib/router';
import { formatDate, timeAgo } from '@/lib/format';
import { cn } from '@/lib/cn';

// ------------------------------------------------------------------ types
interface Photo { id: number; width: number; height: number; bytes: number; name: string | null; created_at: string }
interface Album {
  id: number; project_id: number; project_name: string; visit_date: string; customer_name: string | null; description: string;
  created_by: number; employee_name: string; employee_code: string | null; employee_designation: string | null; created_at: string; updated_at: string;
  photo_count: number; photos: Photo[]; can_edit: boolean; mine: boolean;
}
interface ListData extends Paged<Album> {
  totals: { uploads: number; photos: number; employees: number };
  me: { id: number; name: string; employee_code: string | null; designation: string | null };
  access: { upload: boolean; view_all: boolean; manage: boolean };
  employees: { id: number; name: string }[];
  max_photos: number;
}

const src = (id: number, v: 'thumb' | 'full') => `/api/admin/visit-photos/${id}/${v}`;
const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

/** "Site Visits | Site Visit Images" — the two screens of the Site Visits section. */
export function VisitSectionTabs({ active }: { active: 'visits' | 'images' }) {
  const { can } = useAuth();
  const tabs: [string, string, 'visits' | 'images'][] = [
    ...(can('visits.view') ? [['/admin/visits', 'Site Visits', 'visits'] as [string, string, 'visits']] : []),
    ...(can(['visit_photos.upload', 'visit_photos.view_all', 'visit_photos.manage']) ? [['/admin/visit-images', 'Site Visit Images', 'images'] as [string, string, 'images']] : []),
  ];
  if (tabs.length < 2) return null;
  return (
    <nav aria-label="Site Visits" className="glass mb-4 flex w-full max-w-full gap-1 overflow-x-auto rounded-full p-1 sm:w-fit">
      {tabs.map(([to, label, key]) => (
        <Link key={key} to={to} aria-current={active === key ? 'page' : undefined}
          className={cn('whitespace-nowrap rounded-full px-3.5 py-1.5 text-[0.82rem] font-medium transition-colors', active === key ? 'bg-white text-brand-700 shadow-sm ring-1 ring-brand-100' : 'text-ink-muted hover:bg-white/60 hover:text-ink')}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

// ------------------------------------------------------------------ page
export default function VisitImagesPage() {
  const o = useOptions();
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const f = { project: params.get('project') ?? '', employee: params.get('employee') ?? '', from: params.get('from') ?? '', to: params.get('to') ?? '', q: params.get('q') ?? '' };
  const setF = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
    setPage(1);
  };
  const { data, error, loading, reload } = useAdminQuery<ListData>(`/visit-albums${qs({ ...f, page, perPage: 24 })}`);
  const [uploading, setUploading] = useState<Album | 'new' | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const filtered = Object.values(f).some(Boolean);
  const open = data?.items.find((a) => a.id === openId) ?? null;

  return (
    <>
      <VisitSectionTabs active="images" />
      <PageHeader
        title="Site Visit Images"
        description={data?.access.view_all ? 'Photos From Every Employee’s Site Visits, By Project And Date.' : 'Your Site Visit Photos — Upload From Your Phone Or Computer.'}
        actions={data?.access.upload && <Button icon={<ImagePlus className="h-4 w-4" aria-hidden />} onClick={() => setUploading('new')}>Upload Photos</Button>}
      />

      <div className="mb-3 grid grid-cols-3 gap-2 sm:gap-2.5 lg:mb-5 lg:max-w-3xl lg:gap-3">
        <StatCard label="Uploads" value={data?.totals.uploads ?? '—'} icon={<Images aria-hidden />} />
        <StatCard label="Photos" value={data?.totals.photos ?? '—'} icon={<Camera aria-hidden />} />
        <StatCard label={data?.access.view_all ? 'Employees' : 'Projects'} value={data ? (data.access.view_all ? data.totals.employees : new Set(data.items.map((a) => a.project_id)).size) : '—'} icon={<UserRound aria-hidden />} />
      </div>

      <div className="filter-bar mb-4">
        <SearchBox value={f.q} onChange={(v) => setF('q', v)} placeholder="Search Description, Customer…" />
        <FilterSelect label="Project" value={f.project} onChange={(v) => setF('project', v)} options={idOptions(o.projects)} allLabel="All Projects" />
        {data?.access.view_all && <FilterSelect label="Employee" value={f.employee} onChange={(v) => setF('employee', v)} options={data.employees.map((e) => ({ value: String(e.id), label: e.name }))} allLabel="All Employees" />}
        <div className="col-span-2 grid grid-cols-2 gap-2 xl:flex xl:items-center">
        <label className="flex min-w-0 items-center gap-1.5 text-[0.78rem] text-ink-soft">
          <span className="shrink-0">From</span>
          <input type="date" value={f.from} max={f.to || today()} onChange={(e) => setF('from', e.target.value)} className="glass-input h-9 min-w-0 flex-1 rounded-plate px-2 text-sm text-ink" aria-label="Visit Date From" />
        </label>
        <label className="flex min-w-0 items-center gap-1.5 text-[0.78rem] text-ink-soft">
          <span className="shrink-0">To</span>
          <input type="date" value={f.to} min={f.from || undefined} max={today()} onChange={(e) => setF('to', e.target.value)} className="glass-input h-9 min-w-0 flex-1 rounded-plate px-2 text-sm text-ink" aria-label="Visit Date To" />
        </label>
        </div>
        {filtered && <Button size="sm" variant="ghost" className="col-span-2 justify-self-start md:col-span-1" onClick={() => { setParams(new URLSearchParams(), { replace: true }); setPage(1); }}>Clear Filters</Button>}
      </div>

      {error ? <ErrorState message={error.message} onRetry={reload} /> : loading && !data ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-72 rounded-card" />)}</div>
      ) : !data?.items.length ? (
        <div className="glass rounded-card">
          <EmptyState icon={<Camera className="h-6 w-6" aria-hidden />} title={filtered ? 'No Uploads Match These Filters' : 'No Site Visit Photos Yet'}
            message={filtered ? 'Clear The Filters Or Choose Another Date Range.' : data?.access.upload ? 'Take Photos At The Site And Upload Them Here — Straight From Your Phone.' : 'Photos Appear Here As The Team Uploads Them.'}
            action={!filtered && data?.access.upload ? <Button icon={<ImagePlus className="h-4 w-4" aria-hidden />} onClick={() => setUploading('new')}>Upload Photos</Button> : undefined} />
        </div>
      ) : (
        <>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {data.items.map((a) => <li key={a.id}><AlbumCard a={a} showEmployee={data.access.view_all} onOpen={() => setOpenId(a.id)} /></li>)}
          </ul>
          <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={setPage} />
        </>
      )}

      {open && <AlbumDialog a={open} showEmployee={!!data?.access.view_all} onClose={() => setOpenId(null)} onChanged={reload} onAddPhotos={() => setUploading(open)} onDeleted={() => { setOpenId(null); reload(); }} />}
      {uploading && data && (
        <UploadDialog album={uploading === 'new' ? null : uploading} me={data.me} max={data.max_photos} onClose={() => setUploading(null)}
          onDone={(id) => { setUploading(null); reload(); if (id) setOpenId(id); }} />
      )}
    </>
  );
}

// ------------------------------------------------------------------ gallery card
function AlbumCard({ a, showEmployee, onOpen }: { a: Album; showEmployee: boolean; onOpen: () => void }) {
  const [cover, ...rest] = a.photos;
  return (
    <button type="button" onClick={onOpen} className="glass group flex h-full w-full flex-col overflow-hidden rounded-card text-left transition-shadow hover:shadow-raise focus-visible:outline-offset-2">
      <div className="relative grid aspect-[4/3] w-full grid-cols-3 grid-rows-2 gap-0.5 bg-stone-100">
        {cover ? (
          <img src={src(cover.id, 'thumb')} alt="" loading="lazy" decoding="async" className={cn('h-full w-full object-cover', rest.length ? 'col-span-2 row-span-2' : 'col-span-3 row-span-2')} />
        ) : (
          <span className="col-span-3 row-span-2 grid place-items-center text-ink-soft"><Camera className="h-8 w-8" aria-hidden /></span>
        )}
        {rest.slice(0, 2).map((p) => <img key={p.id} src={src(p.id, 'thumb')} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />)}
        {rest.length === 1 && <span className="bg-stone-100" />}
        <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[0.72rem] font-semibold text-white">
          <Images className="h-3.5 w-3.5" aria-hidden />{a.photo_count}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col p-3.5">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 truncate font-display text-[0.95rem] font-semibold">{a.project_name}</h3>
          <span className="shrink-0 text-[0.75rem] font-medium text-brand-700">{formatDate(a.visit_date)}</span>
        </div>
        <p className="mt-1 line-clamp-2 text-[0.8rem] text-ink-muted">{a.description}</p>
        <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-2.5 text-[0.74rem] text-ink-soft">
          {showEmployee && <span className="inline-flex min-w-0 items-center gap-1"><UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden /><span className="truncate">{a.employee_name}</span></span>}
          {a.customer_name && <span className="inline-flex min-w-0 items-center gap-1"><MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden /><span className="truncate">{a.customer_name}</span></span>}
        </div>
      </div>
    </button>
  );
}

// ------------------------------------------------------------------ album dialog
function AlbumDialog({ a, showEmployee, onClose, onChanged, onAddPhotos, onDeleted }: { a: Album; showEmployee: boolean; onClose: () => void; onChanged: () => void; onAddPhotos: () => void; onDeleted: () => void }) {
  const [view, setView] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'album' | number | null>(null);
  const m = useMutation();
  const remove = async () => {
    if (confirm === 'album') {
      if (await m.run(() => adminApi.del(`/visit-albums/${a.id}`), 'Upload Deleted.')) onDeleted();
    } else if (typeof confirm === 'number') {
      if (await m.run(() => adminApi.del(`/visit-photos/${confirm}`), 'Photo Deleted.')) onChanged();
    }
    setConfirm(null);
  };
  return (
    <Modal open onClose={onClose} size="xl" title={a.project_name} description={`Site Visit On ${formatDate(a.visit_date)}`}>
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-2xl bg-white/70 p-3.5 text-[0.82rem] ring-1 ring-inset ring-stone-200/70 sm:grid-cols-4">
          <div className="min-w-0"><dt className="text-[0.7rem] text-ink-soft">Employee</dt><dd className="truncate font-medium">{a.employee_name}{a.employee_code ? ` · ${a.employee_code}` : ''}</dd></div>
          <div className="min-w-0"><dt className="text-[0.7rem] text-ink-soft">Visit Date</dt><dd className="truncate font-medium">{formatDate(a.visit_date)}</dd></div>
          <div className="min-w-0"><dt className="text-[0.7rem] text-ink-soft">Customer</dt><dd className="truncate font-medium">{a.customer_name ?? '—'}</dd></div>
          <div className="min-w-0"><dt className="text-[0.7rem] text-ink-soft">Uploaded</dt><dd className="truncate font-medium" title={a.created_at}>{timeAgo(a.created_at)}</dd></div>
        </dl>
        <p className="whitespace-pre-wrap text-[0.86rem] text-ink-muted">{a.description}</p>
        {a.photos.length === 0 ? (
          <EmptyState icon={<Camera className="h-6 w-6" aria-hidden />} title="No Photos In This Upload" message={a.can_edit ? 'Add Photos To Complete It.' : undefined} />
        ) : (
          <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 sm:gap-2 lg:grid-cols-5">
            {a.photos.map((p, i) => (
              <li key={p.id} className="group relative aspect-square overflow-hidden rounded-xl bg-stone-100 ring-1 ring-inset ring-stone-200/70">
                <button type="button" onClick={() => setView(i)} className="block h-full w-full" aria-label={`Open Photo ${i + 1} Of ${a.photos.length}`}>
                  <img src={src(p.id, 'thumb')} alt={`Site Visit Photo ${i + 1}`} loading="lazy" decoding="async" className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
                </button>
                {a.can_edit && (
                  <button type="button" onClick={() => setConfirm(p.id)} aria-label={`Delete Photo ${i + 1}`}
                    className="absolute right-1 top-1 grid h-7 w-7 place-items-center rounded-full bg-black/60 text-white hover:bg-red-600 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100">
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200/70 pt-3">
          <p className="text-[0.75rem] text-ink-soft">{a.photos.length} {a.photos.length === 1 ? 'Photo' : 'Photos'}{showEmployee && !a.mine ? ` · By ${a.employee_name}` : ''}</p>
          {a.can_edit && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => setConfirm('album')} className="text-red-700 hover:text-red-800">Delete Upload</Button>
              <Button size="sm" variant="quiet" icon={<Pencil className="h-4 w-4" aria-hidden />} onClick={() => setEditing(true)}>Edit Details</Button>
              <Button size="sm" icon={<ImagePlus className="h-4 w-4" aria-hidden />} onClick={onAddPhotos}>Add Photos</Button>
            </div>
          )}
        </div>
      </div>
      {view !== null && <Lightbox photos={a.photos} index={view} onIndex={setView} onClose={() => setView(null)} caption={`${a.project_name} · ${formatDate(a.visit_date)}`} />}
      {editing && <EditDialog a={a} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} />}
      <ConfirmDialog open={confirm !== null} busy={m.busy} title={confirm === 'album' ? 'Delete This Upload?' : 'Delete This Photo?'}
        message={confirm === 'album' ? `All ${a.photos.length} Photos And The Details Of This Site Visit Upload Will Be Deleted Permanently.` : 'The Photo Will Be Deleted Permanently.'}
        confirmLabel="Delete" onCancel={() => setConfirm(null)} onConfirm={remove} />
    </Modal>
  );
}

// ------------------------------------------------------------------ full-screen viewer
function Lightbox({ photos, index, onIndex, onClose, caption }: { photos: Photo[]; index: number; onIndex: (i: number) => void; onClose: () => void; caption: string }) {
  const p = photos[index];
  const [loaded, setLoaded] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const go = useCallback((d: number) => onIndex((index + d + photos.length) % photos.length), [index, onIndex, photos.length]);
  useEffect(() => setLoaded(false), [p?.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (e.stopPropagation(), onClose());
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [go, onClose]);
  // preload neighbours so swiping feels instant
  useEffect(() => {
    [1, -1].forEach((d) => {
      const n = photos[(index + d + photos.length) % photos.length];
      if (n && n.id !== p.id) new Image().src = src(n.id, 'full');
    });
  }, [index, photos, p]);
  if (!p) return null;
  const onTouchStart = (e: TouchEvent) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY });
  const onTouchEnd = (e: TouchEvent) => {
    const t = touch.current;
    touch.current = null;
    if (!t) return;
    const dx = e.changedTouches[0].clientX - t.x;
    const dy = e.changedTouches[0].clientY - t.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
    else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) onClose();
  };
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Photo Viewer" className="fixed inset-0 z-[90] flex flex-col bg-black/95 text-white" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="flex items-center gap-2 px-3 py-2.5 sm:px-5" style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top))' }}>
        <p className="min-w-0 flex-1 truncate text-[0.82rem] text-white/80">{caption} · {index + 1} / {photos.length}</p>
        <a href={`${src(p.id, 'full')}?download=1`} className="grid h-10 w-10 place-items-center rounded-full text-white/85 hover:bg-white/10 hover:text-white" aria-label="Download Photo"><Download className="h-5 w-5" aria-hidden /></a>
        <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-full text-white/85 hover:bg-white/10 hover:text-white" aria-label="Close Viewer" autoFocus><X className="h-6 w-6" aria-hidden /></button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-3 sm:px-16" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {!loaded && <img src={src(p.id, 'thumb')} alt="" aria-hidden className="absolute max-h-full max-w-full object-contain opacity-60 blur-[2px]" />}
        <img key={p.id} src={src(p.id, 'full')} alt={`Photo ${index + 1} Of ${photos.length}`} onLoad={() => setLoaded(true)} className={cn('relative max-h-full max-w-full select-none object-contain transition-opacity duration-200', loaded ? 'opacity-100' : 'opacity-0')} draggable={false} />
        {!loaded && <Loader2 className="absolute h-8 w-8 animate-spin text-white/70" aria-hidden />}
        {photos.length > 1 && (
          <>
            <button type="button" onClick={() => go(-1)} className="absolute left-2 top-1/2 hidden h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 sm:grid" aria-label="Previous Photo"><ChevronLeft className="h-6 w-6" aria-hidden /></button>
            <button type="button" onClick={() => go(1)} className="absolute right-2 top-1/2 hidden h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 hover:bg-white/20 sm:grid" aria-label="Next Photo"><ChevronRight className="h-6 w-6" aria-hidden /></button>
          </>
        )}
      </div>
      {photos.length > 1 && (
        <div className="flex gap-1.5 overflow-x-auto px-3 pb-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          {photos.map((x, i) => (
            <button key={x.id} type="button" onClick={() => onIndex(i)} aria-label={`Photo ${i + 1}`} aria-current={i === index}
              className={cn('h-12 w-12 shrink-0 overflow-hidden rounded-lg ring-2 transition', i === index ? 'ring-white' : 'opacity-60 ring-transparent hover:opacity-100')}>
              <img src={src(x.id, 'thumb')} alt="" loading="lazy" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ edit details
function EditDialog({ a, onClose, onSaved }: { a: Album; onClose: () => void; onSaved: () => void }) {
  const o = useOptions();
  const { errors, busy, save } = useSave();
  const [v, setV] = useState({ project_id: String(a.project_id), visit_date: a.visit_date, customer_name: a.customer_name ?? '', description: a.description });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await save(() => adminApi.patch(`/visit-albums/${a.id}`, v), 'Details Saved.')) onSaved();
  };
  return (
    <Modal open onClose={onClose} title="Edit Upload Details">
      <form onSubmit={submit} className="space-y-3">
        <DetailFields v={v} set={(k, x) => setV((s) => ({ ...s, [k]: x }))} errors={errors} projects={idOptions(o.projects)} />
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function DetailFields({ v, set, errors, projects, employee }: { v: Record<string, string>; set: (k: string, v: string) => void; errors: Record<string, string>; projects: { value: string; label: string }[]; employee?: ReactNode }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Select label="Project" required value={v.project_id} onChange={(e) => set('project_id', e.target.value)} options={projects} placeholder="Choose A Project" error={errors.project_id} />
      <Input label="Site Visit Date" type="date" required value={v.visit_date} max={today()} onChange={(e) => set('visit_date', e.target.value)} error={errors.visit_date} />
      <Input label="Customer Name" value={v.customer_name} onChange={(e) => set('customer_name', e.target.value)} placeholder="Optional" error={errors.customer_name} autoComplete="off" />
      {employee}
      <Textarea label="Visit Description" required rows={3} className="sm:col-span-2" value={v.description} onChange={(e) => set('description', e.target.value)} error={errors.description}
        placeholder="What Was Shown, Who Attended, The Customer’s Feedback…" />
    </div>
  );
}

// ------------------------------------------------------------------ upload
interface Item { key: string; file: File; preview: string; state: 'ready' | 'compressing' | 'uploading' | 'done' | 'error'; progress: number; error?: string; size?: number }

function UploadDialog({ album, me, max, onClose, onDone }: { album: Album | null; me: ListData['me']; max: number; onClose: () => void; onDone: (albumId: number | null) => void }) {
  const o = useOptions();
  const toast = useToast();
  const [v, setV] = useState({ project_id: '', visit_date: today(), customer_name: '', description: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [albumId, setAlbumId] = useState<number | null>(album?.id ?? null);
  const pick = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const room = max - (album?.photos.length ?? 0);
  useEffect(() => () => items.forEach((i) => URL.revokeObjectURL(i.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const add = (files: FileList | null) => {
    if (!files?.length) return;
    const list = [...files].filter((f) => f.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp)$/i.test(f.name));
    if (list.length < files.length) toast('Only Image Files Can Be Added.', 'error');
    const free = room - items.length;
    if (list.length > free) toast(`An Upload Holds Up To ${max} Photos — ${Math.max(0, free)} More Can Be Added.`, 'error');
    setItems((s) => [...s, ...list.slice(0, Math.max(0, free)).map((file) => ({ key: `${file.name}-${file.size}-${Math.random()}`, file, preview: URL.createObjectURL(file), state: 'ready' as const, progress: 0 }))]);
  };
  const patch = (key: string, p: Partial<Item>) => setItems((s) => s.map((i) => (i.key === key ? { ...i, ...p } : i)));
  const pending = items.filter((i) => i.state !== 'done');
  const done = items.filter((i) => i.state === 'done').length;
  const overall = items.length ? items.reduce((t, i) => t + (i.state === 'done' ? 1 : i.state === 'uploading' ? i.progress : 0), 0) / items.length : 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pending.length) return toast('Add At Least One Photo.', 'error');
    setBusy(true);
    setErrors({});
    let id = albumId;
    try {
      if (!id) {
        const created = await adminApi.post<Album>('/visit-albums', v);
        id = created.id;
        setAlbumId(id);
      }
    } catch (err) {
      const x = err as { message: string; fields?: Record<string, string> };
      setErrors(x.fields ?? {});
      toast(x.message, 'error');
      setBusy(false);
      return;
    }
    let failed = 0;
    for (const it of pending) {
      try {
        patch(it.key, { state: 'compressing', error: undefined, progress: 0 });
        const c = await compressImage(it.file);
        patch(it.key, { state: 'uploading', size: c.main.size });
        await uploadBinary(`/visit-albums/${id}/photos`, new Blob([c.main, c.thumb]), {
          'X-Main-Length': String(c.main.size), 'X-File-Name': encodeURIComponent(it.file.name.slice(0, 150)), 'X-Original-Bytes': String(c.originalBytes),
        }, (p) => patch(it.key, { progress: p }));
        patch(it.key, { state: 'done', progress: 1 });
      } catch (err) {
        failed++;
        patch(it.key, { state: 'error', error: (err as Error).message });
      }
    }
    setBusy(false);
    if (failed) toast(`${failed} ${failed === 1 ? 'Photo' : 'Photos'} Could Not Be Uploaded — Tap Upload To Retry.`, 'error');
    else {
      toast(album ? 'Photos Added.' : 'Site Visit Photos Uploaded.');
      onDone(id);
    }
  };

  return (
    <Modal open onClose={() => !busy && (albumId && !album ? onDone(albumId) : onClose())} size="lg" drawer={false}
      title={album ? 'Add Photos' : 'Upload Site Visit Photos'} description={album ? `${album.project_name} · ${formatDate(album.visit_date)}` : 'Photos Are Compressed On Your Device Before Upload, So They Send Quickly Over Mobile Data.'}>
      <form onSubmit={submit} className="space-y-4">
        {!album && (
          <DetailFields v={v} set={(k, x) => setV((s) => ({ ...s, [k]: x }))} errors={errors} projects={idOptions(o.projects)}
            employee={
              <div className="min-w-0">
                <p className="mb-1 text-[0.8rem] font-medium text-ink">Employee</p>
                <div className="flex h-[2.35rem] items-center gap-2 rounded-plate border border-stone-200 bg-stone-50 px-3 text-sm text-ink-muted" aria-label="Employee (Filled In Automatically)">
                  <UserRound className="h-4 w-4 shrink-0 text-ink-soft" aria-hidden />
                  <span className="truncate">{me.name}{me.employee_code ? ` · ${me.employee_code}` : ''}</span>
                </div>
              </div>
            } />
        )}
        {albumId && !album && <p className="rounded-xl bg-amber-50 px-3 py-2 text-[0.8rem] text-amber-900 ring-1 ring-inset ring-amber-200">Details Saved. Retry The Photos That Failed, Or Close — The Upload Keeps The Photos That Succeeded.</p>}

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[0.8rem] font-medium">Photos <span className="font-normal text-ink-soft">({items.length} / {room})</span></p>
            {items.length > 0 && <p className="text-[0.75rem] text-ink-soft">{done} Of {items.length} Uploaded</p>}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" disabled={busy || items.length >= room} onClick={() => camera.current?.click()}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-brand-200 bg-white/70 px-3 py-4 text-center text-[0.82rem] font-semibold text-brand-700 hover:border-brand-400 hover:bg-white disabled:opacity-50 sm:hidden">
              <Camera className="h-6 w-6" aria-hidden /> Take Photo
            </button>
            <button type="button" disabled={busy || items.length >= room} onClick={() => pick.current?.click()}
              className="col-span-1 flex flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-brand-200 bg-white/70 px-3 py-4 text-center text-[0.82rem] font-semibold text-brand-700 hover:border-brand-400 hover:bg-white disabled:opacity-50 sm:col-span-2 sm:py-6"
              onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!busy) add(e.dataTransfer.files); }}>
              <ImagePlus className="h-6 w-6" aria-hidden />
              <span>Choose Photos</span>
              <span className="hidden text-[0.72rem] font-normal text-ink-soft sm:block">Or Drop Them Here · JPEG, PNG, WebP, HEIC</span>
            </button>
          </div>
          <input ref={pick} type="file" accept="image/*" multiple className="sr-only" tabIndex={-1} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
          <input ref={camera} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />

          {items.length > 0 && (
            <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
              {items.map((it) => (
                <li key={it.key} className="relative aspect-square overflow-hidden rounded-xl bg-stone-100 ring-1 ring-inset ring-stone-200/70">
                  <img src={it.preview} alt={it.file.name} className="h-full w-full object-cover" />
                  {it.state !== 'ready' && (
                    <span className={cn('absolute inset-0 grid place-items-center text-white', it.state === 'done' ? 'bg-emerald-700/35' : it.state === 'error' ? 'bg-red-900/55' : 'bg-black/45')}>
                      {it.state === 'done' ? <CheckCircle2 className="h-7 w-7" aria-label="Uploaded" /> : it.state === 'error' ? <AlertTriangle className="h-6 w-6" aria-label="Failed" /> : <Loader2 className="h-6 w-6 animate-spin" aria-label={it.state === 'compressing' ? 'Compressing' : 'Uploading'} />}
                    </span>
                  )}
                  {it.state === 'uploading' && <span className="absolute inset-x-0 bottom-0 h-1 bg-white/40"><span className="block h-full bg-white" style={{ width: `${Math.round(it.progress * 100)}%` }} /></span>}
                  {it.size && it.state === 'done' && <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1 text-[0.62rem] text-white">{formatSize(it.size)}</span>}
                  {it.error && <span className="absolute inset-x-1 bottom-1 line-clamp-2 rounded bg-black/70 px-1 text-[0.6rem] leading-tight text-white" title={it.error}>{it.error}</span>}
                  {!busy && it.state !== 'done' && (
                    <button type="button" onClick={() => { URL.revokeObjectURL(it.preview); setItems((s) => s.filter((x) => x.key !== it.key)); }} aria-label={`Remove ${it.file.name}`}
                      className="absolute right-1 top-1 grid h-7 w-7 place-items-center rounded-full bg-black/60 text-white hover:bg-red-600"><X className="h-4 w-4" aria-hidden /></button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {busy && (
          <div className="h-1.5 overflow-hidden rounded-full bg-stone-200" role="progressbar" aria-valuenow={Math.round(overall * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Upload Progress">
            <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-gold transition-[width]" style={{ width: `${Math.round(overall * 100)}%` }} />
          </div>
        )}
        <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-end gap-2 border-t border-stone-200/70 bg-white px-1 pb-1 pt-3">
          <Button variant="ghost" disabled={busy} onClick={() => (albumId && !album ? onDone(albumId) : onClose())}>{albumId && !album ? 'Close' : 'Cancel'}</Button>
          <Button type="submit" loading={busy} icon={<ImagePlus className="h-4 w-4" aria-hidden />} disabled={!pending.length}>
            {busy ? 'Uploading…' : `Upload ${pending.length || ''} ${pending.length === 1 ? 'Photo' : 'Photos'}`.replace('  ', ' ')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

