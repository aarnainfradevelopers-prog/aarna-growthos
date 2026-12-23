import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from './core/config.js';
import { als } from './core/context.js';
import { describeDbError } from './core/db.js';
import { handleSetup } from './services/setup.js';
import { HttpError } from './core/errors.js';
import { Req, sendError, sendJson } from './core/http.js';
import { buildRouter } from './routes.js';

const router = buildRouter();

function securityHeaders(res: ServerResponse, api: boolean): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (config.siteUrl.startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (api) {
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  } else {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }
}

/**
 * Handles the non-page addresses: /api/*, /setup, /setup-admin and /robots.txt.
 * Next.js route handlers pass requests here through src/server/next/adapter.ts.
 */
export async function handle(raw: IncomingMessage, res: ServerResponse): Promise<void> {
  const req = new Req(raw, res);
  const urlPath = req.url.pathname;
  const api = urlPath === '/api' || urlPath.startsWith('/api/');
  securityHeaders(res, api);

  await als.run({ ip: req.ip() }, async () => {
    try {
      if (urlPath === '/setup' || urlPath === '/setup/' || urlPath === '/setup-admin' || urlPath === '/setup-admin/') {
        const host = (req.header('x-forwarded-host') ?? req.header('host') ?? 'localhost').split(',')[0].trim();
        const local = /^(localhost|127\.|\[::1\])/.test(host);
        const proto = req.header('x-forwarded-proto')?.split(',')[0].trim() || (local ? 'http' : 'https');
        if (await handleSetup(raw, res, `${proto}://${host}`, req.ip())) return;
        throw new HttpError(404, 'Not Found');
      }
      if (api) {
        await router.dispatch(req, '/' + urlPath.slice(5).replace(/^\/+|\/+$/g, ''));
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method Not Allowed.');
      // The CRM is private: ask every crawler to stay out.
      if (urlPath === '/robots.txt') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.end('User-agent: *\nDisallow: /\n');
        return;
      }
      // CRM screens and the files in public/ are served by Next.js itself; anything else reaching here is unknown.
      throw new HttpError(404, 'Not Found');
    } catch (e) {
      handleError(res, e, api);
    }
  });
}

function handleError(res: ServerResponse, e: unknown, api: boolean): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (e instanceof HttpError) {
    if (api) sendError(res, e);
    else res.writeHead(e.status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(e.message);
    return;
  }
  const err = e as { code?: string; message?: string; stack?: string };
  const db = describeDbError(e);
  console.error(db ? `[aarna] database problem (${db.reason}):` : '[aarna] unhandled:', err.code ?? '', err.stack ?? err.message);
  // The reason text names the setting to fix; it never contains hostnames, user names or passwords.
  const message = db
    ? `The CRM's Database Isn't Ready (${db.reason}). ${db.message}${db.reason === 'not_configured' ? '' : ' You Can Also Fix This At /setup On This Site.'}`
    : `The Server Could Not Complete This Request${/^[0-9A-Z]{5}$/.test(err.code ?? '') ? ` (database error ${err.code})` : err.code ? ` (${err.code})` : ''}. It has been logged — try again, and contact support if it continues.`;
  if (api) sendJson(res, { error: message, code: db ? 'db' : 'server', reason: db?.reason }, db ? 503 : 500);
  else res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message);
}
