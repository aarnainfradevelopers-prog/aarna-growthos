import type { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { handle } from '../app.js';

/**
 * Bridges Next.js route handlers (Web Request → Response) to the API's request/response objects.
 *
 * The API code was written against Node's http module (headers, cookies, streamed file downloads). Rather than rewrite every endpoint, each route handler wraps the incoming Request in an object with the
 * same shape as IncomingMessage, and collects what the API writes into a stream-backed response object, which then
 * becomes the body of the Web Response. Business logic, validation, auth and CSRF checks are unchanged.
 */

/** Header set by server.js from the real socket address (any client-supplied copy is removed first). */
export const CLIENT_IP_HEADER = 'x-aarna-client-ip';

class ResponseCollector extends PassThrough {
  statusCode = 200;
  statusMessage = '';
  private headers = new Map<string, string | string[]>();
  private sent = false;
  private resolveStart!: () => void;
  /** Resolves as soon as the first byte (or the end) is written, so streamed downloads can start at once. */
  readonly started = new Promise<void>((r) => (this.resolveStart = r));

  get headersSent(): boolean {
    return this.sent;
  }
  private markSent() {
    if (!this.sent) {
      this.sent = true;
      this.resolveStart();
    }
  }
  setHeader(name: string, value: string | number | readonly string[]): this {
    this.headers.set(name.toLowerCase(), Array.isArray(value) ? [...value].map(String) : String(value));
    return this;
  }
  getHeader(name: string): string | string[] | undefined {
    return this.headers.get(name.toLowerCase());
  }
  hasHeader(name: string): boolean {
    return this.headers.has(name.toLowerCase());
  }
  removeHeader(name: string): void {
    this.headers.delete(name.toLowerCase());
  }
  getHeaders(): Record<string, string | string[]> {
    return Object.fromEntries(this.headers);
  }
  writeHead(status: number, a?: string | Record<string, string | number | string[]>, b?: Record<string, string | number | string[]>): this {
    this.statusCode = status;
    const headers = typeof a === 'object' ? a : b;
    for (const [k, v] of Object.entries(headers ?? {})) this.setHeader(k, v as string);
    return this;
  }
  flushHeaders(): void {
    this.markSent();
  }
  override write(chunk: unknown, encoding?: unknown, cb?: unknown): boolean {
    this.markSent();
    return super.write(chunk as never, encoding as never, cb as never);
  }
  override end(chunk?: unknown, encoding?: unknown, cb?: unknown): this {
    this.markSent();
    if (chunk === undefined || chunk === null) return super.end(cb as never);
    return super.end(chunk as never, encoding as never, cb as never);
  }

  toHeaders(): Headers {
    const h = new Headers();
    for (const [k, v] of this.headers) {
      // Content-Length is recomputed by the platform; a wrong one would truncate or hang the response.
      if (k === 'content-length' || k === 'transfer-encoding' || k === 'connection') continue;
      for (const one of Array.isArray(v) ? v : [v]) h.append(k, one);
    }
    return h;
  }
}

function toIncoming(request: Request): IncomingMessage {
  const url = new URL(request.url);
  const body = request.body && !['GET', 'HEAD'].includes(request.method) ? Readable.fromWeb(request.body as never) : Readable.from([]);
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => {
    headers[k] = v;
  });
  const remote = headers[CLIENT_IP_HEADER] || '127.0.0.1';
  delete headers[CLIENT_IP_HEADER];
  return Object.assign(body, {
    method: request.method,
    url: url.pathname + url.search,
    headers,
    httpVersion: '1.1',
    socket: { remoteAddress: remote },
    connection: { remoteAddress: remote },
  }) as unknown as IncomingMessage;
}

const NO_BODY = new Set([101, 204, 205, 304]);

/** Runs a request through the API and returns the Web Response for Next.js. */
export async function nodeHandler(request: Request): Promise<Response> {
  const raw = toIncoming(request);
  const res = new ResponseCollector();
  const done = handle(raw, res as unknown as ServerResponse).catch((e) => {
    // handle() reports its own errors; this only fires on a bug in error handling itself.
    console.error('[aarna] request failed:', e);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('The server could not complete this request.');
    } else res.destroy();
  });
  // Wait until the API has finished, or has started streaming a file (downloads may be large).
  await Promise.race([done, res.started]);
  await Promise.resolve();
  const status = res.statusCode;
  const headers = res.toHeaders();
  if (request.method === 'HEAD' || NO_BODY.has(status)) {
    res.resume();
    return new Response(null, { status, headers });
  }
  return new Response(Readable.toWeb(res) as unknown as ReadableStream, { status, headers });
}
