import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { assertIsTestDatabase, testDatabaseUrl } from './test-database.js';

/**
 * Vitest globalSetup: makes sure the TEST database exists and has every migration applied.
 *
 * It never deletes anything. Tests do not need a clean database, because every test creates its
 * own client app, keys and orders with unique ids. To wipe the test database by hand, run
 * `npm run db:test:reset` yourself (Prisma blocks that command when an AI agent runs it).
 */
export default async function prepareTestDatabase(): Promise<void> {
  const url = testDatabaseUrl();
  assertIsTestDatabase(url);
  await createDatabaseIfMissing(url);

  // migrate deploy only applies migrations that are not applied yet.
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}

async function createDatabaseIfMissing(url: string): Promise<void> {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Unexpected test database name "${name}"`);
  }
  const maintenance = new URL(url);
  maintenance.pathname = '/postgres';
  const client = new pg.Client({ connectionString: maintenance.href });
  await client.connect();
  try {
    const existing = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [name],
    );
    if (existing.rowCount === 0) {
      // The name was checked above, so it is safe to put in the statement.
      await client.query(`CREATE DATABASE "${name}"`);
    }
  } finally {
    await client.end();
  }
}
