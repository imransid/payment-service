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
    globalSetup: [
      // Recreates the test database from the migrations, once per run.
      'test/setup/reset-test-database.ts',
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
