import { AsyncLocalStorage } from 'node:async_hooks';
import type pg from 'pg';

export interface AdminUser {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role_id: number;
  role_slug: string;
  role_name: string;
  permissions: string[];
}

/**
 * Per-request state. Node serves many requests concurrently in one process, so anything
 * request-scoped (signed-in user, CSRF token, open transaction) must live here — never in
 * module-level variables, which would leak between users.
 */
export interface RequestContext {
  ip: string;
  user?: AdminUser;
  csrf?: string;
  sessionId?: string;
  tx?: pg.PoolClient;
}

// One instance even if Next.js loads this module in more than one bundle.
export const als: AsyncLocalStorage<RequestContext> = ((globalThis as { __aarnaAls?: AsyncLocalStorage<RequestContext> }).__aarnaAls ??= new AsyncLocalStorage<RequestContext>());

export const ctx = (): RequestContext => als.getStore() ?? { ip: '0.0.0.0' };
export const currentUser = (): AdminUser | undefined => als.getStore()?.user;
