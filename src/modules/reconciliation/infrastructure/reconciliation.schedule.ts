import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config.js';
import { JobScheduler } from '../../../shared/infrastructure/jobs/job-scheduler.js';
import { ReconciliationJob } from '../application/reconciliation.job.js';

/** Puts the reconciliation job on its interval once the app has started (only when JOBS_ENABLED). */
@Injectable()
export class ReconciliationSchedule implements OnApplicationBootstrap {
  constructor(
    private readonly scheduler: JobScheduler,
    private readonly job: ReconciliationJob,
    private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.scheduler.schedule({
      name: 'reconciliation',
      intervalSeconds: this.config.reconciliation.intervalSeconds,
      run: () => this.job.runOnce(),
    });
  }
}
