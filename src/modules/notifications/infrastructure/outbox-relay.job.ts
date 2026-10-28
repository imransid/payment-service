import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { AppConfig } from '../../../config/app-config.js';
import { JobScheduler } from '../../../shared/infrastructure/jobs/job-scheduler.js';
import { OutboxRelay } from '../application/outbox-relay.js';

/** Puts the outbox relay on its interval once the app has started (only when JOBS_ENABLED). */
@Injectable()
export class OutboxRelayJob implements OnApplicationBootstrap {
  constructor(
    private readonly scheduler: JobScheduler,
    private readonly relay: OutboxRelay,
    private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.scheduler.schedule({
      name: 'outbox-relay',
      intervalSeconds: this.config.outbox.intervalSeconds,
      run: () => this.relay.runOnce(),
    });
  }
}
