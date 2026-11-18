import { Writable } from 'node:stream';
import { pino } from 'pino';
import { buildPinoHttpOptions } from './pino-options.js';

// Builds a real pino logger with our options that writes into memory, so tests see the exact log output.
function createCapturingLogger() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  const { redact, formatters, hooks } = buildPinoHttpOptions({
    level: 'info',
    format: 'json',
  });
  const logger = pino({ redact, formatters, hooks }, destination);
  return { logger, output: () => lines.join('') };
}

describe('logger redaction', () => {
  it('redacts auth headers and keeps harmless ones', () => {
    const { logger, output } = createCapturingLogger();

    // Values are chosen so they never appear inside a header name.
    const secrets = [
      'VALUE-1-auth',
      'VALUE-2-kashier',
      'VALUE-3-client',
      'VALUE-4-admin',
    ];
    logger.info({
      req: {
        headers: {
          authorization: secrets[0],
          'api-key': secrets[1],
          'x-api-key': secrets[2],
          'x-admin-key': secrets[3],
          'user-agent': 'curl/8.7.1',
        },
      },
    });

    const log = output();
    for (const secret of secrets) {
      expect(log).not.toContain(secret);
    }
    expect(log).toContain('[REDACTED]');
    expect(log).toContain('curl/8.7.1');
  });

  it('redacts credential fields at the top level and up to two levels down', () => {
    const { logger, output } = createCapturingLogger();

    logger.info({ credentials: { merchantId: 'MID-1' } });
    logger.info({ gateway: { secretKey: 'sk-1' } });
    logger.info({ app: { webhook: { signingSecret: 'whsec-1' } } });

    const log = output();
    expect(log).not.toContain('MID-1');
    expect(log).not.toContain('sk-1');
    expect(log).not.toContain('whsec-1');
  });

  it('redacts credential names other gateways use (authkey, Remote API key, advice secret)', () => {
    const { logger, output } = createCapturingLogger();

    logger.info({ authkey: 'VALUE-auth-1' });
    logger.info({ request: { authKey: 'VALUE-auth-2' } });
    logger.info({ remote: { key: 'VALUE-remote-1' } });
    logger.info({ connection: { remoteKey: 'VALUE-remote-2' } });
    logger.info({ settings: { adviceSecret: 'VALUE-advice-1' } });

    const log = output();
    for (const secret of [
      'VALUE-auth-1',
      'VALUE-auth-2',
      'VALUE-remote-1',
      'VALUE-remote-2',
      'VALUE-advice-1',
    ]) {
      expect(log).not.toContain(secret);
    }
  });

  it('masks card numbers in messages and in fields', () => {
    const { logger, output } = createCapturingLogger();

    logger.info(
      { note: 'card 5123 4500 0000 0008' },
      'paid with 4111111111111111',
    );

    const log = output();
    expect(log).not.toContain('5123 4500 0000 0008');
    expect(log).not.toContain('4111111111111111');
    expect(log).toContain('[CARD ****0008]');
    expect(log).toContain('[CARD ****1111]');
  });
});
