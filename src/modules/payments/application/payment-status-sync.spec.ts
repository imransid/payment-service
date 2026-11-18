import { Money } from '../../../shared/domain/money.js';
import type { ProviderPaymentStatus } from '../../gateways/application/payment-provider.port.js';
import { toOutcome } from './payment-status-sync.js';

describe('toOutcome', () => {
  const status = (
    overrides: Partial<ProviderPaymentStatus>,
  ): ProviderPaymentStatus => ({
    status: 'PENDING',
    providerStatus: 'X',
    raw: {},
    ...overrides,
  });

  it('keeps a held payment pending: authorised at the gateway is not paid, and not failed', () => {
    expect(
      toOutcome(status({ status: 'ON_HOLD', providerStatus: '2' })),
    ).toEqual({
      status: 'PENDING',
      paidAmount: undefined,
      providerOrderId: undefined,
      providerTransactionId: undefined,
      failureCode: undefined,
    });
  });

  it('passes a success through with what was paid', () => {
    const paid = Money.ofMinor(10000, 'EGP');
    expect(
      toOutcome(status({ status: 'SUCCEEDED', paidAmount: paid })),
    ).toMatchObject({ status: 'SUCCEEDED', paidAmount: paid });
  });

  it("names the gateway's status in the failure code", () => {
    expect(
      toOutcome(status({ status: 'FAILED', providerStatus: 'REJECTED' })),
    ).toMatchObject({ status: 'FAILED', failureCode: 'PROVIDER_REJECTED' });
  });
});
