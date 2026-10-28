import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config.js';
import { JobScheduler } from '../../../shared/infrastructure/jobs/job-scheduler.js';
import { CleanupJob } from '../application/cleanup.job.js';

/** Puts the cleanup job on its interval once the app has started (only when JOBS_ENABLED). */
@Injectable()
export class CleanupSchedule implements OnApplicationBootstrap {
  constructor(
    private readonly scheduler: JobScheduler,
    private readonly job: CleanupJob,
    private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.scheduler.schedule({
      name: 'cleanup',
      intervalSeconds: this.config.cleanup.intervalMinutes * 60,
      run: () => this.job.runOnce(),
    });
  }
}
