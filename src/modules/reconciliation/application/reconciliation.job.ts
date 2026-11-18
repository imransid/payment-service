import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { AppConfig } from '../../../config/app-config.js';
import { CLOCK, type Clock } from '../../../shared/domain/clock.js';
import { ProviderRegistry } from '../../gateways/application/provider-registry.js';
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

/**
 * Late sweep, for gateways that do not close the checkout at our expiry (Telr): an attempt we
 * marked EXPIRED is asked again every hour for a day, in case the customer paid after all.
 */
export const LATE_SWEEP_HOURS = 24;
export const LATE_RECHECK_MINUTES = 60;

const MINUTE_MS = 60_000;

/**
 * The safety net for missed webhooks and customers who never came back to the return page.
 * Every run: take PENDING attempts older than RECONCILE_AFTER_MINUTES, ask the gateway for the
 * real status (the same PaymentStatusSync the webhooks and the return page use), and apply it.
 * An attempt the gateway still calls pending EXPIRY_GRACE_MINUTES after its checkout expired,
 * or one that never reached the gateway, becomes EXPIRED. If the gateway cannot be asked, nothing
 * is expired: a late success stays possible and the next run tries again. An attempt held for
 * review at the gateway never expires, and a late sweep catches payments made after we expired
 * the checkout at gateways that do not enforce our expiry.
 */
@Injectable()
export class ReconciliationJob {
  constructor(
    private readonly repository: ReconciliationRepository,
    private readonly sync: PaymentStatusSync,
    private readonly registry: ProviderRegistry,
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
    const ago = (minutes: number) =>
      new Date(now.getTime() - minutes * MINUTE_MS);
    const attempts = await this.repository.claimAttemptsToCheck({
      now,
      createdBefore: ago(afterMinutes),
      checkedBefore: ago(recheckMinutes),
      limit: batchSize,
      lateSweep: {
        providers: this.registry
          .list()
          .filter((provider) => !provider.capabilities().enforcesCheckoutExpiry)
          .map((provider) => provider.name),
        expiredAfter: ago(LATE_SWEEP_HOURS * 60),
        checkedBefore: ago(LATE_RECHECK_MINUTES),
      },
    });
    const summary: ReconciliationRunSummary = {
      claimed: attempts.length,
      updated: 0,
      expired: 0,
      unchanged: 0,
      errors: 0,
    };
    for (const attempt of attempts) {
      try {
        summary[await this.check(attempt.id, attempt.status)] += 1;
      } catch (error) {
        summary.errors += 1;
        this.logger.warn(
          { err: error, attemptId: attempt.id },
          'Could not reconcile payment attempt',
        );
      }
    }
    if (attempts.length > 0) this.logger.info(summary, 'Reconciliation run');
    return summary;
  }

  private async check(
    attemptId: string,
    statusBefore: string,
  ): Promise<'updated' | 'expired' | 'unchanged'> {
    const payment = await this.sync.syncAttempt(attemptId);
    const attempt = payment.findAttempt(attemptId);
    if (attempt.status !== statusBefore) return 'updated';
    // Late sweep found no payment, or the gateway holds it for review: the merchant decides
    // in the gateway's dashboard, however long that takes. Never expire either.
    if (attempt.status !== 'PENDING' || attempt.pendingReason === 'ON_HOLD') {
      return 'unchanged';
    }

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
