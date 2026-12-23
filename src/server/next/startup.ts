import { appendFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertConfig, config, describeDbUrl } from '../core/config.js';
import { describeDbError, getPool } from '../core/db.js';
import { announceSetup, currentStage } from '../services/setup.js';
import { checkSchema } from '../services/schemaCheck.js';
import { bootstrapAdmin } from '../services/adminBootstrap.js';
import { startBackgroundSync } from '../services/metaLeads.js';

/** Shown in the first log line so it is obvious which upload is actually running. */
export const RELEASE = 'v59-crm';

/**
 * Start-up checks for the Next.js server. Start-up never exits over configuration problems: the site still serves
 * (with its own error states) and the problem is written to the console, to <STORAGE_DIR>/logs/aarna-startup.log
 * and to GET /api/health.
 */
const logFile = (() => {
  for (const dir of [path.join(config.storageDir, 'logs'), os.tmpdir()]) {
    try {
      mkdirSync(dir, { recursive: true });
      return path.join(dir, 'aarna-startup.log');
    } catch {
      /* try the next location */
    }
  }
  return null;
})();

export function startupLog(message: string): void {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  try {
    if (logFile) appendFileSync(logFile, line + '\n');
  } catch {
    /* logging must never stop the app */
  }
}

let started = false;

/** Start-up checks and logging, run once by Next.js (src/instrumentation.ts) when the server boots. */
export async function startup(): Promise<void> {
  if (started) return;
  started = true;
  startupLog(`[aarna] starting release ${RELEASE} (Next.js) · node ${process.version} · public ${config.publicDir} · storage ${config.storageDir} · settings file ${config.envFile ?? `none (optional: ${config.envFileHint})`} · DATABASE_URL ${config.db.url ? `set (from ${config.dbSource})` : 'NOT set'}`);
  if (config.db.url) startupLog(`[aarna] DATABASE_URL → ${describeDbUrl(config.db.url, config.db.password)}`);
  if (config.dbFileIgnored) startupLog(`[aarna] note: ${config.envFile} also contains a DATABASE_URL; it is IGNORED because the hosting panel's DATABASE_URL takes priority`);
  try {
    assertConfig();
  } catch (e) {
    startupLog(`[aarna] CONFIG PROBLEM: ${(e as Error).message}`);
  }
  for (const dir of [path.join(config.storageDir, 'logs')]) {
    try {
      mkdirSync(dir, { recursive: true });
    } catch (e) {
      startupLog(`[aarna] cannot create ${dir}: ${(e as Error).message} — set STORAGE_DIR to a writable folder`);
    }
  }

  // Database check after listening, so a slow or failing database never blocks start-up.
  Promise.resolve()
    .then(() => getPool().query('SELECT 1'))
    .then(() => startupLog('[aarna] database connected'))
    .then(() => checkSchema().then(() => startupLog('[aarna] database schema OK'), (e: Error) => startupLog(`[aarna] DATABASE SCHEMA PROBLEM: ${e.message}`)))
    .then(() => bootstrapAdmin(startupLog).catch((e: Error) => startupLog(`[aarna] admin bootstrap failed: ${e.message}`)))
    .then(() => startBackgroundSync(startupLog))
    .then(() => import('../services/campaigns.js').then((m) => m.startCampaignWorker(startupLog)))
    .catch((e: Error & { code?: string }) => {
      const p = describeDbError(e);
      startupLog(`[aarna] DATABASE PROBLEM (${p?.reason ?? e.code ?? 'error'}): ${p?.message ?? ''} [${e.code ?? ''} ${e.message}]`);
    })
    .then(() => currentStage())
    .then((s) => {
      if (s.stage !== 'done') announceSetup(s.stage === 'database' ? 'database not connected' : s.stage === 'tables' ? 'database is empty' : 'no admin account');
    })
    .catch(() => undefined);

}


