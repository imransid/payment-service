import { execFileSync } from 'node:child_process';
import { assertIsTestDatabase, testDatabaseUrl } from './test-database.js';

/**
 * Vitest globalSetup: drops and recreates the TEST database from the migrations, once per e2e run.
 * It refuses any database whose name does not end in "_test", so the dev database is never touched.
 * Prisma creates the database first if it does not exist yet.
 *
 * Note for AI agents: Prisma refuses "migrate reset" when it detects an AI agent, unless
 * PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION holds the user's exact consent text. This file never
 * sets it: whoever runs the tests passes it in. A person running the tests needs nothing.
 */
export default function resetTestDatabase(): void {
  const url = testDatabaseUrl();
  assertIsTestDatabase(url);

  execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
