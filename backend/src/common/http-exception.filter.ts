import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { requestId } from './context';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
};

function pgError(err: unknown): { code: string; constraint?: string; message?: string } | null {
  if (err && typeof err === 'object' && 'code' in err && typeof (err).code === 'string') {
    const e = err as { code: string; constraint?: string; message?: string };
    if (/^[0-9A-Z]{5}$/.test(e.code)) return e;
  }
  const cause = (err as { cause?: unknown })?.cause;
  return cause ? pgError(cause) : null;
}

/**
 * The database is away, restarting, full or too slow, or two people changed the same records at once
 * and this one lost (40P01, 40001): nothing was saved. Say "try again", not "something broke".
 */
const UNAVAILABLE_PG = new Set(['57P01', '57P02', '57P03', '57014', '53300', '08000', '08001', '08003', '08006', '40P01', '40001']);
const UNAVAILABLE_TEXT = /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|Connection terminated|timeout exceeded when trying to connect|Query read timeout/;

export function isUnavailable(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== 'object' || depth > 4) return false;
  const e = err as { code?: unknown; message?: unknown; cause?: unknown };
  if (typeof e.code === 'string' && (UNAVAILABLE_PG.has(e.code) || UNAVAILABLE_TEXT.test(e.code))) return true;
  if (typeof e.message === 'string' && UNAVAILABLE_TEXT.test(e.message)) return true;
  return isUnavailable(e.cause, depth + 1);
}

function unexpectedMessage(exception: unknown): string {
  if (process.env.NODE_ENV !== 'test') return 'Something went wrong';
  if (exception instanceof Error && exception.message) return exception.message;
  const pg = pgError(exception);
  if (pg?.message) return pg.message;
  return 'Something went wrong';
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const body = this.toBody(exception);
    body.requestId = requestId();
    if (body.statusCode >= 500) {
      this.logger.error({ err: exception, requestId: body.requestId }, 'Unhandled error');
    }
    if (exception instanceof ThrottlerException) res.setHeader('Retry-After', '60');
    if (body.error === 'TEMPORARILY_UNAVAILABLE') res.setHeader('Retry-After', '5');
    res.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown): ErrorBody {
    if (exception instanceof ZodError) {
      return {
        statusCode: 400,
        error: 'VALIDATION_FAILED',
        message: 'Request validation failed',
        details: exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      };
    }
    if (exception instanceof ThrottlerException) {
      return { statusCode: 429, error: 'RATE_LIMITED', message: 'Too many requests. Please slow down.' };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const resp = exception.getResponse();
      if (typeof resp === 'object' && resp && 'error' in resp && 'message' in resp) {
        const r = resp as { error: unknown; message: unknown; details?: unknown };
        const message = Array.isArray(r.message) ? r.message.join('; ') : String(r.message);
        const code = typeof r.error === 'string' && /^[A-Z0-9_]+$/.test(r.error) ? r.error : STATUS_CODES[status];
        return { statusCode: status, error: code ?? 'ERROR', message, details: r.details };
      }
      return { statusCode: status, error: STATUS_CODES[status] ?? 'ERROR', message: exception.message };
    }
    // body-parser (http-errors): too large, malformed JSON, bad encoding — client errors, not 500s.
    const he = exception as { status?: unknown; expose?: unknown; type?: unknown };
    if (typeof he?.status === 'number' && he.status >= 400 && he.status < 500 && he.expose === true && typeof he.type === 'string') {
      const message = he.status === 413 ? 'This is too large to send. Choose a smaller file or a shorter period, and send it in parts.' : he.type === 'entity.parse.failed' ? 'Malformed request body' : 'Invalid request body';
      return { statusCode: he.status, error: STATUS_CODES[he.status] ?? 'BAD_REQUEST', message };
    }
    const pg = pgError(exception);
    if (pg?.code === '23505') {
      return { statusCode: 409, error: 'DUPLICATE', message: 'A record with these details already exists', details: { constraint: pg.constraint } };
    }
    if (pg?.code === '23503') {
      return { statusCode: 409, error: 'REFERENCE_CONFLICT', message: 'Referenced record is missing or still in use' };
    }
    if (pg?.code === '22P02') {
      return { statusCode: 400, error: 'INVALID_ID', message: 'Malformed identifier' };
    }
    // A NUL byte or broken UTF-8 in some text field.
    if (pg?.code === '22021' || pg?.code === '22P05') {
      return { statusCode: 400, error: 'INVALID_TEXT', message: 'The text contains a character we cannot store' };
    }
    if (exception instanceof Error && exception.message === 'No values to set') {
      return { statusCode: 400, error: 'NOTHING_TO_CHANGE', message: 'Send at least one field to change' };
    }
    if (isUnavailable(exception)) {
      return { statusCode: HttpStatus.SERVICE_UNAVAILABLE, error: 'TEMPORARILY_UNAVAILABLE', message: 'NetPort is busy for a moment. Please try again.' };
    }
    return { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, error: 'INTERNAL_ERROR', message: unexpectedMessage(exception) };
  }
}
