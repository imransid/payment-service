// Wipes and rebuilds the TEST database from the migrations. For people, by hand:
//   npm run db:test:reset
// It refuses any database whose name does not end in "_test", so the dev database is never touched.
// Prisma refuses "migrate reset" when an AI agent runs it, which is intended.

import { execFileSync } from 'node:child_process';

try {
  process.loadEnvFile('.env');
} catch {
  // no .env: TEST_DATABASE_URL must come from the environment
}

const url =
  process.env.TEST_DATABASE_URL ??
  'postgresql://payments:payments@localhost:5434/payment_service_test';
const name = new URL(url).pathname.replace(/^\//, '');
if (!name.endsWith('_test')) {
  console.error(`Refusing to reset "${name}": the name must end in "_test".`);
  process.exit(1);
}

execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
  env: { ...process.env, DATABASE_URL: url },
  stdio: 'inherit',
});
