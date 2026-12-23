import { NextResponse, type NextRequest } from 'next/server';

/**
 * Runs before any page is rendered:
 *  1. CRM screens (/admin/…) need a session cookie. Without one the visitor goes straight to the sign-in page
 *     (with ?next= so they come back afterwards). The cookie itself is verified by the API on every request —
 *     this is only the first gate, so a stale cookie still ends at sign-in once the API answers 401.
 *  2. /login and /signin are short aliases for the sign-in page.
 */
const SESSION_COOKIES = ['__Host-aarna_session', 'aarna_session'];

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    if (pathname === '/admin/login' || pathname.startsWith('/admin/login/')) return NextResponse.next();
    const signedIn = SESSION_COOKIES.some((name) => /^[a-f0-9]{64}$/.test(request.cookies.get(name)?.value ?? ''));
    if (signedIn) return NextResponse.next();
    const login = new URL('/admin/login', request.url);
    login.searchParams.set('next', pathname + search);
    return NextResponse.redirect(login, 307);
  }

  return NextResponse.redirect(new URL('/admin/login', request.url), 308);
}

export const config = {
  matcher: ['/admin', '/admin/:path*', '/login', '/signin'],
};
