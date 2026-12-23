/**
 * Next.js calls register() once when the server starts: run the API's start-up checks and logging.
 *
 * Next.js also compiles this file for the Edge runtime, where Node built-ins (fs, net, pg, sharp…) don't exist.
 * The import MUST sit inside `if (process.env.NEXT_RUNTIME === 'nodejs') { … }`: Next.js replaces NEXT_RUNTIME with
 * a constant at build time, so in the Edge build that block is dead code and webpack never resolves the import.
 * (An early `return` before a top-level import is not enough — webpack still follows the import.)
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Not while "next build" runs: no database is needed (or wanted) at build time.
    if (process.env.NEXT_PHASE === 'phase-production-build') return;
    const { startup } = await import('./server/next/startup');
    await startup();
  }
}
