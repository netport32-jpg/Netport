import { Controller, Get, Param, ParseUUIDPipe, Query, Res, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { Audit, CurrentStaff, CurrentSubscriber, Principals, RequirePermissions } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal, SubscriberPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { UsageService } from './usage.service';

const sessionsQuery = zPageQuery
  .extend({ from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional() })
  .strict();
const chartQuery = z.object({ granularity: z.enum(['day', 'week', 'month']).default('day') }).strict();
const statementQuery = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    format: z.enum(['csv', 'pdf']).default('pdf'),
  })
  .strict();

type SessionsQuery = z.infer<typeof sessionsQuery>;
type StatementQuery = z.infer<typeof statementQuery>;

const dates = (q: { from?: string; to?: string }) => ({ from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined });

async function sendStatement(svc: UsageService, tenantId: string, customerId: string, account: string, q: StatementQuery, res: Response) {
  const from = new Date(q.from);
  const to = new Date(q.to);
  const name = `statement-${account}-${q.from.slice(0, 10)}-${q.to.slice(0, 10)}`;
  res.setHeader('Cache-Control', 'private, no-store');
  if (q.format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
    return svc.statementCsv(tenantId, customerId, from, to);
  }
  const pdf = await svc.statementPdf(tenantId, customerId, from, to);
  return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="${name}.pdf"`, length: pdf.length });
}

/** The subscriber's own sessions, usage, statements and receipts (§20). Never anyone else's. */
@Principals('subscriber')
@Controller('me')
export class MyUsageController {
  constructor(private readonly usage: UsageService) {}

  @Get('sessions')
  sessions(@CurrentSubscriber() sub: SubscriberPrincipal, @Query(zBody(sessionsQuery)) q: SessionsQuery) {
    return this.usage.sessions(sub.tenantId, sub.id, { ...q, ...dates(q) });
  }

  @Get('sessions/live')
  live(@CurrentSubscriber() sub: SubscriberPrincipal) {
    return this.usage.live(sub.tenantId, sub.id);
  }

  @Get('usage')
  chart(@CurrentSubscriber() sub: SubscriberPrincipal, @Query(zBody(chartQuery)) q: z.infer<typeof chartQuery>) {
    return this.usage.chart(sub.tenantId, sub.id, q.granularity);
  }

  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Get('statement')
  statement(@CurrentSubscriber() sub: SubscriberPrincipal, @Query(zBody(statementQuery)) q: StatementQuery, @Res({ passthrough: true }) res: Response) {
    return sendStatement(this.usage, sub.tenantId, sub.id, sub.accountNumber, q, res);
  }

  @Get('payments/:id/receipt.pdf')
  async receipt(@CurrentSubscriber() sub: SubscriberPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    const pdf = await this.usage.receiptPdf(sub.tenantId, id, sub.id);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `inline; filename="receipt-${id.slice(0, 8)}.pdf"`, length: pdf.length });
  }
}

/** Staff view of the same data in the customer profile (§23). */
@Controller()
export class CustomerUsageController {
  constructor(private readonly usage: UsageService) {}

  @RequirePermissions('customers.search')
  @Get('customers/:id/usage/sessions')
  sessions(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Query(zBody(sessionsQuery)) q: SessionsQuery) {
    return this.usage.sessions(s.tenantId, id, { ...q, ...dates(q) });
  }

  @RequirePermissions('customers.search')
  @Get('customers/:id/usage')
  chart(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Query(zBody(chartQuery)) q: z.infer<typeof chartQuery>) {
    return this.usage.chart(s.tenantId, id, q.granularity);
  }

  @RequirePermissions('customers.search')
  @Audit('customer.statement_export', 'customer')
  @Get('customers/:id/statement')
  statement(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Query(zBody(statementQuery)) q: StatementQuery, @Res({ passthrough: true }) res: Response) {
    return sendStatement(this.usage, s.tenantId, id, id.slice(0, 8), q, res);
  }

  @RequirePermissions('payments.view')
  @Get('payments/:id/receipt.pdf')
  async receipt(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    const pdf = await this.usage.receiptPdf(s.tenantId, id);
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `inline; filename="receipt-${id.slice(0, 8)}.pdf"`, length: pdf.length });
  }
}
