import * as Audit from '../core/audit.js';
import { can } from '../core/auth.js';
import { currentUser, type AdminUser } from '../core/context.js';
import { all, insert, one, run, transaction, value, type Params, type Row } from '../core/db.js';
import { isValidDate, todayIst } from '../core/dates.js';
import { HttpError } from '../core/errors.js';
import { HANDLED, type Req } from '../core/http.js';
import { hit } from '../core/rateLimiter.js';
import * as ListQuery from '../services/listQuery.js';
import * as Store from '../services/photoStore.js';

/**
 * Site Visit Images: an upload ("album") = project + visit date + optional customer + the employee who uploaded it +
 * description + up to 30 photos.
 *   visit_photos.upload    create uploads; see, edit and delete only one's own
 *   visit_photos.view_all  see every employee's uploads (Management)
 *   visit_photos.manage    see, edit and delete every upload (Managers / Admin)
 * Images are only ever served through this controller after the same check.
 */
const MAX_PHOTOS = 30;
const MAX_MAIN = 8 * 1024 * 1024;
const MAX_THUMB = 1024 * 1024;

const me = () => currentUser()!;
const canUpload = (u: AdminUser) => can(u, 'visit_photos.upload') || can(u, 'visit_photos.manage');
const viewAll = (u: AdminUser) => can(u, 'visit_photos.view_all') || can(u, 'visit_photos.manage');
const anyAccess = (u: AdminUser) => canUpload(u) || viewAll(u);
const canEdit = (u: AdminUser, a: Row) => can(u, 'visit_photos.manage') || (can(u, 'visit_photos.upload') && Number(a.created_by) === u.id);
const canSee = (u: AdminUser, a: Row) => viewAll(u) || Number(a.created_by) === u.id;

function guard() {
  if (!anyAccess(me())) throw HttpError.forbidden();
}

async function album(id: unknown): Promise<Row> {
  const a = await one('SELECT * FROM visit_albums WHERE id = :id AND deleted_at IS NULL', { id: Number(id) || 0 });
  if (!a || !canSee(me(), a)) throw HttpError.notFound('Upload');
  return a;
}

const SELECT = `SELECT a.id, a.project_id, a.visit_date, a.customer_name, a.customer_id, a.lead_id, a.site_visit_id, a.description, a.created_by, a.created_at, a.updated_at,
    p.name AS project_name, u.name AS employee_name, e.employee_code, e.designation AS employee_designation, c.name AS linked_customer_name,
    (SELECT COUNT(*) FROM visit_photos ph WHERE ph.album_id = a.id) AS photo_count
  FROM visit_albums a JOIN projects p ON p.id = a.project_id JOIN users u ON u.id = a.created_by
  LEFT JOIN employees e ON e.user_id = a.created_by AND e.deleted_at IS NULL LEFT JOIN customers c ON c.id = a.customer_id`;

async function photosFor(ids: number[]): Promise<Map<number, Row[]>> {
  const map = new Map<number, Row[]>();
  if (!ids.length) return map;
  const rows = await all(`SELECT id, album_id, width, height, bytes, original_name, created_at FROM visit_photos WHERE album_id IN (${ids.map(Number).join(',')}) ORDER BY sort_order, id`);
  for (const r of rows) {
    const k = Number(r.album_id);
    map.set(k, [...(map.get(k) ?? []), { id: Number(r.id), width: Number(r.width), height: Number(r.height), bytes: Number(r.bytes), name: r.original_name, created_at: r.created_at }]);
  }
  return map;
}

function present(a: Row, photos: Row[]) {
  const u = me();
  return {
    id: Number(a.id), project_id: Number(a.project_id), project_name: a.project_name, visit_date: String(a.visit_date).slice(0, 10),
    customer_name: a.customer_name ?? a.linked_customer_name ?? null, customer_id: a.customer_id === null ? null : Number(a.customer_id),
    lead_id: a.lead_id === null ? null : Number(a.lead_id), site_visit_id: a.site_visit_id === null ? null : Number(a.site_visit_id),
    description: a.description, created_by: Number(a.created_by), employee_name: a.employee_name, employee_code: a.employee_code ?? null,
    employee_designation: a.employee_designation ?? null, created_at: a.created_at, updated_at: a.updated_at,
    photo_count: Number(a.photo_count ?? photos.length), photos, can_edit: canEdit(u, a), mine: Number(a.created_by) === u.id,
  };
}

/** GET /admin/visit-albums — the gallery, newest visit first; filters: project, employee, from/to (visit date), q. */
export async function index(req: Req) {
  guard();
  const u = me();
  const where = ['a.deleted_at IS NULL'];
  const params: Params = {};
  if (!viewAll(u)) {
    where.push('a.created_by = :me');
    params.me = u.id;
  } else {
    ListQuery.intFilter(req, 'employee', 'a.created_by', where, params);
  }
  ListQuery.intFilter(req, 'project', 'a.project_id', where, params);
  const from = req.query('from');
  const to = req.query('to');
  if (from && !isValidDate(from)) throw HttpError.validation({ from: 'Choose A Valid Date.' });
  if (to && !isValidDate(to)) throw HttpError.validation({ to: 'Choose A Valid Date.' });
  if (from) (where.push('a.visit_date >= :from'), (params.from = from));
  if (to) (where.push('a.visit_date <= :to'), (params.to = to));
  ListQuery.search(req, ['a.description', 'a.customer_name', 'p.name', 'u.name'], where, params);
  const sort = req.query('sort') === 'uploaded' ? 'a.created_at DESC, a.id DESC' : 'a.visit_date DESC, a.id DESC';
  const page = await ListQuery.paginate(req, SELECT, where, params, sort);
  const photos = await photosFor(page.items.map((r) => Number(r.id)));
  const whereSql = where.join(' AND ');
  const totals = await one(`SELECT COUNT(DISTINCT a.id) AS uploads, COUNT(ph.id) AS photos, COUNT(DISTINCT a.created_by) AS employees
      FROM visit_albums a JOIN projects p ON p.id = a.project_id JOIN users u ON u.id = a.created_by LEFT JOIN visit_photos ph ON ph.album_id = a.id WHERE ${whereSql}`, params);
  const employee = await one(`SELECT u.name, e.employee_code, e.designation FROM users u LEFT JOIN employees e ON e.user_id = u.id AND e.deleted_at IS NULL WHERE u.id = :id`, { id: u.id });
  return {
    ...page,
    items: page.items.map((a) => present(a, photos.get(Number(a.id)) ?? [])),
    totals: { uploads: Number(totals?.uploads ?? 0), photos: Number(totals?.photos ?? 0), employees: Number(totals?.employees ?? 0) },
    // who is uploading (shown read-only on the form) and what this user may do
    me: { id: u.id, name: employee?.name ?? u.name, employee_code: employee?.employee_code ?? null, designation: employee?.designation ?? null },
    access: { upload: canUpload(u), view_all: viewAll(u), manage: can(u, 'visit_photos.manage') },
    employees: viewAll(u)
      ? (await all('SELECT DISTINCT u.id, u.name FROM visit_albums a JOIN users u ON u.id = a.created_by WHERE a.deleted_at IS NULL ORDER BY u.name')).map((r) => ({ id: Number(r.id), name: r.name }))
      : [],
    max_photos: MAX_PHOTOS,
  };
}

async function render(id: number) {
  const row = await one(`${SELECT} WHERE a.id = :id`, { id });
  return present(row!, (await photosFor([id])).get(id) ?? []);
}

export async function show(req: Req) {
  guard();
  const a = await album(req.params.id);
  return render(Number(a.id));
}

async function validate(body: Record<string, unknown>, partial: boolean) {
  const errors: Record<string, string> = {};
  const out: Record<string, unknown> = {};
  const has = (k: string) => !partial || k in body;
  if (has('project_id')) {
    const pid = Number(body.project_id);
    if (!pid || !(await value('SELECT 1 FROM projects WHERE id = :id AND deleted_at IS NULL', { id: pid }))) errors.project_id = 'Choose A Project.';
    else out.project_id = pid;
  }
  if (has('visit_date')) {
    const d = String(body.visit_date ?? '');
    if (!isValidDate(d)) errors.visit_date = 'Choose The Site Visit Date.';
    else if (d > todayIst()) errors.visit_date = 'The Visit Date Can’t Be In The Future.';
    else if (d < todayIst(-730)) errors.visit_date = 'Choose A Date Within The Last Two Years.';
    else out.visit_date = d;
  }
  if (has('customer_name')) {
    const c = String(body.customer_name ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    if (c.length > 120) errors.customer_name = 'Keep The Name Under 120 Characters.';
    else out.customer_name = c || null;
  }
  for (const [k, table] of [['customer_id', 'customers'], ['lead_id', 'leads'], ['site_visit_id', 'site_visits']] as const) {
    if (!has(k)) continue;
    const v = body[k];
    if (v === null || v === '' || v === undefined) out[k] = null;
    else if (!Number(v) || !(await value(`SELECT 1 FROM ${table} WHERE id = :id AND deleted_at IS NULL`, { id: Number(v) }))) errors[k] = 'Choose From The List.';
    else out[k] = Number(v);
  }
  if (has('description')) {
    const d = String(body.description ?? '').replace(/<[^>]*>/g, '').trim();
    if (d.length < 3) errors.description = 'Describe The Visit In A Few Words.';
    else if (d.length > 2000) errors.description = 'Keep The Description Under 2,000 Characters.';
    else out.description = d;
  }
  if (Object.keys(errors).length) throw HttpError.validation(errors);
  return out;
}

/** POST /admin/visit-albums — the uploader is always the signed-in user. Photos follow, one request each. */
export async function create(req: Req) {
  const u = me();
  if (!canUpload(u)) throw HttpError.forbidden();
  const data = await validate(await req.json(), false);
  const id = await insert('visit_albums', { ...data, created_by: u.id });
  const project = await value('SELECT name FROM projects WHERE id = :id', { id: data.project_id });
  await Audit.log('created', 'visit_photos', String(id), `Created Site Visit Upload #${id} (${project}, ${data.visit_date})`);
  return render(id);
}

export async function update(req: Req) {
  const u = me();
  guard();
  const a = await album(req.params.id);
  if (!canEdit(u, a)) throw HttpError.forbidden();
  const data = await validate(await req.json(), true);
  if (Object.keys(data).length) {
    await run(`UPDATE visit_albums SET ${Object.keys(data).map((k) => `${k} = :${k}`).join(', ')}, updated_by = :u, updated_at = NOW() WHERE id = :id`, { ...data, u: u.id, id: a.id });
    await Audit.log('updated', 'visit_photos', String(a.id), `Edited Site Visit Upload #${a.id}`, Audit.diff(a, data));
  }
  return render(Number(a.id));
}

export async function destroy(req: Req) {
  const u = me();
  guard();
  const a = await album(req.params.id);
  if (!canEdit(u, a)) throw HttpError.forbidden();
  const photos = await all('SELECT storage, file_key, thumb_key FROM visit_photos WHERE album_id = :id', { id: a.id });
  await transaction(async () => {
    await run('DELETE FROM visit_photos WHERE album_id = :id', { id: a.id });
    await run('UPDATE visit_albums SET deleted_at = NOW(), updated_by = :u WHERE id = :id', { id: a.id, u: u.id });
  });
  for (const p of photos) {
    await Store.remove(p.storage, p.file_key);
    await Store.remove(p.storage, p.thumb_key);
  }
  await Audit.log('deleted', 'visit_photos', String(a.id), `Deleted Site Visit Upload #${a.id} With ${photos.length} Photo(s)`);
  return { ok: true };
}

/**
 * POST /admin/visit-albums/{id}/photos — one image per request, sent as raw bytes: the compressed image followed by its
 * thumbnail. Headers: X-Main-Length (bytes of the image; the rest is the thumbnail), X-File-Name, X-Original-Bytes.
 */
export async function upload(req: Req) {
  const u = me();
  guard();
  const a = await album(req.params.id);
  if (!canEdit(u, a)) throw HttpError.forbidden();
  await hit(`visit-photo-upload:${u.id}`, 400, 3600, 'Too Many Uploads In The Last Hour. Try Again Later.');
  const count = Number(await value('SELECT COUNT(*) FROM visit_photos WHERE album_id = :id', { id: a.id }));
  if (count >= MAX_PHOTOS) throw new HttpError(422, `An Upload Can Hold Up To ${MAX_PHOTOS} Photos. Start A New Upload For More.`);
  const raw = await req.rawBody(MAX_MAIN + MAX_THUMB + 1024);
  const mainLen = Number(req.header('x-main-length') ?? raw.length);
  if (!Number.isInteger(mainLen) || mainLen <= 0 || mainLen > raw.length) throw new HttpError(400, 'The Upload Was Incomplete. Try Again.');
  if (mainLen > MAX_MAIN) throw new HttpError(413, 'This Photo Is Too Large Even After Compression (8 MB Max).');
  if (raw.length - mainLen > MAX_THUMB) throw new HttpError(413, 'The Thumbnail Is Too Large.');
  let prepared: Store.Prepared;
  try {
    prepared = await Store.prepare(raw.subarray(0, mainLen), raw.length > mainLen ? raw.subarray(mainLen) : null);
  } catch (e) {
    throw new HttpError(422, (e as Error).message);
  }
  let name = '';
  try {
    name = decodeURIComponent(req.header('x-file-name') ?? '');
  } catch {
    name = '';
  }
  name = name.replace(/[^\p{L}\p{N} ._()-]/gu, '').slice(0, 160);
  const storage = Store.driver();
  const fileKey = Store.newKey(prepared.mainMime);
  const thumbKey = prepared.thumb ? Store.newKey(prepared.thumbMime!, true) : null;
  await Store.put(storage, fileKey, prepared.main);
  if (thumbKey && prepared.thumb) await Store.put(storage, thumbKey, prepared.thumb);
  try {
    const id = await insert('visit_photos', {
      album_id: a.id, storage, file_key: fileKey, thumb_key: thumbKey, mime: prepared.mainMime, thumb_mime: prepared.thumbMime, width: prepared.width, height: prepared.height,
      bytes: prepared.main.length, thumb_bytes: prepared.thumb?.length ?? null, original_name: name || null,
      original_bytes: Number(req.header('x-original-bytes')) > 0 ? Math.min(2_000_000_000, Number(req.header('x-original-bytes'))) : null, sort_order: count, created_by: u.id,
    });
    await run('UPDATE visit_albums SET updated_at = NOW() WHERE id = :id', { id: a.id });
    return { id, width: prepared.width, height: prepared.height, bytes: prepared.main.length, optimized_on_server: prepared.reencoded };
  } catch (e) {
    await Store.remove(storage, fileKey);
    await Store.remove(storage, thumbKey);
    throw e;
  }
}

export async function destroyPhoto(req: Req) {
  const u = me();
  guard();
  const p = await one('SELECT * FROM visit_photos WHERE id = :id', { id: Number(req.params.id) || 0 });
  if (!p) throw HttpError.notFound('Photo');
  const a = await album(p.album_id);
  if (!canEdit(u, a)) throw HttpError.forbidden();
  await run('DELETE FROM visit_photos WHERE id = :id', { id: p.id });
  await Store.remove(p.storage, p.file_key);
  await Store.remove(p.storage, p.thumb_key);
  await run('UPDATE visit_albums SET updated_by = :u, updated_at = NOW() WHERE id = :id', { id: a.id, u: u.id });
  await Audit.log('deleted', 'visit_photos', String(a.id), `Removed A Photo From Site Visit Upload #${a.id}`);
  return { ok: true };
}

/** GET /admin/visit-photos/{id}/{thumb|full} — streams the image after the same permission check as the album. */
export async function file(req: Req) {
  guard();
  const variant = req.params.variant;
  if (variant !== 'thumb' && variant !== 'full') throw HttpError.notFound('Photo');
  const p = await one('SELECT * FROM visit_photos WHERE id = :id', { id: Number(req.params.id) || 0 });
  if (!p) throw HttpError.notFound('Photo');
  await album(p.album_id); // 404 unless this user may see it
  const useThumb = variant === 'thumb' && p.thumb_key;
  const key = useThumb ? p.thumb_key : p.file_key;
  const mime = useThumb ? p.thumb_mime : p.mime;
  const etag = `"${key.replace(/[^a-f0-9]/g, '').slice(-32)}"`;
  const res = req.res;
  if (req.header('if-none-match') === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, max-age=604800, immutable' }).end();
    return HANDLED;
  }
  const data = await Store.get(p.storage, key);
  if (!data) throw HttpError.notFound('Photo file');
  const download = req.query('download') === '1';
  const ext = mime === 'image/webp' ? 'webp' : mime === 'image/png' ? 'png' : 'jpg';
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': data.length,
    'Cache-Control': 'private, max-age=604800, immutable',
    ETag: etag,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...(download ? { 'Content-Disposition': `attachment; filename="site-visit-${p.album_id}-${p.id}.${ext}"` } : {}),
  });
  res.end(data);
  return HANDLED;
}
