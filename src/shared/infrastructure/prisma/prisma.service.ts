import {
  Injectable,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfig } from '../../../config/app-config.js';
import { PrismaClient } from '../../../generated/prisma/client.js';

/**
 * The one database client for the whole app. Prisma 7 talks to Postgres through a driver
 * adapter (node-postgres here) instead of a bundled Rust engine.
 * Connects when the app starts, so a wrong DATABASE_URL fails at boot, not on the first request.
 * Disconnects in the last shutdown step (after onModuleDestroy), so running jobs can finish first.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  constructor(config: AppConfig) {
    super({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}
