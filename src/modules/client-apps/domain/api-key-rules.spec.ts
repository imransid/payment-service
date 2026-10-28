import { DomainError } from '../../../shared/domain/domain-error.js';
import {
  type ApiKeyState,
  apiKeyStatus,
  assertCanAddKey,
  assertCanRotate,
  isApiKeyUsable,
} from './api-key-rules.js';

const NOW = new Date('2026-10-28T12:00:00Z');
const LATER = new Date('2026-10-29T12:00:00Z');
const EARLIER = new Date('2026-10-27T12:00:00Z');

const key = (overrides: Partial<ApiKeyState> = {}): ApiKeyState => ({
  mode: 'test',
  expiresAt: null,
  revokedAt: null,
  ...overrides,
});

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as DomainError).code;
  }
  return undefined;
}

describe('api key rules', () => {
  it.each([
    [key(), 'active', true],
    [key({ expiresAt: LATER }), 'expiring', true],
    [key({ expiresAt: EARLIER }), 'expired', false],
    [key({ expiresAt: NOW }), 'expired', false],
    [key({ revokedAt: EARLIER }), 'revoked', false],
    [key({ revokedAt: EARLIER, expiresAt: LATER }), 'revoked', false],
  ])('status of %o is %s (usable: %s)', (state, status, usable) => {
    expect(apiKeyStatus(state, NOW)).toBe(status);
    expect(isApiKeyUsable(state, NOW)).toBe(usable);
  });

  it('allows a second usable key of a mode (rotation needs two)', () => {
    expect(codeOf(() => assertCanAddKey([key()], 'test', NOW))).toBeUndefined();
  });

  it('refuses a third usable key of the same mode', () => {
    expect(
      codeOf(() =>
        assertCanAddKey([key(), key({ expiresAt: LATER })], 'test', NOW),
      ),
    ).toBe('TOO_MANY_ACTIVE_API_KEYS');
  });

  it('does not count revoked or expired keys, or keys of the other mode', () => {
    const existing = [
      key({ revokedAt: EARLIER }),
      key({ expiresAt: EARLIER }),
      key({ mode: 'live' }),
      key({ mode: 'live' }),
      key(),
    ];
    expect(
      codeOf(() => assertCanAddKey(existing, 'test', NOW)),
    ).toBeUndefined();
  });

  it('rotates only active keys', () => {
    expect(codeOf(() => assertCanRotate(key(), NOW))).toBeUndefined();
    expect(codeOf(() => assertCanRotate(key({ expiresAt: LATER }), NOW))).toBe(
      'API_KEY_ALREADY_ROTATING',
    );
    expect(
      codeOf(() => assertCanRotate(key({ revokedAt: EARLIER }), NOW)),
    ).toBe('API_KEY_NOT_ACTIVE');
    expect(
      codeOf(() => assertCanRotate(key({ expiresAt: EARLIER }), NOW)),
    ).toBe('API_KEY_NOT_ACTIVE');
  });
});
