'use client';

/**
 * The small routing vocabulary the components use (Link, NavLink, useNavigate, …) implemented on Next.js's
 * App Router, so components stay framework-agnostic in style while all routing is Next.js's.
 */
import NextLink from 'next/link';
import { usePathname, useParams as useNextParams, useRouter, useSearchParams as useNextSearchParams } from 'next/navigation';
import { forwardRef, useCallback, useEffect, useMemo, type AnchorHTMLAttributes, type ReactNode } from 'react';

type AnchorProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>;

export interface LinkProps extends AnchorProps {
  to: string;
  replace?: boolean;
  scroll?: boolean;
  prefetch?: boolean;
}

export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({ to, replace, scroll, prefetch, ...rest }, ref) {
  return <NextLink ref={ref} href={to} replace={replace} scroll={scroll} prefetch={prefetch} {...rest} />;
});

const pathOf = (to: string) => to.split(/[?#]/)[0] || '/';

export function useIsActive(to: string, end = false): boolean {
  const pathname = usePathname() ?? '/';
  const target = pathOf(to);
  if (end || target === '/') return pathname === target;
  return pathname === target || pathname.startsWith(target.endsWith('/') ? target : `${target}/`);
}

export interface NavLinkProps extends Omit<LinkProps, 'className' | 'children'> {
  end?: boolean;
  className?: string | ((s: { isActive: boolean }) => string | undefined);
  children?: ReactNode | ((s: { isActive: boolean }) => ReactNode);
}

export const NavLink = forwardRef<HTMLAnchorElement, NavLinkProps>(function NavLink({ to, end, className, children, ...rest }, ref) {
  const isActive = useIsActive(to, end);
  return (
    <Link
      ref={ref}
      to={to}
      aria-current={isActive ? 'page' : undefined}
      className={typeof className === 'function' ? className({ isActive }) : className}
      {...rest}
    >
      {typeof children === 'function' ? children({ isActive }) : children}
    </Link>
  );
});

export interface Location {
  pathname: string;
  search: string;
  hash: string;
}

export function useLocation(): Location {
  const pathname = usePathname() ?? '/';
  const params = useNextSearchParams();
  const search = params?.toString() ?? '';
  return useMemo(() => ({ pathname, search: search ? `?${search}` : '', hash: '' }), [pathname, search]);
}

type NavigateFn = (to: string | number, opts?: { replace?: boolean }) => void;

export function useNavigate(): NavigateFn {
  const router = useRouter();
  return useCallback<NavigateFn>(
    (to, opts) => {
      if (typeof to === 'number') {
        if (to < 0) router.back();
        else router.forward();
        return;
      }
      const target = new URL(to, window.location.href);
      if (target.pathname !== window.location.pathname || target.search !== window.location.search) window.dispatchEvent(new Event('aarna:navigate'));
      if (opts?.replace) router.replace(to);
      else router.push(to);
    },
    [router],
  );
}

/** Route parameters as plain strings (e.g. { id: '12' }). */
export function useParams(): Record<string, string | undefined> {
  const p = useNextParams() ?? {};
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(p)) out[k] = Array.isArray(v) ? v.join('/') : v;
  return out;
}

type ParamsInit = URLSearchParams | Record<string, string> | string;
type SetParams = (next: ParamsInit | ((prev: URLSearchParams) => ParamsInit), opts?: { replace?: boolean }) => void;

export function useSearchParams(): [URLSearchParams, SetParams] {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const current = useNextSearchParams();
  const params = useMemo(() => new URLSearchParams(current?.toString() ?? ''), [current]);
  const set = useCallback<SetParams>(
    (next, opts) => {
      const value = typeof next === 'function' ? next(new URLSearchParams(params)) : next;
      const qs = new URLSearchParams(value as Record<string, string>).toString();
      const url = qs ? `${pathname}?${qs}` : pathname;
      if (opts?.replace) router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    },
    [router, pathname, params],
  );
  return [params, set];
}

/** Client-side redirect when rendered (used by guards and old admin addresses). */
export function Navigate({ to, replace = true }: { to: string; replace?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (replace) router.replace(to);
    else router.push(to);
  }, [router, to, replace]);
  return null;
}
