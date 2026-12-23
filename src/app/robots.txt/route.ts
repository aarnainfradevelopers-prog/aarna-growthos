import { handlers } from '@/server/next/routeHandlers';

// Served live by the API (database and sessions) — never prerendered at build time.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handlers.GET;
export const HEAD = handlers.HEAD;
export const POST = handlers.POST;
export const PUT = handlers.PUT;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
export const OPTIONS = handlers.OPTIONS;
