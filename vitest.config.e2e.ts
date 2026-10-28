import { defineConfig } from 'vitest/config';

// End-to-end tests: boot the real Nest app in memory and call it over HTTP.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    // Runs the Swagger CLI plugin once before all tests (Vitest does not use the Nest compiler).
    globalSetup: ['test/setup/generate-swagger-metadata.ts'],
    // Loads that plugin output into every test file.
    setupFiles: ['test/setup/load-swagger-metadata.ts'],
    // Every variable the app reads is set here, so a developer's .env never changes test results.
    env: {
      APP_ENV: 'local',
      PORT: '8086',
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
