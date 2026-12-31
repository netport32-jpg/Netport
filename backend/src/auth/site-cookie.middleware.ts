import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { TenantResolver } from '../tenancy/tenant-resolver.service';
import { selectSessionCookie } from './session.cookie';

/** Runs before the rate limits and guards, so they all see the session of the address asking. */
@Injectable()
export class SiteCookieMiddleware implements NestMiddleware {
  constructor(private readonly tenants: TenantResolver) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const site = await this.tenants.slugOfOrigin(req.header('origin'));
    selectSessionCookie(req, res, site?.slug);
    next();
  }
}
