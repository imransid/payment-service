import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { AppConfig } from '../../../config/app-config.js';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import { PaymentStatusSync } from '../../payments/application/payment-status-sync.js';
import { ReconciliationRepository } from './reconciliation.repository.js';

export interface ReconciliationRunSummary {
  claimed: number;
  /** The gateway had news (paid, failed, expired ...) and it was applied. */
  updated: number;
  /** Still pending at the gateway long after the checkout expired: marked EXPIRED here. */
  expired: number;
  unchanged: number;
  /** The gateway could not be asked; the attempt is tried again after the recheck interval. */
  errors: number;
}

/** A customer may finish paying right at the expiry time: wait a little before giving up. */
export const EXPIRY_GRACE_MINUTES = 5;

const MINUTE_MS = 60_000;

/**
 * The safety net for missed webhooks and customers who never came back to the return page.
 * Every run: take PENDING attempts older than RECONCILE_AFTER_MINUTES, ask the gateway for the
 * real status (the same PaymentStatusSync the webhooks and the return page use), and apply it.
 * An attempt the gateway still calls pending EXPIRY_GRACE_MINUTES after its checkout expired,
 * or one that never reached the gateway, becomes EXPIRED. If the gateway cannot be asked, nothing
 * is expired: a late success stays possible and the next run tries again.
 */
@Injectable()
export class ReconciliationJob {
  constructor(
    private readonly repository: ReconciliationRepository,
    private readonly sync: PaymentStatusSync,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ReconciliationJob.name);
  }

  async runOnce(): Promise<ReconciliationRunSummary> {
    const { afterMinutes, recheckMinutes, batchSize } =
      this.config.reconciliation;
    const now = this.clock.now();
    const attemptIds = await this.repository.claimAttemptsToCheck({
      now,
      createdBefore: new Date(now.getTime() - afterMinutes * MINUTE_MS),
      checkedBefore: new Date(now.getTime() - recheckMinutes * MINUTE_MS),
      limit: batchSize,
    });
    const summary: ReconciliationRunSummary = {
      claimed: attemptIds.length,
      updated: 0,
      expired: 0,
      unchanged: 0,
      errors: 0,
    };
    for (const attemptId of attemptIds) {
      try {
        summary[await this.check(attemptId)] += 1;
      } catch (error) {
        summary.errors += 1;
        this.logger.warn(
          { err: error, attemptId },
          'Could not reconcile payment attempt',
        );
      }
    }
    if (attemptIds.length > 0) this.logger.info(summary, 'Reconciliation run');
    return summary;
  }

  private async check(
    attemptId: string,
  ): Promise<'updated' | 'expired' | 'unchanged'> {
    const payment = await this.sync.syncAttempt(attemptId);
    const attempt = payment.findAttempt(attemptId);
    if (attempt.status !== 'PENDING') return 'updated';

    const giveUpAt =
      attempt.expiresAt.getTime() + EXPIRY_GRACE_MINUTES * MINUTE_MS;
    if (this.clock.now().getTime() < giveUpAt) return 'unchanged';

    await this.sync.applyOutcome(attemptId, {
      status: 'EXPIRED',
      failureCode: 'CHECKOUT_EXPIRED',
      failureMessage: 'The checkout expired without a payment',
    });
    return 'expired';
  }
}
