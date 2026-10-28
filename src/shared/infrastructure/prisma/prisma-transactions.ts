import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import { UnitOfWork } from '../../application/unit-of-work.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from './prisma.service.js';

/**
 * The Prisma implementation of UnitOfWork.
 * AsyncLocalStorage remembers the open transaction for everything called inside run(),
 * and repositories read `db`, which is that transaction or, outside run(), the normal client.
 */
@Injectable()
export class PrismaTransactions extends UnitOfWork {
  private readonly storage = new AsyncLocalStorage<Prisma.TransactionClient>();

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  /** The client repositories must use: the current transaction if there is one. */
  get db(): Prisma.TransactionClient {
    return this.storage.getStore() ?? this.prisma;
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    // Already inside a transaction: join it instead of opening a nested one.
    if (this.storage.getStore()) return work();
    // maxWait: how long to wait for a free connection. timeout: how long the work may run.
    // Prisma's defaults (2 s and 5 s) turn a briefly busy pool into errors under load.
    return this.prisma.$transaction((tx) => this.storage.run(tx, work), {
      maxWait: 10_000,
      timeout: 30_000,
    });
  }
}
