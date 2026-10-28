import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { KashierPaymentProvider } from '../src/modules/gateways/providers/kashier/kashier.provider.js';
import { Money } from '../src/shared/domain/money.js';
import { HttpClient } from '../src/shared/infrastructure/http/http-client.js';

// Optional live check against Kashier's TEST environment (test-api.kashier.io).
// It runs only when KASHIER_TEST_SECRET_KEY, KASHIER_TEST_API_KEY and KASHIER_TEST_MERCHANT_ID
// are set in .env, and it only CREATES a session and reads it back. It never opens or pays
// the checkout page: paying with the test card is a manual step (see docs/TESTING.md).

function readKashierTestKeys() {
  let values: Record<string, string | undefined> = {};
  try {
    values = parseEnv(readFileSync('.env', 'utf8'));
  } catch {
    return undefined;
  }
  const secretKey = values['KASHIER_TEST_SECRET_KEY'];
  const apiKey = values['KASHIER_TEST_API_KEY'];
  const merchantId = values['KASHIER_TEST_MERCHANT_ID'];
  return secretKey && apiKey && merchantId
    ? { secretKey, apiKey, merchantId }
    : undefined;
}

const keys = readKashierTestKeys();

describe.skipIf(!keys)(
  'Kashier test environment (live sandbox, optional)',
  () => {
    it('creates a real test session and reads it back as pending', async () => {
      const kashier = new KashierPaymentProvider(new HttpClient());
      const orderReference = `live-check-${randomUUID()}`;

      const checkout = await kashier.createCheckout(
        {
          mode: 'test',
          orderReference,
          amount: Money.ofMinor(100, 'EGP'),
          description: 'Payment service live sandbox check',
          customer: {
            email: 'sandbox-check@example.com',
            reference: 'sandbox-check',
          },
          language: 'en',
          returnUrl: 'http://localhost:8086/v1/checkout/return/live-check',
          webhookUrl: 'http://localhost:8086/v1/webhooks/kashier/live-check',
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
        keys!,
      );

      expect(checkout.sessionId).toBeTruthy();
      expect(checkout.checkoutUrl).toMatch(
        /^https:\/\/payments\.kashier\.io\//,
      );

      const status = await kashier.getPaymentStatus(
        {
          mode: 'test',
          sessionId: checkout.sessionId,
          orderReference,
          currency: 'EGP',
        },
        keys!,
      );
      expect(status.status).toBe('PENDING');
    });
  },
);
