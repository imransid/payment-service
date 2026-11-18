import { createHash, timingSafeEqual } from 'node:crypto';
import type { NormalizedProviderEvent } from '../../application/payment-provider.port.js';
import { ProviderRequestError } from '../../application/provider-request.error.js';
import type { TelrCredentials } from './telr-credentials.js';

// Telr's Transaction Advice (docs.telr.com, reference/webhook). tran_check is the SHA1 hex of
// the advice secret and these fields, joined with ":", values URL-decoded and trimmed, missing
// ones empty. When the optional tran_order field is sent, it goes right after tran_firstref.
const SIGNED_FIELDS = [
  'tran_store',
  'tran_type',
  'tran_class',
  'tran_test',
  'tran_ref',
  'tran_prevref',
  'tran_firstref',
  'tran_currency',
  'tran_amount',
  'tran_cartid',
  'tran_desc',
  'tran_status',
  'tran_authcode',
  'tran_authmessage',
];

/** The transaction types a refund can be made against (a sale, or the capture of an auth). */
const REFUNDABLE_TYPES = ['sale', 'capture'];
const PAYMENT_TYPES = [...REFUNDABLE_TYPES, 'auth', 'void', 'capture reversal'];
const REFUND_TYPES = ['refund', 'refund reversal'];

/**
 * The advice fields as plain strings. Telr does not state the content type; its PHP sample reads
 * a form post, so a form body is the default and a JSON body is accepted too.
 */
export function adviceFields(body: unknown): Record<string, string> {
  if (Buffer.isBuffer(body)) {
    const text = body.toString('utf8').trim();
    if (!text.startsWith('{'))
      return Object.fromEntries(new URLSearchParams(text));
    try {
      return adviceFields(JSON.parse(text));
    } catch {
      return {};
    }
  }
  if (typeof body !== 'object' || body === null) return {};
  return Object.fromEntries(
    Object.entries(body).map(([key, value]) => [key, String(value ?? '')]),
  );
}

export function telrAdviceCheck(
  fields: Record<string, string>,
  secret: string,
): string {
  const names =
    fields['tran_order'] === undefined
      ? SIGNED_FIELDS
      : [...SIGNED_FIELDS.slice(0, 7), 'tran_order', ...SIGNED_FIELDS.slice(7)];
  const text = [
    secret,
    ...names.map((name) => (fields[name] ?? '').trim()),
  ].join(':');
  return createHash('sha1').update(text, 'utf8').digest('hex');
}

/** Checks tran_check (any letter case, constant time) and that the advice is for this store. */
export function verifyTelrAdvice(
  rawBody: Buffer,
  credentials: TelrCredentials,
): boolean {
  const fields = adviceFields(rawBody);
  const given = (fields['tran_check'] ?? '').trim().toLowerCase();
  if (!given || (fields['tran_store'] ?? '').trim() !== credentials.storeId) {
    return false;
  }
  const expected = telrAdviceCheck(fields, credentials.adviceSecret);
  return (
    given.length === expected.length &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  );
}

/** Our order reference (tran_cartid), read BEFORE the advice is verified: only to find the connection. */
export function peekTelrCartId(body: unknown): string | undefined {
  return adviceFields(body)['tran_cartid']?.trim() || undefined;
}

/** Drops billing details and card data we do not need before the advice is stored. */
export function sanitizeTelrAdvice(body: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(adviceFields(body)).filter(
      ([key]) =>
        key === 'card_last4' ||
        !(
          key.startsWith('bill_') ||
          key.startsWith('card_') ||
          key === 'bin_number'
        ),
    ),
  );
}

/**
 * The advice in our own words. tran_status A is authorised, H authorised but on hold, anything
 * else "could not be processed". It only triggers a status check; it never decides by itself.
 */
export function parseTelrAdvice(body: unknown): NormalizedProviderEvent {
  const fields = adviceFields(body);
  const ref = fields['tran_ref']?.trim();
  const status = (fields['tran_status'] ?? '').trim().toUpperCase();
  const type = (fields['tran_type'] ?? '').trim().toLowerCase();
  if (!ref || !status) {
    throw new ProviderRequestError(
      'telr',
      'Transaction Advice without tran_ref or tran_status',
      false,
    );
  }
  const kind = PAYMENT_TYPES.includes(type)
    ? 'payment'
    : REFUND_TYPES.includes(type)
      ? 'refund'
      : 'other';
  const authorised = status === 'A' || status === 'H';
  return {
    kind,
    outcome:
      status === 'A' ? 'SUCCESS' : status === 'H' ? 'PENDING' : 'FAILURE',
    eventType: `${type || 'unknown'}:${status}`,
    orderReference: fields['tran_cartid']?.trim() || undefined,
    transactionId: ref,
    dedupeKey: `telr:${ref}:${status}`,
    // Telr's status check does not return the transaction ref, but refunds need it.
    paymentTransactionRef:
      authorised && REFUNDABLE_TYPES.includes(type) ? ref : undefined,
    raw: sanitizeTelrAdvice(fields),
  };
}
