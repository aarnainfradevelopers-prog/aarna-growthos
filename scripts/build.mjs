// Builds the app:
//   1. dist-server/  the API code compiled on its own, for the command-line tools (db:setup, create-admin, cron)
//                    and for server.js's https redirect settings;
//   2. .next/        the Next.js production build (pages, admin panel and API route handlers).
//
// Runs three ways: "npm run build", automatically after "npm install" (postinstall, with --soft), and from
// server.js when it finds no build at start-up. --soft never fails the caller: it reports and exits 0.
// --server-only compiles step 1 only (used by the tests).
import { appendFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const soft = process.argv.includes('--soft');
const serverOnly = process.argv.includes('--server-only');
const logFile = path.join(root, 'aarna-build.log');
const log = (m) => {
  console.log(m);
  try { appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`); } catch { /* read-only folder */ }
};

if (process.env.AARNA_SKIP_BUILD === '1') {
  log('build skipped (AARNA_SKIP_BUILD=1)');
  process.exit(0);
}

const require = createRequire(import.meta.url);
const bin = (pkg, file) => {
  try {
    return path.join(path.dirname(require.resolve(`${pkg}/package.json`)), file);
  } catch {
    return null;
  }
};
const run = (label, script, args) => {
  if (!script) throw new Error(`${label}: the package is not installed — run "npm install" first`);
  log(`› ${label}`);
  execSync(`"${process.execPath}" "${script}" ${args}`, { cwd: root, stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
};

/** Newest modification time among the files that go into the build. */
function newestSource() {
  let newest = 0;
  const walk = (p) => {
    let st;
    try { st = statSync(p); } catch { return; }
    if (st.isDirectory()) { for (const e of readdirSync(p)) walk(path.join(p, e)); return; }
    newest = Math.max(newest, st.mtimeMs);
  };
  for (const p of ['src', 'public', 'package.json', 'next.config.mjs', 'tailwind.config.ts', 'postcss.config.mjs', 'tsconfig.json']) walk(path.join(root, p));
  return newest;
}

// Hosts often run "npm install" (postinstall build) AND a build command; don't build the same sources twice.
const buildId = path.join(root, '.next', 'BUILD_ID');
if (!serverOnly && !process.argv.includes('--force') && existsSync(buildId) && existsSync(path.join(root, 'dist-server', 'core', 'config.js'))
    && statSync(buildId).mtimeMs > newestSource()) {
  log('build is up to date (use "npm run build -- --force" to rebuild)');
  process.exit(0);
}

try {
  // 1. API for the command-line tools. Type errors are reported but do not stop the build (tsc still emits).
  try {
    run('compile API (dist-server/)', bin('typescript', 'bin/tsc'), '-p tsconfig.server.json');
  } catch (e) {
    if (!existsSync(path.join(root, 'dist-server', 'core', 'config.js'))) throw e;
    log('note: the API compiled with type warnings (see above); continuing');
  }
  if (!serverOnly) {
    // 2. Next.js (writes .next/; server.js starts once .next/BUILD_ID exists).
    run('next build', bin('next', 'dist/bin/next'), 'build');
    log('build finished');
  }
} catch (e) {
  log(`BUILD FAILED: ${e && e.message ? e.message : e}`);
  if (!soft) process.exit(1);
  log('continuing without a build (--soft). server.js will retry the build when it starts.');
}
