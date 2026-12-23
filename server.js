// Entry point for hosts that start "server.js" (e.g. Hostinger Node.js apps). Runs the Next.js app.
//
// Normal case: the Next.js build (.next/) was made during "npm install" (postinstall) → start it.
// Fallback: no build found → serve a "CRM is being prepared" page on the host's port (so the host sees a
// running app instead of a crash loop), run the build once (a lock file prevents parallel builds when the host
// restarts the process), then switch to the real app. Progress and errors go to aarna-build.log.
//
// This file also:
//   • records the real client address for the API (rate limits, audit log) in a header nobody else can set;
//   • redirects http → https and www → bare domain when SITE_URL is https and TRUST_PROXY is on.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
process.chdir(ROOT); // the app finds public/, database/ and .env relative to the working directory
process.env.AARNA_ROOT = ROOT;
process.env.NODE_ENV = process.env.NODE_ENV || 'production';

const LOCK = path.join(ROOT, '.aarna-build.lock');
const BUILD_LOG = path.join(ROOT, 'aarna-build.log');
const HEARTBEAT_STALE_MS = 90 * 1000; // a running build refreshes the lock every 20 s
const CLIENT_IP_HEADER = 'x-aarna-client-ip';

const built = () => fs.existsSync(path.join(ROOT, '.next', 'BUILD_ID'));
const log = (m) => {
  const line = `${new Date().toISOString()} [aarna] ${m}`;
  console.log(line);
  try { fs.appendFileSync(BUILD_LOG, line + '\n'); } catch (_) { /* read-only folder */ }
};
const listen = (server, cb) => {
  const p = process.env.PORT || '3000';
  if (/^\d+$/.test(p)) server.listen(Number(p), process.env.HOST || '0.0.0.0', cb);
  else server.listen(p, cb); // socket path provided by LiteSpeed / Passenger
};

/** SITE_URL / TRUST_PROXY as the app sees them (including the aarna.env settings file), when available. */
function siteSettings() {
  try {
    const { config } = require(path.join(ROOT, 'dist-server', 'core', 'config.js'));
    return { siteUrl: config.siteUrl || '', trustProxy: Boolean(config.trustProxy) };
  } catch (_) {
    return { siteUrl: process.env.SITE_URL || '', trustProxy: /^(1|true|yes|on)$/i.test(process.env.TRUST_PROXY || '') };
  }
}

async function startNext() {
  log('starting the Next.js server');
  const next = require('next');
  const app = next({ dev: false, dir: ROOT });
  const handle = app.getRequestHandler();
  await app.prepare();
  const { siteUrl, trustProxy } = siteSettings();
  const canonicalHost = /^https:\/\//.test(siteUrl) ? new URL(siteUrl).host : null;

  const server = http.createServer((req, res) => {
    // Only this server may say who the client is.
    delete req.headers[CLIENT_IP_HEADER];
    req.headers[CLIENT_IP_HEADER] = String(req.socket.remoteAddress || '0.0.0.0');

    if (trustProxy && canonicalHost) {
      const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
      const host = String(req.headers.host || '');
      if (proto === 'http' || host === `www.${canonicalHost}`) {
        res.writeHead(301, { Location: `${siteUrl.replace(/\/+$/, '')}${req.url || '/'}` }).end();
        return;
      }
    }
    handle(req, res).catch((e) => {
      console.error('[aarna] request failed:', e);
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('The server could not complete this request.');
    });
  });
  server.requestTimeout = 120_000; // slow connections and large report exports
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  listen(server, () => log(`listening on ${process.env.PORT || 3000}`));

  const shutdown = (signal) => {
    log(`${signal} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => console.error('[aarna] unhandled rejection:', e));
}

function fail(e) {
  log(`could not start: ${e && e.stack ? e.stack : e}`);
  process.exit(1);
}

/** What the build is doing, from the markers scripts/build.mjs writes to aarna-build.log (no paths or details). */
function buildStage() {
  try {
    const tail = fs.readFileSync(BUILD_LOG, 'utf8').split('\n').slice(-400).reverse();
    for (const line of tail) {
      if (/BUILD FAILED/.test(line)) return 'failed';
      if (/› next build/.test(line)) return 'Building the pages (step 2 of 2)';
      if (/› compile API/.test(line)) return 'Compiling the server code (step 1 of 2)';
      if (/running the build/.test(line)) return 'Starting the build';
    }
  } catch (_) { /* no log yet */ }
  return 'Starting the build';
}

/** The build lock: {pid, at}. Its file time is refreshed every 20 s while a build runs (heartbeat). */
function lockIsAbandoned() {
  let st;
  try { st = fs.statSync(LOCK); } catch (_) { return true; } // no lock at all
  if (Date.now() - st.mtimeMs > HEARTBEAT_STALE_MS) return true; // builder stopped beating (killed or restarted)
  try {
    const { pid } = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    if (pid && pid !== process.pid) process.kill(pid, 0); // throws if that process no longer exists
  } catch (e) {
    if (e && e.code === 'ESRCH') return true;
  }
  return false;
}

if (built()) {
  startNext().catch(fail);
} else {
  const startedAt = Date.now();
  let failed = '';
  const placeholder = http.createServer((req, res) => {
    const minutes = Math.floor((Date.now() - startedAt) / 60000);
    const stage = failed ? '' : buildStage();
    const text = failed
      ? `The CRM build failed${failed}. The details are in aarna-build.log in the app folder.`
      : `Preparing the CRM for the first time. This usually takes 3–8 minutes.`;
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': '30', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta http-equiv="refresh" content="30"><title>Aarna CRM</title>` +
      `<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#221A16">` +
      `<main style="max-width:34rem;padding:2rem;text-align:center"><h1 style="color:#800000">Aarna CRM</h1>` +
      `<p>${text}</p>` +
      (failed ? '' : `<p style="color:#5C5048;font-size:.95rem">${stage === 'failed' ? 'Retrying the build' : stage} · ${minutes} min so far</p>`) +
      `<p style="color:#7D7067;font-size:.9rem">This page refreshes automatically.</p></main>`);
  });
  listen(placeholder, () => log('no build found — serving the "being prepared" page while building'));

  let switching = false;
  const switchOver = () => {
    if (switching || !built()) return switching;
    switching = true;
    placeholder.close(() => startNext().catch(fail));
    return true;
  };

  let building = false;
  const build = () => {
    building = true;
    failed = '';
    fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    log('running the build (node scripts/build.mjs)');
    const heartbeat = setInterval(() => {
      try { const now = new Date(); fs.utimesSync(LOCK, now, now); } catch (_) { /* lock removed */ }
    }, 20_000);
    // Lower memory use on small hosting plans; a host-provided NODE_OPTIONS is kept.
    const env = { ...process.env, NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=1536' };
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env });
    const out = fs.createWriteStream(BUILD_LOG, { flags: 'a' });
    child.stdout.pipe(out);
    child.stderr.pipe(out);
    child.on('exit', (code, signal) => {
      clearInterval(heartbeat);
      building = false;
      fs.rmSync(LOCK, { force: true });
      if (code === 0 && switchOver()) return;
      failed = signal ? ' (the hosting stopped it — usually not enough memory)' : '';
      log(`build failed (exit code ${code}${signal ? `, signal ${signal}` : ''}) — see aarna-build.log`);
    });
  };

  // One process builds; others (or a restarted process) wait. A lock left behind by a process that was killed or
  // restarted is taken over, so the app can never stay on this page forever.
  const tick = () => {
    if (switchOver() || building || failed) return;
    if (lockIsAbandoned()) {
      fs.rmSync(LOCK, { force: true });
      try {
        fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' });
      } catch (_) {
        return; // another process just took it
      }
      build();
    }
  };
  tick();
  setInterval(tick, 10_000).unref();
}
