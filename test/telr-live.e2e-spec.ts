import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { TelrPaymentProvider } from '../src/modules/gateways/providers/telr/telr.provider.js';
import { Money } from '../src/shared/domain/money.js';
import { HttpClient } from '../src/shared/infrastructure/http/http-client.js';

// Optional live check against a Telr store in TEST mode (order "test": "1").
// It runs only when TELR_TEST_STORE_ID and TELR_TEST_AUTH_KEY are set in .env, and it only
// CREATES an order and reads it back. It never pays: that is a manual step (docs/TESTING.md).

function readTelrTestKeys() {
  let values: Record<string, string | undefined> = {};
  try {
    values = parseEnv(readFileSync('.env', 'utf8'));
  } catch {
    return undefined;
  }
  const storeId = values['TELR_TEST_STORE_ID'];
  const authKey = values['TELR_TEST_AUTH_KEY'];
  if (!storeId || !authKey) return undefined;
  return {
    credentials: {
      storeId,
      authKey,
      adviceSecret: values['TELR_TEST_ADVICE_SECRET'] || 'not-used-here',
    },
    currency: values['TELR_TEST_CURRENCY'] || 'AED',
  };
}

const keys = readTelrTestKeys();

describe.skipIf(!keys)('Telr test mode (live store, optional)', () => {
  it('creates a real test order and reads it back as pending', async () => {
    const telr = new TelrPaymentProvider(new HttpClient());
    const orderReference = `live-check-${randomUUID()}`;
    const credentials = telr.validateCredentials(keys!.credentials);

    const checkout = await telr.createCheckout(
      {
        mode: 'test',
        orderReference,
        amount: Money.ofMinor(100, keys!.currency),
        description: 'Payment service live check',
        customer: { email: 'live-check@example.com', reference: 'live-check' },
        language: 'en',
        returnUrl: 'https://payments.example.com/v1/checkout/return/live-check',
        webhookUrl: 'https://payments.example.com/v1/webhooks/telr',
        expiresAt: new Date(Date.now() + 30 * 60_000),
      },
      credentials,
    );

    expect(checkout.sessionId).toBeTruthy();
    expect(checkout.checkoutUrl).toMatch(/^https:\/\/secure\.telr\.com\//);

    const status = await telr.getPaymentStatus(
      {
        mode: 'test',
        sessionId: checkout.sessionId,
        orderReference,
        currency: keys!.currency,
      },
      credentials,
    );
    expect(status.status).toBe('PENDING');
  });
});
