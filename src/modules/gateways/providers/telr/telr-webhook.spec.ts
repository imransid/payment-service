import { createHash } from 'node:crypto';
import {
  parseTelrAdvice,
  sanitizeTelrAdvice,
  telrAdviceCheck,
  verifyTelrAdvice,
} from './telr-webhook.js';

const CREDENTIALS = {
  storeId: '15996',
  authKey: 'auth',
  adviceSecret: 'secret-1',
  remoteKey: '',
};

const ADVICE: Record<string, string> = {
  tran_store: '15996',
  tran_type: 'sale',
  tran_class: 'ecom',
  tran_test: '1',
  tran_ref: '040023658234',
  tran_currency: 'AED',
  tran_amount: '150.00',
  tran_cartid: 'cart-1',
  tran_desc: 'Haircut & blow dry',
  tran_status: 'A',
  tran_authcode: '123456',
  tran_authmessage: 'Authorised',
  bill_fname: 'Sara',
  bill_email: 'sara@example.com',
  card_last4: '1111',
  card_code: 'VC',
};

const signed = (fields: Record<string, string>, secret = 'secret-1') => ({
  ...fields,
  tran_check: telrAdviceCheck(fields, secret),
});
const form = (fields: Record<string, string>) =>
  Buffer.from(new URLSearchParams(fields).toString());

describe('Telr Transaction Advice', () => {
  it('hashes exactly the documented string: secret, then 14 fields joined with ":"', () => {
    const expected = createHash('sha1')
      .update(
        'secret-1:15996:sale:ecom:1:040023658234:::AED:150.00:cart-1:Haircut & blow dry:A:123456:Authorised',
      )
      .digest('hex');

    expect(telrAdviceCheck(ADVICE, 'secret-1')).toBe(expected);
  });

  it('puts tran_order right after tran_firstref when Telr sends it', () => {
    const expected = createHash('sha1')
      .update(
        'secret-1:15996:sale:ecom:1:040023658234:::ORD-9:AED:150.00:cart-1:Haircut & blow dry:A:123456:Authorised',
      )
      .digest('hex');

    expect(
      telrAdviceCheck({ ...ADVICE, tran_order: 'ORD-9' }, 'secret-1'),
    ).toBe(expected);
  });

  it('accepts a signed form advice, with percent-encoded and "+" values, and an upper-case check', () => {
    const fields = signed(ADVICE);
    const body = form({
      ...fields,
      tran_check: (fields['tran_check'] ?? '').toUpperCase(),
    });

    expect(body.toString()).toContain('Haircut+%26+blow+dry');
    expect(verifyTelrAdvice(body, CREDENTIALS)).toBe(true);
  });

  it('accepts the same advice as JSON', () => {
    expect(
      verifyTelrAdvice(
        Buffer.from(JSON.stringify(signed(ADVICE))),
        CREDENTIALS,
      ),
    ).toBe(true);
  });

  it.each([
    ['a changed amount', { tran_amount: '1.00' }],
    ['a changed status', { tran_status: 'D' }],
    ['a changed cart id', { tran_cartid: 'cart-2' }],
  ])('refuses %s', (_label, change) => {
    expect(
      verifyTelrAdvice(form({ ...signed(ADVICE), ...change }), CREDENTIALS),
    ).toBe(false);
  });

  it('refuses an advice for another store, even when signed with our secret', () => {
    const other = signed({ ...ADVICE, tran_store: '99999' });

    expect(verifyTelrAdvice(form(other), CREDENTIALS)).toBe(false);
  });

  it('refuses another secret and a missing check', () => {
    expect(
      verifyTelrAdvice(form(signed(ADVICE, 'other-secret')), CREDENTIALS),
    ).toBe(false);
    expect(verifyTelrAdvice(form(ADVICE), CREDENTIALS)).toBe(false);
  });

  it('reads a sale as a payment, with the ref refunds need and a telr dedupe key', () => {
    expect(parseTelrAdvice(ADVICE)).toMatchObject({
      kind: 'payment',
      outcome: 'SUCCESS',
      eventType: 'sale:A',
      orderReference: 'cart-1',
      transactionId: '040023658234',
      dedupeKey: 'telr:040023658234:A',
      paymentTransactionRef: '040023658234',
    });
  });

  it.each([
    ['H (on hold)', { tran_status: 'H' }, 'PENDING', '040023658234'],
    ['D (declined)', { tran_status: 'D' }, 'FAILURE', undefined],
    ['an auth', { tran_type: 'Auth' }, 'SUCCESS', undefined],
  ])('reads %s', (_label, change, outcome, ref) => {
    const event = parseTelrAdvice({ ...ADVICE, ...change });

    expect(event.outcome).toBe(outcome);
    expect(event.paymentTransactionRef).toBe(ref);
  });

  it('reads refunds as refund events (stored and ignored)', () => {
    expect(parseTelrAdvice({ ...ADVICE, tran_type: 'Refund' }).kind).toBe(
      'refund',
    );
  });

  it('drops billing details and card data before storage, keeping card_last4', () => {
    const stored = sanitizeTelrAdvice(ADVICE);

    expect(stored).toMatchObject({
      tran_ref: '040023658234',
      card_last4: '1111',
    });
    expect(Object.keys(stored)).not.toContain('bill_fname');
    expect(Object.keys(stored)).not.toContain('bill_email');
    expect(Object.keys(stored)).not.toContain('card_code');
  });
});
