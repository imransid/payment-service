import { defineConfig } from 'vitest/config';
import {
  assertIsTestDatabase,
  testDatabaseUrl,
} from './test/setup/test-database.js';

const databaseUrl = testDatabaseUrl();
assertIsTestDatabase(databaseUrl);

// End-to-end tests: boot the real Nest app in memory and call it over HTTP, against the test database.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    // Real HTTP and database calls, several files in parallel: give each test room.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    globalSetup: [
      // Creates the test database if needed and applies pending migrations. Deletes nothing.
      'test/setup/prepare-test-database.ts',
      // Runs the Swagger CLI plugin once (Vitest does not use the Nest compiler).
      'test/setup/generate-swagger-metadata.ts',
    ],
    // Loads that plugin output into every test file.
    setupFiles: ['test/setup/load-swagger-metadata.ts'],
    // Every variable the app reads is set here, so a developer's .env never changes test results.
    env: {
      APP_ENV: 'local',
      PORT: '8086',
      DATABASE_URL: databaseUrl,
      ADMIN_KEY: 'e2e-admin-key-0123456789abcdefghijklmnopqrstuv',
      ENCRYPTION_KEY: 'E7y6uGJXKO2AEiSr6hPp4nsf7YWl/g3whf2ivQWn7Fs=',
      ENCRYPTION_KEY_ID: 'e2e',
      PUBLIC_BASE_URL: 'http://localhost:8086',
      FAKE_PROVIDER_ENABLED: 'true',
      CHECKOUT_TTL_MINUTES: '60',
      // Tests run the jobs by hand (runOnce), so nothing runs in the background.
      JOBS_ENABLED: 'false',
      OUTBOX_INTERVAL_SECONDS: '5',
      OUTBOX_BATCH_SIZE: '20',
      OUTBOX_MAX_ATTEMPTS: '12',
      WEBHOOK_TIMEOUT_MS: '10000',
      LOG_LEVEL: 'silent',
      LOG_FORMAT: 'json',
      BODY_LIMIT: '100kb',
      SWAGGER_ENABLED: 'true',
      SWAGGER_USER: '',
      SWAGGER_PASSWORD: '',
      SWAGGER_SERVERS: '',
    },
  },
});
