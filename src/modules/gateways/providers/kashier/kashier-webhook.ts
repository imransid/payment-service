import { createHmac, timingSafeEqual } from 'node:crypto';
import type { NormalizedProviderEvent } from '../../application/payment-provider.port.js';
import { ProviderRequestError } from '../../application/provider-request.error.js';

// Kashier webhooks, from https://developers.kashier.io/docs/webhooks and /docs/webhooks/payloads:
// body { event, data }; signature in header "x-kashier-signature"; signed string built from
// data.signatureKeys, sorted, values URL-encoded, joined as key=value&...; HMAC-SHA256 with the
// Payment API Key (not the Secret Key); lowercase hex.

export const KASHIER_SIGNATURE_HEADER = 'x-kashier-signature';

/**
 * URL-encodes like the query-string package's strict mode (the docs' Node sample):
 * encodeURIComponent, plus ! ' ( ) * encoded too. Space becomes %20 and | becomes %7C.
 */
export function strictEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** The string Kashier signs: sorted signatureKeys, key=encoded(value), joined with &. */
export function kashierSignaturePayload(
  data: Record<string, unknown>,
  signatureKeys: readonly string[],
): string {
  return [...signatureKeys]
    .sort()
    .map((key) => `${key}=${strictEncode(stringifyValue(data[key]))}`)
    .join('&');
}

export function kashierSignature(
  payload: string,
  paymentApiKey: string,
): string {
  return createHmac('sha256', paymentApiKey).update(payload).digest('hex');
}

/** True only when the header matches the signature computed from the raw body. */
export function verifyKashierSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  paymentApiKey: string,
): boolean {
  if (!signatureHeader || !/^[0-9a-fA-F]{64}$/.test(signatureHeader))
    return false;
  let data: Record<string, unknown>;
  try {
    data = asRecord(asRecord(JSON.parse(rawBody.toString('utf8')))['data']);
  } catch {
    return false;
  }
  const keys = data['signatureKeys'];
  if (
    !Array.isArray(keys) ||
    keys.length === 0 ||
    !keys.every((k) => typeof k === 'string')
  ) {
    return false;
  }
  const expected = Buffer.from(
    kashierSignature(
      kashierSignaturePayload(data, keys as string[]),
      paymentApiKey,
    ),
    'hex',
  );
  // The docs say: compare "case-insensitive hex"; Buffer.from(hex) ignores case.
  const given = Buffer.from(signatureHeader, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const PAYMENT_EVENTS = new Set([
  'pay',
  'authorize',
  'capture',
  'void',
  'reject',
  'reversal',
  // "a replayed notification arrives as event: "idempotency"" (docs, Webhooks)
  'idempotency',
]);
const REFUND_EVENTS = new Set(['refund', 'partial_refund']);

/**
 * Normalizes a Kashier webhook. The outcome comes from data.status only: the docs warn that
 * failed operations reuse the same event name ("Branch on data.status, never on event alone").
 */
export function parseKashierWebhook(body: unknown): NormalizedProviderEvent {
  const record = asRecord(body);
  const data = asRecord(record['data']);
  const eventType =
    typeof record['event'] === 'string' ? record['event'] : 'unknown';
  const status =
    typeof data['status'] === 'string' ? data['status'] : 'UNKNOWN';
  const transactionId =
    typeof data['transactionId'] === 'string' ? data['transactionId'] : '';
  if (!transactionId) {
    throw new ProviderRequestError(
      'kashier',
      'Kashier webhook without data.transactionId',
      false,
    );
  }
  const outcome =
    status === 'SUCCESS' || status === 'FAILURE' || status === 'PENDING'
      ? status
      : 'UNKNOWN';
  return {
    kind: REFUND_EVENTS.has(eventType)
      ? 'refund'
      : PAYMENT_EVENTS.has(eventType)
        ? 'payment'
        : 'other',
    outcome,
    eventType,
    orderReference: stringOrUndefined(data['merchantOrderId']),
    providerOrderId: stringOrUndefined(data['kashierOrderId']),
    transactionId,
    // Kashier itself dedupes on transactionId + status; "Key your processing on transactionId + status".
    dedupeKey: `kashier:${transactionId}:${status}`,
    raw: record,
  };
}

function stringifyValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  // Nested values are not documented for signing; JSON is the most predictable choice.
  return JSON.stringify(value);
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
