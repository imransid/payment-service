import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { PinoLogger } from 'nestjs-pino';
import { AppConfig } from '../../../config/app-config.js';

export interface ScheduledJob {
  /** Unique name, shown in logs and in the SchedulerRegistry. */
  name: string;
  intervalSeconds: number;
  run: () => Promise<unknown>;
}

/**
 * Runs background jobs on an interval (outbox relay, reconciliation, cleanup).
 * - Does nothing when JOBS_ENABLED=false (e2e tests, or API-only instances).
 * - Never overlaps a job with itself: if a run is still going at the next tick, that tick is skipped.
 * - A failing run is logged and the next tick tries again; it never crashes the app.
 * - On shutdown it stops the timers and waits for running jobs, before the database closes.
 * Jobs are plain classes with runOnce(), so they can move to a queue (BullMQ) later unchanged.
 */
@Injectable()
export class JobScheduler implements OnModuleDestroy {
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    private readonly registry: SchedulerRegistry,
    private readonly config: AppConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(JobScheduler.name);
  }

  schedule(job: ScheduledJob): void {
    if (!this.config.jobsEnabled) return;
    const timer = setInterval(() => {
      void this.tick(job);
    }, job.intervalSeconds * 1000);
    this.registry.addInterval(job.name, timer);
    this.logger.info(
      { job: job.name, intervalSeconds: job.intervalSeconds },
      'Job scheduled',
    );
  }

  /** One tick of a job. Public for tests. */
  tick(job: ScheduledJob): Promise<void> {
    const current = this.running.get(job.name);
    if (current) return current;
    const run = job
      .run()
      .then(
        () => undefined,
        (error: unknown) => {
          this.logger.error({ err: error, job: job.name }, 'Job run failed');
        },
      )
      .finally(() => this.running.delete(job.name));
    this.running.set(job.name, run);
    return run;
  }

  async onModuleDestroy(): Promise<void> {
    for (const name of this.registry.getIntervals()) {
      this.registry.deleteInterval(name);
    }
    await Promise.allSettled(this.running.values());
  }
}
