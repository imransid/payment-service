import { createHmac, timingSafeEqual } from 'node:crypto';

// How client apps check that a webhook really comes from this service (spec 8.7).
// signature = "v1=" + hex(HMAC-SHA256(signingSecret, `${timestamp}.${rawBody}`))
// The timestamp is part of the signed string, so an old webhook cannot be replayed later
// with a fresh timestamp: the receiver rejects timestamps older than a few minutes.

export const SIGNATURE_HEADER = 'x-payment-signature';
export const TIMESTAMP_HEADER = 'x-payment-timestamp';
export const EVENT_ID_HEADER = 'x-payment-event-id';
export const DEFAULT_TOLERANCE_SECONDS = 300;

export function signWebhook(
  secret: string,
  timestamp: number,
  rawBody: string,
): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
}

/**
 * The check a client app runs (also used by our test receiver). Valid only when the signature
 * matches AND the timestamp is within the tolerance of "now".
 */
export function verifyWebhookSignature(input: {
  secret: string;
  rawBody: string;
  signature: string | undefined;
  timestamp: string | undefined;
  nowSeconds: number;
  toleranceSeconds?: number;
}): boolean {
  const timestamp = Number(input.timestamp);
  if (!input.signature || !Number.isInteger(timestamp)) return false;
  if (
    Math.abs(input.nowSeconds - timestamp) >
    (input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)
  ) {
    return false;
  }
  const expected = Buffer.from(
    signWebhook(input.secret, timestamp, input.rawBody),
  );
  const given = Buffer.from(input.signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
