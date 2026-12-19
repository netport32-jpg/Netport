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
      const message = he.status === 413 ? 'Request body is too large' : he.type === 'entity.parse.failed' ? 'Malformed request body' : 'Invalid request body';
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
    return { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, error: 'INTERNAL_ERROR', message: unexpectedMessage(exception) };
  }
}
