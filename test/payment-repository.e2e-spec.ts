import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Payment } from '../src/modules/payments/domain/payment.js';
import { PaymentRepository } from '../src/modules/payments/domain/payment.repository.js';
import { DomainError } from '../src/shared/domain/domain-error.js';
import { Money } from '../src/shared/domain/money.js';
import { PrismaService } from '../src/shared/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './utils/create-test-app.js';
import { createTestClientApp, createTestConnection } from './utils/admin.js';

describe('PaymentRepository (Prisma)', () => {
  let app: NestExpressApplication;
  let repository: PaymentRepository;
  let prisma: PrismaService;
  let clientAppId: string;
  let connectionId: string;

  beforeAll(async () => {
    app = await createTestApp();
    repository = app.get(PaymentRepository);
    prisma = app.get(PrismaService);
    ({ clientAppId } = await createTestClientApp(app));
    connectionId = await createTestConnection(app, clientAppId);
  });

  afterAll(async () => {
    await app.close();
  });

  function newPayment(externalOrderId = `order-${randomUUID()}`): Payment {
    return Payment.create(
      {
        id: randomUUID(),
        clientAppId,
        mode: 'test',
        externalOrderId,
        amount: Money.ofMinor(12345, 'EGP'),
        description: 'Haircut',
        customer: {
          email: 'c@example.com',
          reference: 'cust-1',
          name: 'Mona',
          phone: null,
        },
        payee: { reference: 'salon-7', providerAccountRef: 'MID-1-2' },
        metadata: { bookingId: 'b-1' },
        returnUrl: 'https://shop.example.com/done',
        language: 'ar',
      },
      new Date(),
    );
  }

  function startAttempt(payment: Payment): string {
    const id = randomUUID();
    payment.startAttempt(
      {
        id,
        gatewayConnectionId: connectionId,
        provider: 'fake',
        providerReference: `ref-${id}`,
        providerSessionId: `sess-${id}`,
        checkoutUrl: 'https://checkout.example.com/x',
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      new Date(),
    );
    return id;
  }

  const outboxTypes = async (paymentId: string) =>
    (
      await prisma.outboxEvent.findMany({
        where: { aggregateId: paymentId },
        orderBy: { createdAt: 'asc' },
      })
    ).map((row) => row.eventType);

  it('stores and loads a payment with attempts and refunds, and writes its events to the outbox', async () => {
    const payment = newPayment();
    await repository.add(payment);

    const attemptId = startAttempt(payment);
    await repository.save(payment);
    payment.applyAttemptOutcome(
      attemptId,
      {
        status: 'SUCCEEDED',
        paidAmount: Money.ofMinor(12345, 'EGP'),
        providerOrderId: 'ko-1',
      },
      new Date(),
    );
    const refund = payment.requestRefund(
      {
        id: randomUUID(),
        amount: Money.ofMinor(345, 'EGP'),
        reason: 'partial',
      },
      new Date(),
    );
    payment.completeRefund(refund.id, 'kr-1', new Date());
    await repository.save(payment);

    const loaded = await repository.findById(payment.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.status).toBe('PARTIALLY_REFUNDED');
    expect(loaded!.version).toBe(2);
    expect(loaded!.amount.amountMinor).toBe(12345);
    expect(loaded!.payee).toEqual({
      reference: 'salon-7',
      providerAccountRef: 'MID-1-2',
    });
    expect(loaded!.metadata).toEqual({ bookingId: 'b-1' });
    expect(loaded!.language).toBe('ar');
    expect(loaded!.findAttempt(attemptId)).toMatchObject({
      status: 'SUCCEEDED',
      providerOrderId: 'ko-1',
    });
    expect(loaded!.findAttempt(attemptId).paidAmount?.amountMinor).toBe(12345);
    expect(loaded!.findRefund(refund.id)).toMatchObject({
      status: 'SUCCEEDED',
      providerRefundId: 'kr-1',
    });

    expect(await outboxTypes(payment.id)).toEqual([
      'payment.created',
      'payment.succeeded',
      'payment.refunded',
    ]);
  });

  it('refuses a second payment for the same order of the same app', async () => {
    const externalOrderId = `order-${randomUUID()}`;
    await repository.add(newPayment(externalOrderId));

    await expect(
      repository.add(newPayment(externalOrderId)),
    ).rejects.toMatchObject({
      code: 'DUPLICATE_EXTERNAL_ORDER_ID',
    });
  });

  it('blocks the second of two concurrent updates (optimistic locking), and writes none of its events', async () => {
    const payment = newPayment();
    await repository.add(payment);
    const attemptId = startAttempt(payment);
    await repository.save(payment);

    // Two workers (say, a webhook and the reconciliation job) load the same version.
    const webhookCopy = (await repository.findById(payment.id))!;
    const jobCopy = (await repository.findById(payment.id))!;

    webhookCopy.applyAttemptOutcome(
      attemptId,
      { status: 'SUCCEEDED', paidAmount: Money.ofMinor(12345, 'EGP') },
      new Date(),
    );
    await repository.save(webhookCopy);

    jobCopy.applyAttemptOutcome(attemptId, { status: 'EXPIRED' }, new Date());
    const error = await repository.save(jobCopy).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe('CONCURRENT_MODIFICATION');
    expect((await repository.findById(payment.id))!.status).toBe('SUCCEEDED');
    expect(await outboxTypes(payment.id)).toEqual([
      'payment.created',
      'payment.succeeded',
    ]);
  });

  it('finds payments by attempt, by gateway reference and by order id, scoped to the app', async () => {
    const payment = newPayment();
    await repository.add(payment);
    const attemptId = startAttempt(payment);
    await repository.save(payment);
    const other = await createTestClientApp(app);

    expect((await repository.findByAttemptId(attemptId))?.id).toBe(payment.id);
    expect(
      (await repository.findByProviderReference(`ref-${attemptId}`))?.id,
    ).toBe(payment.id);
    expect(
      (
        await repository.findByExternalOrderId(
          clientAppId,
          payment.externalOrderId,
        )
      )?.id,
    ).toBe(payment.id);
    expect(
      await repository.findForClientApp(clientAppId, payment.id),
    ).not.toBeNull();
    expect(
      await repository.findForClientApp(other.clientAppId, payment.id),
    ).toBeNull();
  });

  it('stores gateway responses without secrets', async () => {
    const payment = newPayment();
    await repository.add(payment);
    const attemptId = startAttempt(payment);
    await repository.save(payment);

    await repository.recordProviderResponse(attemptId, {
      _id: 'sess',
      apiKey: 'echoed-secret',
      card: '5123450000000008',
    });

    const row = await prisma.paymentAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    expect(JSON.stringify(row.rawLastResponse)).not.toContain('echoed-secret');
    expect(JSON.stringify(row.rawLastResponse)).not.toContain(
      '5123450000000008',
    );
  });
});
