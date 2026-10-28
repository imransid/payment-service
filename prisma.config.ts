import { defineConfig } from 'prisma/config';

// Prisma 7 no longer reads .env by itself. Node 24 can load it without the dotenv package.
// Variables that are already set (for example DATABASE_URL for the test database) win over .env.
try {
  process.loadEnvFile('.env');
} catch {
  // No .env file (CI, Docker): the environment must already provide DATABASE_URL.
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env['DATABASE_URL'],
  },
});
