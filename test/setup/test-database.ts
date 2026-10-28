import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const DEFAULT_TEST_DATABASE_URL =
  'postgresql://payments:payments@localhost:5434/payment_service_test';

/**
 * The e2e tests always run against a separate database whose name ends in "_test".
 * TEST_DATABASE_URL comes from the environment or .env; otherwise the Docker Compose default is used.
 */
export function testDatabaseUrl(): string {
  return (
    process.env['TEST_DATABASE_URL'] ??
    readDotEnv()['TEST_DATABASE_URL'] ??
    DEFAULT_TEST_DATABASE_URL
  );
}

/** Throws unless the database name ends in "_test", so a reset can never hit the dev database. */
export function assertIsTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(
      `Refusing to use database "${name}" for tests: its name must end in "_test".`,
    );
  }
}

function readDotEnv(): Record<string, string | undefined> {
  try {
    return parseEnv(readFileSync('.env', 'utf8'));
  } catch {
    return {};
  }
}
