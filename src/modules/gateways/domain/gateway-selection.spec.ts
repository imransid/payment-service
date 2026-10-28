import { DomainError } from '../../../shared/domain/domain-error.js';
import {
  type SelectableConnection,
  type SelectionCriteria,
  selectGatewayConnections,
} from './gateway-selection.js';

let sequence = 0;
const connection = (
  overrides: Partial<SelectableConnection> = {},
): SelectableConnection => {
  sequence += 1;
  return {
    id: `c${sequence}`,
    provider: 'kashier',
    mode: 'test',
    isEnabled: true,
    priority: 100,
    isFallback: false,
    supportedCurrencies: ['EGP', 'USD'],
    supportsConnectedAccounts: false,
    createdAt: new Date(2026, 0, 1, 0, 0, sequence),
    ...overrides,
  };
};

const criteria = (
  overrides: Partial<SelectionCriteria> = {},
): SelectionCriteria => ({
  mode: 'test',
  currency: 'EGP',
  needsConnectedAccount: false,
  knownProviders: new Set(['kashier', 'fake']),
  ...overrides,
});

const ids = (list: SelectableConnection[]) => list.map((c) => c.id);

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as DomainError).code;
  }
  return undefined;
}

describe('selectGatewayConnections', () => {
  it('picks the lowest priority number first', () => {
    const low = connection({ priority: 10 });
    const high = connection({ priority: 50 });

    expect(ids(selectGatewayConnections([high, low], criteria()))).toEqual([
      low.id,
    ]);
  });

  it('adds later connections only when they are marked as fallback', () => {
    const primary = connection({ priority: 1 });
    const fallback = connection({ priority: 2, isFallback: true });
    const notFallback = connection({ priority: 3 });

    expect(
      ids(
        selectGatewayConnections([notFallback, fallback, primary], criteria()),
      ),
    ).toEqual([primary.id, fallback.id]);
  });

  it('breaks priority ties by creation time', () => {
    const older = connection({ priority: 5 });
    const newer = connection({ priority: 5, isFallback: true });

    expect(ids(selectGatewayConnections([newer, older], criteria()))).toEqual([
      older.id,
      newer.id,
    ]);
  });

  it('ignores disabled connections, the other mode and providers without an adapter', () => {
    const disabled = connection({ priority: 1, isEnabled: false });
    const live = connection({ priority: 1, mode: 'live' });
    const unknown = connection({ priority: 1, provider: 'paymob' });
    const usable = connection({ priority: 9 });

    expect(
      ids(
        selectGatewayConnections([disabled, live, unknown, usable], criteria()),
      ),
    ).toEqual([usable.id]);
  });

  it('uses only the requested provider, with its own fallbacks', () => {
    const kashier = connection({ priority: 1 });
    const fake = connection({ priority: 5, provider: 'fake' });
    const fakeFallback = connection({
      priority: 6,
      provider: 'fake',
      isFallback: true,
    });

    expect(
      ids(
        selectGatewayConnections(
          [kashier, fake, fakeFallback],
          criteria({ requestedProvider: 'fake' }),
        ),
      ),
    ).toEqual([fake.id, fakeFallback.id]);
  });

  it('fails clearly when the requested provider has no usable connection', () => {
    expect(
      codeOf(() =>
        selectGatewayConnections(
          [connection()],
          criteria({ requestedProvider: 'fake' }),
        ),
      ),
    ).toBe('PROVIDER_NOT_AVAILABLE');
  });

  it('skips connections that do not support the currency', () => {
    const egpOnly = connection({ priority: 1, supportedCurrencies: ['EGP'] });
    const usd = connection({ priority: 2, supportedCurrencies: ['USD'] });

    expect(
      ids(
        selectGatewayConnections([egpOnly, usd], criteria({ currency: 'USD' })),
      ),
    ).toEqual([usd.id]);
    expect(
      codeOf(() =>
        selectGatewayConnections([egpOnly], criteria({ currency: 'GBP' })),
      ),
    ).toBe('NO_GATEWAY_AVAILABLE');
  });

  it('needs connected accounts for a marketplace payment, and says so when missing', () => {
    const plain = connection({ priority: 1 });
    const marketplace = connection({
      priority: 2,
      supportsConnectedAccounts: true,
    });

    expect(
      ids(
        selectGatewayConnections(
          [plain, marketplace],
          criteria({ needsConnectedAccount: true }),
        ),
      ),
    ).toEqual([marketplace.id]);
    expect(
      codeOf(() =>
        selectGatewayConnections(
          [plain],
          criteria({ needsConnectedAccount: true }),
        ),
      ),
    ).toBe('CONNECTED_ACCOUNTS_NOT_SUPPORTED');
  });

  it('fails when the client app has no connection at all', () => {
    expect(codeOf(() => selectGatewayConnections([], criteria()))).toBe(
      'NO_GATEWAY_AVAILABLE',
    );
  });
});
