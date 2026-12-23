import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from './config.js';
import { HttpError } from './errors.js';

const JSON_LIMIT = 1024 * 1024;

/** Request wrapper with lazy, size-limited body parsing. */
export class Req {
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  params: Record<string, string> = {};
  private body: Record<string, unknown> | null = null;

  constructor(public readonly raw: IncomingMessage, public readonly res: ServerResponse) {
    this.method = (raw.method ?? 'GET').toUpperCase();
    this.url = new URL(raw.url ?? '/', 'http://localhost');
    this.path = '/' + this.url.pathname.replace(/^\/+|\/+$/g, '');
  }

  query(key: string, fallback = ''): string {
    return (this.url.searchParams.get(key) ?? fallback).trim();
  }

  queryInt(key: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
    const v = Number.parseInt(this.url.searchParams.get(key) ?? '', 10);
    return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  }

  header(name: string): string | undefined {
    const v = this.raw.headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  }

  ip(): string {
    if (config.trustProxy) {
      // The LAST entry is the one added by our own proxy; earlier entries can be forged by the client.
      const fwd = this.header('x-forwarded-for')?.split(',').pop()?.trim();
      if (fwd && /^[\d.:a-f]+$/i.test(fwd)) return fwd;
    }
    return (this.raw.socket.remoteAddress ?? '0.0.0.0').replace(/^::ffff:/, '');
  }

  userAgent(): string {
    return (this.header('user-agent') ?? '').slice(0, 255);
  }

  cookie(name: string): string | undefined {
    for (const part of (this.header('cookie') ?? '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return undefined;
  }

  isUnsafe(): boolean {
    return !['GET', 'HEAD', 'OPTIONS'].includes(this.method);
  }

  private rawCache: Buffer | null = null;

  /** The exact request bytes (≤1 MB), read once — webhooks verify their signature over these. */
  async rawBody(limit = JSON_LIMIT): Promise<Buffer> {
    if (this.rawCache) return this.rawCache;
    const declared = Number(this.header('content-length') ?? 0);
    if (declared > limit) throw new HttpError(413, 'The Request Is Too Large.');
    return (this.rawCache = await readBody(this.raw, limit));
  }

  /** Reads and parses the JSON body once (≤1 MB). File uploads are not accepted anywhere in the CRM. */
  async json(): Promise<Record<string, unknown>> {
    if (this.body) return this.body;
    const type = this.header('content-type') ?? '';
    if (type.includes('multipart/form-data')) throw new HttpError(415, 'File uploads are not accepted.');
    const raw = await this.rawBody();
    if (!raw.length) return (this.body = {});
    try {
      const parsed = JSON.parse(raw.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return (this.body = parsed as Record<string, unknown>);
    } catch {
      throw new HttpError(400, 'The request body is not valid JSON.');
    }
  }

  async input<T = unknown>(key: string, fallback?: T): Promise<T> {
    const b = await this.json();
    return (b[key] ?? fallback) as T;
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'The request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Marker returned by handlers that wrote the response themselves (file downloads). */
export const HANDLED = Symbol('handled');

export function sendJson(res: ServerResponse, data: unknown, status = 200): void {
  if (res.headersSent) return;
  const body = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (!res.hasHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

export function sendError(res: ServerResponse, e: HttpError): void {
  const body: Record<string, unknown> = { error: e.message };
  if (Object.keys(e.fields).length) body.fields = e.fields;
  if (e.code) body.code = e.code;
  sendJson(res, body, e.status);
}

export function setCookie(res: ServerResponse, name: string, value: string, opts: { maxAge: number; secure: boolean }): void {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`];
  if (opts.secure) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(Array.isArray(prev) ? prev : prev ? [String(prev)] : []), parts.join('; ')]);
}
