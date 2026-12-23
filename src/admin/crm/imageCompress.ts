/**
 * Shrinks a photo in the browser before upload: longest side 2048px (thumbnail 480px), WebP (JPEG where the browser
 * can't write WebP), orientation applied. Re-drawing on a canvas also drops EXIF data such as the GPS position.
 * A 4–8 MB phone photo typically becomes 250–600 KB, so uploads are fast on mobile data.
 */
export interface Compressed { main: Blob; thumb: Blob; width: number; height: number; originalBytes: number }

const MAX_SIDE = 2048;
const THUMB_SIDE = 480;

async function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    } catch {
      /* fall back to <img> (older Safari) */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error('This File Isn’t A Photo The Browser Can Read. Use JPEG, PNG, WebP Or HEIC Saved As JPEG.');
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function render(src: ImageBitmap | HTMLImageElement, side: number, quality: number): Promise<{ blob: Blob; width: number; height: number }> {
  const w0 = 'naturalWidth' in src ? src.naturalWidth : src.width;
  const h0 = 'naturalHeight' in src ? src.naturalHeight : src.height;
  const scale = Math.min(1, side / Math.max(w0, h0));
  const width = Math.max(1, Math.round(w0 * scale));
  const height = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#fff'; // transparent PNGs get a white background, not black
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src as CanvasImageSource, 0, 0, width, height);
  let blob = await toBlob(canvas, 'image/webp', quality);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', quality + 0.04);
  if (!blob) throw new Error('This Photo Could Not Be Compressed. Try Another One.');
  canvas.width = canvas.height = 0; // free memory on phones
  return { blob, width, height };
}

export async function compressImage(file: File): Promise<Compressed> {
  if (file.size > 40 * 1024 * 1024) throw new Error('This File Is Larger Than 40 MB.');
  const src = await decode(file);
  try {
    const main = await render(src, MAX_SIDE, 0.8);
    const thumb = await render(src, THUMB_SIDE, 0.7);
    return { main: main.blob, thumb: thumb.blob, width: main.width, height: main.height, originalBytes: file.size };
  } finally {
    if ('close' in src) src.close();
  }
}

export const formatSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
