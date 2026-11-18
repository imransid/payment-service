import type { ProviderRefundResult } from '../../application/payment-provider.port.js';

// Telr refunds go through the Remote API, as XML only (docs.telr.com, reference/request-methods):
// <remote><store/><key/><tran><type>refund</type><class>ecom</class><currency/><amount/>
// <ref/><test/></tran></remote>. Two answer shapes are documented
// (reference/authorisation-response-1): <remote><auth><status>A</status>...<tranref/> and a
// decline <Response><Error><Message/><Code/><Note/></Error></Response>.

export function telrRefundXml(input: {
  storeId: string;
  remoteKey: string;
  currency: string;
  amount: string;
  transactionRef: string;
  test: boolean;
}): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<remote>' +
    `<store>${escapeXml(input.storeId)}</store>` +
    `<key>${escapeXml(input.remoteKey)}</key>` +
    '<tran>' +
    '<type>refund</type>' +
    '<class>ecom</class>' +
    `<currency>${escapeXml(input.currency)}</currency>` +
    `<amount>${escapeXml(input.amount)}</amount>` +
    `<ref>${escapeXml(input.transactionRef)}</ref>` +
    `<test>${input.test ? '1' : '0'}</test>` +
    '</tran>' +
    '</remote>'
  );
}

/**
 * A = refunded. D, C, X, an E error (except 99 "Unknown error") or the <Error> shape = refused,
 * no money moved. Anything else (E 99, a status we do not know) stays PENDING for an admin.
 */
export function parseTelrRefundResponse(xml: string): ProviderRefundResult {
  const status = (xmlText(xml, 'status') ?? '').toUpperCase();
  const code = xmlText(xml, 'code') ?? '';
  const message =
    [xmlText(xml, 'message'), xmlText(xml, 'note')]
      .filter(Boolean)
      .join(': ') || 'no details';
  const raw = { status, code, message };

  if (status === 'A') {
    return {
      status: 'SUCCEEDED',
      providerRefundId: xmlText(xml, 'tranref'),
      raw,
    };
  }
  const refused =
    ['D', 'C', 'X'].includes(status) ||
    (status === 'E' && code !== '99') ||
    (status === '' && /<error[\s>]/i.test(xml));
  if (!refused) return { status: 'PENDING', raw };
  return {
    status: 'FAILED',
    failureCode: `TELR_${status || 'ERROR'}${code ? `_${code}` : ''}`,
    failureMessage: `Telr refused the refund: ${message}`.slice(0, 200),
    raw,
  };
}

/** The text of the first <name> element, any letter case. Enough for Telr's flat answers. */
function xmlText(xml: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`, 'i').exec(xml);
  return match?.[1] === undefined ? undefined : unescapeXml(match[1].trim());
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
