import { HttpError } from './errors.js';
import { Req, HANDLED, sendJson } from './http.js';
import * as Auth from './auth.js';

export type Handler = (req: Req) => Promise<unknown> | unknown;
interface Route { method: string; regex: RegExp; keys: string[]; handler: Handler; perm: string | null; admin: boolean }

/**
 * Every admin route declares the permission it needs; dispatch enforces authentication,
 * CSRF and authorisation before the handler runs.
 */
export class Router {
  private routes: Route[] = [];

  private add(method: string, pattern: string, handler: Handler, perm: string | null, admin: boolean) {
    const keys: string[] = [];
    const regex = new RegExp('^' + pattern.replace(/\{(\w+)\}/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
    this.routes.push({ method, regex, keys, handler, perm, admin });
  }

  public(method: string, pattern: string, handler: Handler) {
    this.add(method, pattern, handler, null, false);
  }

  /** perm null = any signed-in user. */
  admin(method: string, pattern: string, handler: Handler, perm: string | null) {
    this.add(method, pattern, handler, perm, true);
  }

  async dispatch(req: Req, path: string): Promise<void> {
    const allowed: string[] = [];
    for (const r of this.routes) {
      const m = r.regex.exec(path);
      if (!m) continue;
      if (r.method !== req.method) {
        allowed.push(r.method);
        continue;
      }
      r.keys.forEach((k, i) => (req.params[k] = decodeURIComponent(m[i + 1])));
      if (r.admin) {
        const user = await Auth.requireUser(req);
        if (req.isUnsafe()) Auth.verifyCsrf(req);
        if (r.perm && !Auth.can(user, r.perm)) throw HttpError.forbidden();
      } else if (req.isUnsafe()) {
        Auth.verifyOrigin(req);
      }
      const result = await r.handler(req);
      if (result !== HANDLED) sendJson(req.res, result ?? { ok: true });
      return;
    }
    if (allowed.length) {
      req.res.setHeader('Allow', [...new Set(allowed)].join(', '));
      throw new HttpError(405, 'This action is not supported on this address.');
    }
    throw new HttpError(404, 'API endpoint not found.');
  }
}
