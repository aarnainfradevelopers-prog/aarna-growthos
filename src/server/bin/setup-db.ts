/**
 * Loads database/aarna_crm.sql — every table plus the starting configuration (roles, permissions, pipeline, settings) —
 * into an EMPTY database, in one transaction.
 *   npm run db:setup
 * Alternative without a terminal: paste database/aarna_crm.sql into Supabase › SQL Editor and run it.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { assertConfig, config } from '../core/config.js';
import { closePool, getPool } from '../core/db.js';
import { checkSchema } from '../services/schemaCheck.js';

async function main() {
  assertConfig();
  const client = await getPool().connect();
  let released = false;
  try {
    const exists = await client.query("SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'");
    if (exists.rows[0].n > 0) throw new Error('This database is not empty. The CRM is set up only in an empty database — create a new database and point DATABASE_URL at it.');
    console.log('› Creating tables and loading the starting configuration (database/aarna_crm.sql)');
    try {
      await client.query(await readFile(path.join(config.databaseDir, 'aarna_crm.sql'), 'utf8'));
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release(true);
      released = true;
      throw new Error(`database/aarna_crm.sql could not be loaded, so nothing was created: ${(e as Error).message}`);
    }
    client.release();
    released = true;
    await checkSchema();
    console.log('✓ Database ready. Next: npm run create-admin');
  } finally {
    if (!released) client.release();
  }
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => closePool());
