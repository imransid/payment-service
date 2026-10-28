import {
  applyDecorators,
  type CallHandler,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { catchError, from, mergeMap, type Observable, of } from 'rxjs';
import { IdempotencyStore } from '../../application/idempotency-store.js';
import { DomainError } from '../../domain/domain-error.js';
import { sha256Hex } from '../../infrastructure/crypto/hashing.js';
import '../auth/request-context.js';
import { ApiException, type ApiErrorBody } from '../errors/api-error.js';
import { toApiError } from '../filters/all-exceptions.filter.js';
import { canonicalJson } from './canonical-json.js';

export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
const SAFE_KEY = /^[A-Za-z0-9_.:-]{1,255}$/;

/**
 * Spec 8.4: the same Idempotency-Key with the same request returns the stored response;
 * with a different request it is refused with 422.
 *
 * Stored: successful responses, and 502 PROVIDER_UNAVAILABLE (the payment was created, so a
 * repeat must not create another one). Other errors (validation, conflicts, crashes) release the
 * key, because nothing happened and the client should be able to fix and retry.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly store: IdempotencyStore) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const key = req.headers[IDEMPOTENCY_KEY_HEADER];
    if (typeof key !== 'string' || !SAFE_KEY.test(key)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'IDEMPOTENCY_KEY_REQUIRED',
        'The Idempotency-Key header is required (1 to 255 letters, digits, "_", "-", ".", ":"; a UUID is ideal)',
      );
    }
    const clientAppId = req.clientApp?.id;
    if (!clientAppId)
      throw new Error(
        'IdempotencyInterceptor needs an authenticated client app',
      );

    const requestHash = sha256Hex(
      canonicalJson({
        method: req.method,
        path: req.path,
        body: req.body as unknown,
      }),
    );

    return from(this.store.begin(clientAppId, key, requestHash)).pipe(
      mergeMap((state) => {
        switch (state.kind) {
          case 'mismatch':
            throw new ApiException(
              HttpStatus.UNPROCESSABLE_ENTITY,
              'IDEMPOTENCY_KEY_REUSED',
              'This Idempotency-Key was already used for a different request',
            );
          case 'in_progress':
            throw new ApiException(
              HttpStatus.CONFLICT,
              'IDEMPOTENCY_REQUEST_IN_PROGRESS',
              'A request with this Idempotency-Key is still being processed. Retry in a moment.',
            );
          case 'replay':
            res.setHeader('idempotent-replayed', 'true');
            if (state.status >= 400) {
              const body = state.body as ApiErrorBody;
              throw new ApiException(
                state.status,
                body.code,
                body.message,
                body.details,
              );
            }
            res.status(state.status);
            return of(state.body);
          case 'new':
            return this.runAndStore(next, res, state.recordId);
        }
      }),
    );
  }

  private runAndStore(
    next: CallHandler,
    res: Response,
    recordId: string,
  ): Observable<unknown> {
    return next.handle().pipe(
      mergeMap(async (body: unknown) => {
        // Store plain JSON (Dates become strings), exactly what the client receives.
        await this.store.complete(
          recordId,
          res.statusCode,
          JSON.parse(JSON.stringify(body ?? null)) as unknown,
        );
        return body;
      }),
      catchError(async (error: unknown) => {
        const { status, error: body } = toApiError(error);
        const keep =
          error instanceof DomainError && error.code === 'PROVIDER_UNAVAILABLE';
        if (keep) {
          await this.store.complete(recordId, status, body);
        } else {
          await this.store.release(recordId);
        }
        throw error instanceof HttpException || error instanceof DomainError
          ? error
          : (error as Error);
      }),
    );
  }
}

/**
 * Makes a route idempotent: the interceptor, plus the required Idempotency-Key header in Swagger.
 * Use only on routes protected by @ClientAppAuth() (keys are stored per client app).
 */
export function Idempotent(): MethodDecorator {
  return applyDecorators(
    UseInterceptors(IdempotencyInterceptor),
    ApiHeader({
      name: 'Idempotency-Key',
      required: true,
      description:
        'A unique key per logical request (a UUID). Sending the same key and body again returns the first response; the same key with a different body is refused (422).',
      example: '6f9a4c1e-3b2d-4f8a-9c7e-1a2b3c4d5e6f',
    }),
  );
}
