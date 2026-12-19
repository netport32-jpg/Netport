import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { als } from './context';

const VALID_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Assigns a request id (honouring a well-formed inbound X-Request-Id) and opens the async context. */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const inbound = req.header('x-request-id');
  const id = inbound && VALID_ID.test(inbound) ? inbound : randomUUID();
  (req as Request & { id: string }).id = id;
  res.setHeader('X-Request-Id', id);
  als.run({ requestId: id, ip: req.ip, userAgent: req.header('user-agent') ?? undefined, origin: req.header('origin') ?? undefined }, () => next());
}
