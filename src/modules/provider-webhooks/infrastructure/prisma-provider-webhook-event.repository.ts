import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { maskCardNumbers } from '../../../shared/infrastructure/logger/card-number-mask.js';
import { isUniqueViolation } from '../../../shared/infrastructure/prisma/prisma-errors.js';
import { PrismaService } from '../../../shared/infrastructure/prisma/prisma.service.js';
import { ProviderWebhookEventRepository } from '../application/provider-webhook-event.repository.js';

@Injectable()
export class PrismaProviderWebhookEventRepository extends ProviderWebhookEventRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async record(input: {
    provider: string;
    gatewayConnectionId: string | null;
    payload: unknown;
  }): Promise<string> {
    const row = await this.prisma.providerWebhookEvent.create({
      data: {
        provider: input.provider.slice(0, 40),
        gatewayConnectionId: input.gatewayConnectionId,
        // Card numbers are masked even in the raw log.
        payload: (maskCardNumbers(input.payload ?? null) ??
          null) as Prisma.InputJsonValue,
      },
    });
    return row.id;
  }

  async markRejected(
    id: string,
    reason: string,
    signatureValid: boolean | null,
  ): Promise<void> {
    await this.prisma.providerWebhookEvent.update({
      where: { id },
      data: {
        status: 'REJECTED',
        error: reason,
        signatureValid,
        processedAt: new Date(),
      },
    });
  }

  async isAlreadyHandled(dedupeKey: string): Promise<boolean> {
    return (
      (await this.prisma.providerWebhookEvent.count({
        where: { dedupeKey },
        take: 1,
      })) > 0
    );
  }

  async markHandled(
    id: string,
    outcome: {
      status: 'PROCESSED' | 'IGNORED';
      dedupeKey: string | null;
      eventType: string;
      note?: string;
      paymentId?: string;
      attemptId?: string;
    },
  ): Promise<'ok' | 'duplicate'> {
    const data = {
      status: outcome.status,
      signatureValid: true,
      eventType: outcome.eventType,
      error: outcome.note ?? null,
      paymentId: outcome.paymentId ?? null,
      attemptId: outcome.attemptId ?? null,
      processedAt: new Date(),
    };
    try {
      await this.prisma.providerWebhookEvent.update({
        where: { id },
        data: { ...data, dedupeKey: outcome.dedupeKey },
      });
      return 'ok';
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Another delivery of the same event claimed the key a moment earlier.
      await this.prisma.providerWebhookEvent.update({
        where: { id },
        data: { ...data, status: 'IGNORED', error: 'Duplicate delivery' },
      });
      return 'duplicate';
    }
  }

  async markFailed(
    id: string,
    outcome: {
      eventType: string;
      error: string;
      paymentId?: string;
      attemptId?: string;
    },
  ): Promise<void> {
    await this.prisma.providerWebhookEvent.update({
      where: { id },
      data: {
        status: 'FAILED',
        signatureValid: true,
        eventType: outcome.eventType,
        error: outcome.error.slice(0, 500),
        paymentId: outcome.paymentId ?? null,
        attemptId: outcome.attemptId ?? null,
        processedAt: new Date(),
      },
    });
  }
}
