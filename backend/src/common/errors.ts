import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Every error response has the shape:
 *   { statusCode, error, message, details?, requestId }
 * `error` is a stable machine-readable code (e.g. "PAYMENT_NOT_FOUND").
 */
export class AppError extends HttpException {
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super({ error: code, message, details }, status);
  }
}

export const badRequest = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(HttpStatus.BAD_REQUEST, code, message, details);
export const unauthorized = (message = 'Authentication required', code = 'UNAUTHORIZED') =>
  new AppError(HttpStatus.UNAUTHORIZED, code, message);
export const forbidden = (message = 'You do not have access to this resource', code = 'FORBIDDEN') =>
  new AppError(HttpStatus.FORBIDDEN, code, message);
export const notFound = (what = 'Resource', code = 'NOT_FOUND') =>
  new AppError(HttpStatus.NOT_FOUND, code, `${what} not found`);
export const conflict = (code: string, message: string, details?: Record<string, unknown>) => new AppError(HttpStatus.CONFLICT, code, message, details);
/** A single-use or time-limited link that can no longer be used. */
export const gone = (message: string, code = 'GONE') => new AppError(HttpStatus.GONE, code, message);
export const tooMany = (message: string, retryAfterSeconds?: number) =>
  new AppError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', message, retryAfterSeconds ? { retryAfterSeconds } : undefined);
export const unprocessable = (code: string, message: string, details?: Record<string, unknown>) =>
  new AppError(HttpStatus.UNPROCESSABLE_ENTITY, code, message, details);

/** Postgres unique violation (23505), also when wrapped by drizzle in `cause`. */
export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; cause?: unknown };
  return e.code === '23505' || isUniqueViolation(e.cause);
}
