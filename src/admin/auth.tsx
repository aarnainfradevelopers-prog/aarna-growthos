import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from '@/lib/router';
import { adminApi, setCsrf, setCsrfRefresher } from './api';
import { request, ApiError } from '@/lib/api';
import { AppSplash } from '@/components/ui/Loader';

export interface AdminUser {
  id: number;
  name: string;
  email: string;
  role: string;
  roleName: string;
  permissions: string[];
}

/** Why the user is no longer signed in, shown on the sign-in page. */
export type EndReason = 'expired' | 'signed_out' | null;

interface Ctx {
  user: AdminUser | null;
  ready: boolean;
  ended: EndReason;
  /** True when the user holds the permission (or, for a list, any one of them). */
  can: (perm: string | readonly string[]) => boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthCtx = createContext<Ctx>({ user: null, ready: false, ended: null, can: () => false, login: async () => {}, logout: async () => {} });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [ready, setReady] = useState(false);
  const [ended, setEnded] = useState<EndReason>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await request<{ user: AdminUser; csrf: string }>('/api/admin/auth/me');
      setCsrf(r.csrf);
      setUser(r.user);
    } catch (e) {
      if ((e as ApiError).status === 401) setUser(null);
      else throw e;
    }
  }, []);

  useEffect(() => {
    setCsrfRefresher(refresh);
    refresh()
      .catch(() => setUser(null))
      .finally(() => setReady(true));
    // Any API call answering 401 (idle timeout, absolute lifetime, signed out elsewhere) ends the session here too.
    const onExpired = () =>
      setUser((u) => {
        if (u) setEnded('expired');
        return null;
      });
    window.addEventListener('aarna:unauthorized', onExpired);
    return () => window.removeEventListener('aarna:unauthorized', onExpired);
  }, [refresh]);

  const login = async (email: string, password: string) => {
    const r = await adminApi.post<{ user: AdminUser; csrf: string }>('/auth/login', { email, password });
    setCsrf(r.csrf);
    setEnded(null);
    setUser(r.user);
  };
  const logout = async () => {
    await adminApi.post('/auth/logout').catch(() => undefined);
    setCsrf('');
    setEnded('signed_out');
    setUser(null);
  };
  const can = useCallback((perm: string | readonly string[]) => (typeof perm === 'string' ? [perm] : perm).some((p) => !!user?.permissions.includes(p)), [user]);

  return <AuthCtx.Provider value={{ user, ready, ended, can, login, logout }}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);

/** Route guard: signed-in check, then permission check. */
export function RequireAuth({ children, perm }: { children: ReactNode; perm?: string | readonly string[] }) {
  const { user, ready, can, ended } = useAuth();
  const loc = useLocation();
  if (!ready) return <AppSplash label="Checking Your Session…" />;
  if (!user) {
    // After "Sign out" go to the sign-in page without a return address; otherwise come back here after signing in.
    if (ended === 'signed_out') return <Navigate to="/admin/login?reason=signed_out" replace />;
    const next = encodeURIComponent(loc.pathname + loc.search);
    return <Navigate to={`/admin/login?next=${next}${ended === 'expired' ? '&reason=expired' : ''}`} replace />;
  }
  if (perm && !can(perm)) {
    return (
      <div className="mx-auto max-w-md py-20 text-center">
        <h1 className="font-display text-xl font-semibold">You Don’t Have Access To This Section</h1>
        <p className="mt-2 text-sm text-ink-muted">Your Role ({user.roleName}) Doesn’t Include It. Ask A Super Admin If You Need Access.</p>
      </div>
    );
  }
  return <>{children}</>;
}
