import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const CORRELATION_ID_HEADER = 'x-correlation-id';

// Letters, digits, dot, underscore and dash, at most 128 characters. Anything else
// (newlines, huge values) could fake log lines, so it is replaced with a fresh id.
const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Gives every request a correlation id before anything else runs (body parsing, guards, routing).
 * Reuses the caller's x-correlation-id when it is safe, so one id can follow a request across services.
 * The id goes on req.id (read by the logger and the error filter) and back in the response header.
 */
export function correlationIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const incoming = req.headers[CORRELATION_ID_HEADER];
  const id =
    typeof incoming === 'string' && SAFE_ID.test(incoming)
      ? incoming
      : randomUUID();
  req.id = id;
  res.setHeader(CORRELATION_ID_HEADER, id);
  next();
}
