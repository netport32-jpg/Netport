import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { z } from 'zod';
import { Public } from '../common/decorators';
import { zBody, zEmail } from '../common/zod.pipe';
import { AuditService } from '../audit/audit.service';
import { ApiKeyGuard, RequireScopes, type ApiRequest } from './api-key.guard';
import { V1Service } from './v1.service';

const zPage = { page: z.coerce.number().int().min(1).max(10_000).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) };
const zWhen = z.iso.datetime({ offset: true });
const customersQ = z.object({ ...zPage, search: z.string().trim().max(80).optional(), status: z.enum(['pending', 'active', 'suspended', 'expired']).optional(), updated_since: zWhen.optional() }).strict();
const paymentsQ = z.object({ ...zPage, status: z.string().max(30).optional(), customer_id: z.uuid().optional(), from: zWhen.optional(), to: zWhen.optional() }).strict();
const invoicesQ = z.object({ ...zPage, status: z.enum(['open', 'paid', 'void']).optional(), customer_id: z.uuid().optional() }).strict();
const ticketsQ = z.object({ ...zPage, status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(), customer_id: z.uuid().optional() }).strict();
const customerPatch = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    email: zEmail.nullable().optional(),
    address: z.string().trim().max(300).nullable().optional(),
    area: z.string().trim().max(120).nullable().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field');
const ticketBody = z
  .object({
    customer_id: z.string().trim().min(1).max(64),
    subject: z.string().trim().min(3).max(200),
    description: z.string().trim().min(1).max(4000),
    category: z.string().trim().max(60).optional(),
  })
  .strict();

/**
 * NetPort public API, version 1. Authenticated by API key (not a staff session); each key reads
 * and writes only its own ISP's data, limited to its scopes and 300 requests a minute.
 */
@Public()
@SkipThrottle()
@UseGuards(ApiKeyGuard)
@Controller('v1')
export class V1Controller {
  constructor(
    private readonly v1: V1Service,
    private readonly audit: AuditService,
  ) {}

  @Get('me')
  me(@Req() req: ApiRequest) {
    const k = req.apiKey!;
    return { isp: k.tenantName, key: k.name, scopes: [...k.scopes].sort() };
  }

  @RequireScopes('customers:read')
  @Get('customers')
  customers(@Query(zBody(customersQ)) q: z.infer<typeof customersQ>) {
    return this.v1.listCustomers(q);
  }

  @RequireScopes('customers:read')
  @Get('customers/:id')
  customer(@Param('id') id: string) {
    return this.v1.getCustomer(id);
  }

  @RequireScopes('customers:write')
  @Patch('customers/:id')
  async updateCustomer(@Req() req: ApiRequest, @Param('id') id: string, @Body(zBody(customerPatch)) b: z.infer<typeof customerPatch>) {
    const out = await this.v1.updateCustomer(id, b);
    await this.audit.record({ action: 'api.customer_update', targetType: 'customer', targetId: out.id, tenantId: req.apiKey!.tenantId, metadata: { apiKey: req.apiKey!.name, fields: Object.keys(b) } });
    return out;
  }

  @RequireScopes('plans:read')
  @Get('plans')
  plans() {
    return this.v1.listPlans();
  }

  @RequireScopes('payments:read')
  @Get('payments')
  payments(@Query(zBody(paymentsQ)) q: z.infer<typeof paymentsQ>) {
    return this.v1.listPayments(q);
  }

  @RequireScopes('invoices:read')
  @Get('invoices')
  invoices(@Query(zBody(invoicesQ)) q: z.infer<typeof invoicesQ>) {
    return this.v1.listInvoices(q);
  }

  @RequireScopes('tickets:read')
  @Get('tickets')
  tickets(@Query(zBody(ticketsQ)) q: z.infer<typeof ticketsQ>) {
    return this.v1.listTickets(q);
  }

  @RequireScopes('tickets:write')
  @Post('tickets')
  async createTicket(@Req() req: ApiRequest, @Body(zBody(ticketBody)) b: z.infer<typeof ticketBody>) {
    const t = await this.v1.createTicket(req.apiKey!.name, b);
    await this.audit.record({ action: 'api.ticket_create', targetType: 'ticket', targetId: t.id, tenantId: req.apiKey!.tenantId, metadata: { apiKey: req.apiKey!.name } });
    return t;
  }
}
