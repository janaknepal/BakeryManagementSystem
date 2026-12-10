import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError } from './errors';

interface PgLikeError {
  code?: string;
  constraint?: string;
  constraint_name?: string;
  message?: string;
  cause?: unknown;
}

/** Postgres errors may be wrapped by drizzle (DrizzleQueryError.cause). */
function findPgError(err: unknown): PgLikeError | undefined {
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
    const e = cur as PgLikeError;
    if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e;
    cur = e.cause;
  }
  return undefined;
}

/** Maps every error to a consistent JSON shape and never leaks internals for 500s. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    const { status, body } = this.toResponse(exception);
    if (status >= 500) this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    void reply.status(status).send(body);
  }

  private toResponse(exception: unknown): { status: number; body: unknown } {
    if (exception instanceof AppError) {
      return {
        status: exception.status,
        body: { error: { code: exception.code, message: exception.message, details: exception.details } },
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const res = exception.getResponse();
      const message = typeof res === 'string' ? res : ((res as { message?: string }).message ?? exception.message);
      return { status, body: { error: { code: status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR', message } } };
    }
    const pg = findPgError(exception);
    if (pg?.code) {
      const constraint = pg.constraint ?? pg.constraint_name;
      switch (pg.code) {
        case '23505':
          return { status: 409, body: { error: { code: 'DUPLICATE', message: 'A record with these details already exists.', details: { constraint } } } };
        case '23503':
          return { status: 409, body: { error: { code: 'REFERENCE_ERROR', message: 'A referenced record does not exist or is still in use.', details: { constraint } } } };
        case '23514':
          return { status: 409, body: { error: { code: 'CONSTRAINT_VIOLATION', message: 'The change breaks a data rule.', details: { constraint } } } };
        case '22003':
          return { status: 400, body: { error: { code: 'VALUE_OUT_OF_RANGE', message: 'A quantity or amount is too large.' } } };
        case '22P02':
          return { status: 400, body: { error: { code: 'BAD_REQUEST', message: 'Malformed value in request.' } } };
        case '40001':
        case '40P01':
          return { status: 409, body: { error: { code: 'RETRY', message: 'The record was busy. Please try again.' } } };
        case 'P0001':
          if (pg.message?.includes('BMS_IMMUTABLE')) {
            return { status: 409, body: { error: { code: 'IMMUTABLE_RECORD', message: pg.message.replace('BMS_IMMUTABLE: ', '') } } };
          }
      }
    }
    return { status: 500, body: { error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } } };
  }
}
