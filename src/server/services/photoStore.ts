import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../core/config.js';
import { run, value } from '../core/db.js';

/**
 * Private storage for site visit images. Nothing is ever placed in public/: every image is served by the API after a
 * permission check.
 *   PHOTO_STORAGE=disk (default)  files under <STORAGE_DIR>/site-visit-photos/YYYY/MM/<random>.webp
 *   PHOTO_STORAGE=database        bytes in the visit_photo_blobs table (backed up with the database)
 * File names are random (192 bits) and never derived from user input.
 */
export type Driver = 'disk' | 'database';
export const driver = (): Driver => (process.env.PHOTO_STORAGE === 'database' ? 'database' : 'disk');

const root = () => path.join(config.storageDir, 'site-visit-photos');
const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };

function diskPath(key: string): string {
  if (!/^\d{4}\/\d{2}\/[a-f0-9]{48}(-t)?\.(webp|jpg|png)$/.test(key)) throw new Error('Invalid file key');
  return path.join(root(), key);
}

export function newKey(mime: string, thumb = false): string {
  const d = new Date(Date.now() + 5.5 * 3600e3);
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomBytes(24).toString('hex')}${thumb ? '-t' : ''}.${EXT[mime] ?? 'bin'}`;
}

export async function put(storage: Driver, key: string, data: Buffer): Promise<void> {
  if (storage === 'database') {
    await run('INSERT INTO visit_photo_blobs (file_key, data) VALUES (:k, :d) ON CONFLICT (file_key) DO UPDATE SET data = EXCLUDED.data', { k: key, d: data });
    return;
  }
  const file = diskPath(key);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o750 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, data, { mode: 0o640 });
  await rename(tmp, file); // atomic: a half-written file is never served
}

export async function get(storage: Driver, key: string): Promise<Buffer | null> {
  if (storage === 'database') {
    const v = await value<Buffer>('SELECT data FROM visit_photo_blobs WHERE file_key = :k', { k: key });
    return v ? Buffer.from(v) : null;
  }
  try {
    return await readFile(diskPath(key));
  } catch {
    return null;
  }
}

export async function remove(storage: Driver, key: string | null | undefined): Promise<void> {
  if (!key) return;
  if (storage === 'database') {
    await run('DELETE FROM visit_photo_blobs WHERE file_key = :k', { k: key });
    return;
  }
  await unlink(diskPath(key)).catch(() => undefined);
}

// ------------------------------------------------------------------ image checks & optimisation
/** Identifies the format from the file's first bytes (the Content-Type header is never trusted). */
export function sniff(buf: Buffer): 'image/webp' | 'image/jpeg' | 'image/png' | null {
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  return null;
}

/** Pixel size from the image header (PNG IHDR, JPEG SOFn, WebP VP8/VP8L/VP8X). */
export function dimensions(buf: Buffer, mime: string): { width: number; height: number } | null {
  try {
    if (mime === 'image/png') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mime === 'image/webp') {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      return null;
    }
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  } catch {
    /* fall through */
  }
  return null;
}

type Sharp = (input: Buffer, opts?: Record<string, unknown>) => any;
let sharpMod: Sharp | null | undefined;
async function loadSharp(): Promise<Sharp | null> {
  if (sharpMod !== undefined) return sharpMod;
  try {
    const m: any = await import('sharp' as string);
    sharpMod = (m.default ?? m) as Sharp;
  } catch {
    sharpMod = null;
  }
  return sharpMod;
}

export interface Prepared { main: Buffer; mainMime: string; thumb: Buffer | null; thumbMime: string | null; width: number; height: number; reencoded: boolean }

/**
 * Browsers already shrink and re-encode every photo before upload (WebP/JPEG, longest side 2048px, which also drops
 * EXIF data such as GPS). When the optional `sharp` package is installed the server does it again authoritatively:
 * auto-rotate, resize, strip all metadata and write WebP plus a 480px thumbnail.
 */
export async function prepare(main: Buffer, thumb: Buffer | null): Promise<Prepared> {
  const mainMime = sniff(main);
  if (!mainMime) throw new Error('Only JPEG, PNG or WebP images can be uploaded.');
  const thumbMime = thumb ? sniff(thumb) : null;
  if (thumb && !thumbMime) throw new Error('The thumbnail is not a valid image.');
  const sharp = await loadSharp();
  if (sharp) {
    try {
      const img = sharp(main, { failOn: 'error', limitInputPixels: 50_000_000 }).rotate();
      const out = await img.resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80, effort: 4 }).toBuffer({ resolveWithObject: true });
      const t = await sharp(main, { failOn: 'error', limitInputPixels: 50_000_000 }).rotate().resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).webp({ quality: 70 }).toBuffer();
      return { main: out.data, mainMime: 'image/webp', thumb: t, thumbMime: 'image/webp', width: out.info.width, height: out.info.height, reencoded: true };
    } catch {
      throw new Error('This image could not be read. Try another photo.');
    }
  }
  const dim = dimensions(main, mainMime);
  if (!dim || dim.width < 1 || dim.height < 1 || dim.width > 10000 || dim.height > 10000) throw new Error('This image could not be read. Try another photo.');
  return { main, mainMime, thumb, thumbMime, width: dim.width, height: dim.height, reencoded: false };
}
