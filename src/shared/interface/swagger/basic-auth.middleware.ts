import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ErrorCode } from '../errors/api-error.js';

const sha256 = (value: string): Buffer =>
  createHash('sha256').update(value).digest();

/**
 * HTTP basic auth for the docs pages. Both sides are hashed first, so the timing-safe
 * comparison always gets equal-length inputs and takes the same time for every wrong guess.
 */
export function basicAuth(credentials: { user: string; password: string }) {
  const expected = sha256(`${credentials.user}:${credentials.password}`);

  return (req: Request, res: Response, next: NextFunction): void => {
    const [scheme, encoded] = (req.headers.authorization ?? '').split(' ');
    const given =
      scheme === 'Basic' && encoded
        ? Buffer.from(encoded, 'base64').toString('utf8')
        : '';
    if (timingSafeEqual(sha256(given), expected)) {
      next();
      return;
    }
    res.setHeader(
      'WWW-Authenticate',
      'Basic realm="Payment Service API docs", charset="UTF-8"',
    );
    res.status(401).json({
      error: {
        code: ErrorCode.Unauthorized,
        message: 'The API docs need a username and password',
      },
      correlationId: req.id,
    });
  };
}
