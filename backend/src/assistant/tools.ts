import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { decryptSecret } from '../common/crypto';
import { AppError } from '../common/errors';
import type { SubscriberPrincipal } from '../common/principal';
import { env } from '../config/env';
import { DatabaseService, type Tx } from '../database/database.service';
import {
  assistantConversations,
  assistantMessages,
  customers,
  nasDevices,
  payments,
  radiusSessions,
  serviceAccounts,
  tenants,
  tickets,
  type AssistantChannel,
} from '../database/schema';
import { CustomersService } from '../customers/customers.service';
import { IncidentsService } from '../incidents/incidents.service';
import { JobsService } from '../jobs/jobs.service';
import { MessagingService } from '../messaging/messaging.service';
import { PaymentRoutingService } from '../payments/payment-routing.service';
import { PaymentsService } from '../payments/payments.service';
import { ispName } from '../tenancy/isp-name';
import { tenantUrl } from '../tenancy/portal-url';
import { TicketsService } from '../tickets/tickets.service';
import { fmtDateTime, fmtKes, maskPhone } from '../usage/documents';
import { UsageService } from '../usage/usage.service';
import { KnowledgeService } from './knowledge.service';

/** Everything a tool may act on: one tenant, one conversation, one verified subscriber at most. */
export interface ToolContext {
  tenantId: string;
  conversationId: string;
  channel: AssistantChannel;
  waPhone: string | null;
  customerId: string | null;
  /** Set by handoff_to_human or a guard; the loop finishes the reply, then a person takes over. */
  handoff: string | null;
  /** Successful calls in this turn; earlier turns are counted from the transcript. */
  done: { tool: string; summary: string }[];
  /** Set by show_options: the reply goes out with these as tap-able buttons (a numbered list where buttons can't be sent). */
  choices?: { id: string; title: string }[];
}

export interface ToolOutcome {
  /** JSON for the model. Never contains secrets; phone numbers are masked. */
  result: Record<string, unknown>;
  isError: boolean;
  /** One line for the inbox ("Sent payment prompt for KES 2,500"). */
  summary: string;
}

const OTP_TTL_MS = 10 * 60_000;
const OTP_RESEND_MS = 2 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
/** Two failed identity attempts hand the chat to a person (§9.3). */
const MAX_FAILED_IDENTITY = 2;
const MAX_STK_PER_CONVERSATION = 3;
/** Codes one chat may trigger, so it can't be used to text strangers at the ISP's cost. */
const MAX_CODES_PER_CONVERSATION = 3;
const CODE_SENT = 'Code sent';

const TICKET_CATEGORIES = ['outage', 'slow_internet', 'router', 'payment_issue', 'billing', 'relocation', 'general'] as const;
const HANDOFF_REASONS = ['customer_request', 'angry', 'refund_or_compensation', 'legal_or_regulator', 'threat', 'cannot_resolve', 'other'] as const;

/** Inputs, validated again server-side (strict tool use guarantees shape, not intent). */
const INPUTS = {
  identify_customer: z.object({ account_number: z.string().trim().max(40).nullable(), code: z.string().trim().max(12).nullable() }).strict(),
  get_account_status: z.object({}).strict(),
  check_area_incidents: z.object({}).strict(),
  run_diagnostics: z.object({}).strict(),
  send_payment_prompt: z.object({ amount: z.number().int().min(1).max(1_000_000).nullable() }).strict(),
  send_receipt: z.object({}).strict(),
  send_login_details: z.object({}).strict(),
  create_ticket: z
    .object({ category: z.enum(TICKET_CATEGORIES), summary: z.string().trim().min(3).max(160), details: z.string().trim().max(2000) })
    .strict(),
  request_technician: z.object({ ticket_id: z.uuid() }).strict(),
  handoff_to_human: z.object({ reason: z.enum(HANDOFF_REASONS), note: z.string().trim().max(500) }).strict(),
  search_knowledge: z.object({ query: z.string().trim().min(2).max(300) }).strict(),
  report_payment_problem: z
    .object({
      mpesa_code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8,12}$/, 'An M-Pesa code is 10 letters and numbers').nullable(),
      amount: z.number().int().min(1).max(1_000_000).nullable(),
      details: z.string().trim().max(500),
    })
    .strict(),
  show_options: z
    .object({ options: z.array(z.string().trim().min(1).max(24)).min(2).max(10) })
    .strict(),
} as const;

export type ToolName = keyof typeof INPUTS;
export const TOOL_NAMES = Object.keys(INPUTS) as ToolName[];

const NO_INPUT = { type: 'object', properties: {}, required: [], additionalProperties: false } as const;
const nullableString = (description: string) => ({ type: ['string', 'null'], description });

/**
 * Tool definitions sent to the model, in a fixed order (the tools block is part of the
 * cached prefix: reordering or editing it invalidates the cache for every conversation).
 */
export const TOOL_DEFINITIONS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'identify_customer',
    description:
      "Verify who the customer is before any account data is read. In the app the customer is already signed in. On WhatsApp the sender's number is matched to the account first; call with both fields null to try that. If it doesn't match, ask for their account number and call with account_number: we text a 6-digit code to the phone on that account. Then call with account_number and the code they read back.",
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        account_number: nullableString('Account number the customer gave, or null.'),
        code: nullableString('6-digit code the customer received by SMS, or null.'),
      },
      required: ['account_number', 'code'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_account_status',
    description: 'Package, price, expiry, amount due, credit, whether they are online now, and when and why the line last dropped. Read-only. Requires a verified customer.',
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: 'check_area_incidents',
    description: 'Known outages affecting this customer, with what we know and the estimated fix time. Read-only. Requires a verified customer.',
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: 'run_diagnostics',
    description:
      "Checks the customer's line: account state, live session, last disconnect reason, the router their area connects through, their home router if we manage it, and any outage. Returns a verdict. Read-only. Requires a verified customer.",
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: 'send_payment_prompt',
    description:
      "Sends an M-Pesa payment prompt (STK push) to the phone on the customer's account. Only when the customer asks to pay or renew. amount null = what they owe, or their package price to renew. Never more than the package price or the amount owed.",
    strict: true,
    input_schema: {
      type: 'object',
      properties: { amount: { type: ['integer', 'null'], description: 'KES, or null for the default.' } },
      required: ['amount'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_receipt',
    description: "Texts the customer's latest payment receipt to the phone on their account. Requires a verified customer.",
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: 'send_login_details',
    description: "Texts the customer's internet login (username and password) to the phone on their account, never into this chat. Requires a verified customer.",
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: 'create_ticket',
    description: 'Opens a support ticket for the verified customer; our diagnostics are attached automatically. Returns the ticket reference to give the customer.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: [...TICKET_CATEGORIES] },
        summary: { type: 'string', description: 'One line, e.g. "No internet since 2pm, router lights on".' },
        details: { type: 'string', description: 'What the customer said and what they already tried.' },
      },
      required: ['category', 'summary', 'details'],
      additionalProperties: false,
    },
  },
  {
    name: 'request_technician',
    description:
      'Asks for a technician visit on a ticket you opened. Only after run_diagnostics found no area outage and no billing problem, and a router restart did not help.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { ticket_id: { type: 'string', description: 'The ticket_id create_ticket returned.' } },
      required: ['ticket_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'handoff_to_human',
    description:
      'Passes the conversation to a person on the support team. Use when the customer asks for a person, is angry or threatening, asks for a refund, credit or compensation, mentions a lawyer, court or regulator, or you could not solve it after two tries.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', enum: [...HANDOFF_REASONS] },
        note: { type: 'string', description: 'One or two lines for the person taking over.' },
      },
      required: ['reason', 'note'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_knowledge',
    description:
      'Searches what the ISP has taught you: packages and prices, coverage areas, opening hours, installation, payment methods, policies and how-tos. Use it for any general question about the ISP before answering. Returns up to four passages; answer only from them.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'The question in a few key words, in English (e.g. "price 10 Mbps package", "coverage Ruaka").' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_payment_problem',
    description:
      "For a verified customer who says they paid but it did not reflect, paid to the wrong account number, or was charged twice. Checks the payment by its M-Pesa code, re-asks M-Pesa about prompts still waiting, matches a payment that came in under a wrong account number, and otherwise files it for the team to confirm with a ticket. Ask for the M-Pesa code from their confirmation SMS first; call with mpesa_code null only if they cannot find it. Tell the customer exactly what the result says; never promise a refund or credit yourself.",
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        mpesa_code: nullableString('The code from the M-Pesa SMS, e.g. "SLK4H7XYZ1", or null if they cannot find it.'),
        amount: { type: ['integer', 'null'], description: 'KES they say they paid, or null.' },
        details: { type: 'string', description: 'What the customer said: when, which number they paid to, which account number they used.' },
      },
      required: ['mpesa_code', 'amount', 'details'],
      additionalProperties: false,
    },
  },
  {
    name: 'show_options',
    description:
      'Attaches 2 to 10 short choices to your next reply, shown as buttons the customer taps (a numbered list where buttons are not available). Use it when the customer has to pick one of a few clear answers: which problem they have, yes or no, which package, which account. Write your reply as the question; do not repeat the options in your text. Their tap comes back as the option text.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        options: { type: 'array', items: { type: 'string', description: 'At most 24 characters, e.g. "No internet", "Slow internet", "Pay my bill".' }, description: '2 to 10 choices, most likely first.' },
      },
      required: ['options'],
      additionalProperties: false,
    },
  },
];

const hashCode = (conversationId: string, code: string) => createHash('sha256').update(`${conversationId}:${code}`).digest('hex');
const ok = (result: Record<string, unknown>, summary: string): ToolOutcome => ({ result, isError: false, summary });
const fail = (error: string, message: string, summary: string): ToolOutcome => ({ result: { error, message }, isError: true, summary });

/**
 * The assistant's tools (§9.3). Each runs inside the tenant's RLS scope and acts only for
 * the verified subscriber in `ctx`; the model never supplies a customer id.
 */
@Injectable()
export class AssistantTools {
  private readonly logger = new Logger(AssistantTools.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly usage: UsageService,
    private readonly customers: CustomersService,
    private readonly incidents: IncidentsService,
    private readonly payments: PaymentsService,
    private readonly routing: PaymentRoutingService,
    private readonly ticketsSvc: TicketsService,
    private readonly jobs: JobsService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly knowledge: KnowledgeService,
  ) {}

  async run(ctx: ToolContext, name: string, rawInput: unknown): Promise<ToolOutcome> {
    const out = await this.dispatch(ctx, name, rawInput);
    if (!out.isError) ctx.done.push({ tool: name, summary: out.summary });
    return out;
  }

  private async dispatch(ctx: ToolContext, name: string, rawInput: unknown): Promise<ToolOutcome> {
    if (!(name in INPUTS)) return fail('UNKNOWN_TOOL', `There is no tool called ${name}.`, `Unknown tool ${name}`);
    const parsed = INPUTS[name as ToolName].safeParse(rawInput);
    if (!parsed.success) return fail('INVALID_INPUT', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), `${name}: invalid input`);
    const input = parsed.data as never;
    // Identity before data (§19.3 point 4): enforced here, not left to the prompt.
    if (name !== 'identify_customer' && name !== 'handoff_to_human' && name !== 'search_knowledge' && name !== 'show_options' && !ctx.customerId) {
      return fail('IDENTITY_REQUIRED', 'Verify the customer with identify_customer first.', `${name} refused: customer not verified`);
    }
    try {
      switch (name as ToolName) {
        case 'identify_customer':
          return await this.identify(ctx, input);
        case 'get_account_status':
          return await this.accountStatus(ctx);
        case 'check_area_incidents':
          return await this.areaIncidents(ctx);
        case 'run_diagnostics':
          return await this.diagnostics(ctx);
        case 'send_payment_prompt':
          return await this.paymentPrompt(ctx, input);
        case 'send_receipt':
          return await this.receipt(ctx);
        case 'send_login_details':
          return await this.loginDetails(ctx);
        case 'create_ticket':
          return await this.createTicket(ctx, input);
        case 'request_technician':
          return await this.technician(ctx, input);
        case 'handoff_to_human':
          return this.handoff(ctx, input);
        case 'search_knowledge':
          return await this.searchKnowledge(ctx, input);
        case 'report_payment_problem':
          return await this.paymentProblem(ctx, input);
        case 'show_options':
          return this.showOptions(ctx, input);
      }
    } catch (err) {
      if (err instanceof AppError) {
        const body = err.getResponse() as { error?: string; message?: string };
        return fail(body.error ?? 'FAILED', body.message ?? err.message, `${name} failed: ${body.message ?? err.message}`);
      }
      this.logger.error({ tenantId: ctx.tenantId, tool: name, err: (err as Error).message }, 'Assistant tool crashed');
      return fail('TOOL_FAILED', 'That did not work on our side. Apologise and offer a person.', `${name} failed`);
    }
  }

  // ---------------------------------------------------------------- identity

  private async identify(ctx: ToolContext, input: z.infer<(typeof INPUTS)['identify_customer']>): Promise<ToolOutcome> {
    if (ctx.customerId) return ok({ identified: true }, 'Already verified');
    return this.db.withTenant(ctx.tenantId, async (tx) => {
      const [conv] = await tx.select().from(assistantConversations).where(eq(assistantConversations.id, ctx.conversationId)).for('update');
      // 1) The WhatsApp number is on an account (phone numbers are unique per ISP).
      if (ctx.waPhone && !input.code) {
        const [c] = await tx
          .select({ id: customers.id, name: customers.fullName })
          .from(customers)
          .where(and(eq(customers.phone, ctx.waPhone), isNull(customers.deletedAt)));
        if (c && (!input.account_number || (await this.accountMatches(tx, c.id, input.account_number)))) {
          await this.setIdentity(tx, ctx, c.id, 'phone');
          return ok({ identified: true, method: 'whatsapp_number', first_name: c.name.split(' ')[0] }, 'Verified by WhatsApp number');
        }
      }
      if (!input.account_number) {
        return ok({ identified: false, next: 'Ask for their account number (it is on their receipts and in the app).' }, 'Number not on an account');
      }
      const [acct] = await tx
        .select({ id: customers.id, phone: customers.phone, name: customers.fullName })
        .from(customers)
        .where(and(eq(customers.accountNumber, input.account_number.toUpperCase()), isNull(customers.deletedAt)));
      // 2) A code they read back from the phone on that account.
      if (input.code) {
        const valid =
          !!acct &&
          conv.otpCustomerId === acct.id &&
          !!conv.otpHash &&
          !!conv.otpExpiresAt &&
          conv.otpExpiresAt > new Date() &&
          conv.otpAttempts < OTP_MAX_ATTEMPTS &&
          timingSafeEqual(Buffer.from(conv.otpHash, 'hex'), Buffer.from(hashCode(ctx.conversationId, input.code.replace(/\D/g, '')), 'hex'));
        if (valid) {
          await this.setIdentity(tx, ctx, acct.id, 'otp');
          return ok({ identified: true, method: 'sms_code', first_name: acct.name.split(' ')[0] }, 'Verified by SMS code');
        }
        await tx
          .update(assistantConversations)
          .set({ otpAttempts: sql`${assistantConversations.otpAttempts} + 1`, failedAttempts: sql`${assistantConversations.failedAttempts} + 1` })
          .where(eq(assistantConversations.id, ctx.conversationId));
        return this.failedIdentity(ctx, conv.failedAttempts + 1, 'That code is not right or has expired.');
      }
      // 3) Send a code. Same reply whether or not the account exists (no account enumeration).
      if (!acct) {
        await tx
          .update(assistantConversations)
          .set({ failedAttempts: sql`${assistantConversations.failedAttempts} + 1` })
          .where(eq(assistantConversations.id, ctx.conversationId));
        const r = this.failedIdentity(ctx, conv.failedAttempts + 1, 'If that account exists, a code was sent to the phone on it.');
        return r.isError ? r : ok({ identified: false, code_sent: true, message: 'If that account exists, we texted a 6-digit code to the phone on it. Ask them to read it back.' }, 'Code requested');
      }
      if (conv.otpCustomerId === acct.id && conv.otpExpiresAt && conv.otpExpiresAt.getTime() - OTP_TTL_MS + OTP_RESEND_MS > Date.now()) {
        return ok({ identified: false, code_sent: true, message: 'A code was sent a moment ago; ask them to check their SMS.' }, 'Code already sent');
      }
      if ((await this.countActions(ctx, 'identify_customer', { summary: CODE_SENT })) >= MAX_CODES_PER_CONVERSATION) {
        ctx.handoff ??= 'identity_failed';
        return fail('IDENTITY_FAILED', 'Too many codes were requested in this chat, so a person will take over. Tell the customer that kindly.', 'Too many codes requested: handed to a person');
      }
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await tx
        .update(assistantConversations)
        .set({ otpCustomerId: acct.id, otpHash: hashCode(ctx.conversationId, code), otpExpiresAt: new Date(Date.now() + OTP_TTL_MS), otpAttempts: 0 })
        .where(eq(assistantConversations.id, ctx.conversationId));
      const isp = await ispName(tx, ctx.tenantId);
      await this.messaging.sendAuthSms({
        tenantId: ctx.tenantId,
        to: acct.phone,
        message: `${isp}: your chat verification code is ${code}. It expires in 10 minutes. Never share it with anyone else.`,
        relatedType: 'assistant_conversation',
        relatedId: ctx.conversationId,
      });
      return ok({ identified: false, code_sent: true, message: 'If that account exists, we texted a 6-digit code to the phone on it. Ask them to read it back.' }, CODE_SENT);
    });
  }

  private async accountMatches(tx: Tx, customerId: string, accountNumber: string) {
    const [c] = await tx.select({ a: customers.accountNumber }).from(customers).where(eq(customers.id, customerId));
    return c?.a.toUpperCase() === accountNumber.toUpperCase();
  }

  private async setIdentity(tx: Tx, ctx: ToolContext, customerId: string, by: 'phone' | 'otp') {
    await tx
      .update(assistantConversations)
      .set({ customerId, identifiedBy: by, failedAttempts: 0, otpHash: null, otpExpiresAt: null, otpCustomerId: null })
      .where(eq(assistantConversations.id, ctx.conversationId));
    ctx.customerId = customerId;
  }

  private failedIdentity(ctx: ToolContext, failures: number, message: string): ToolOutcome {
    if (failures >= MAX_FAILED_IDENTITY) {
      ctx.handoff ??= 'identity_failed';
      return fail('IDENTITY_FAILED', `${message} Verification failed twice, so a person will take over. Tell the customer that kindly.`, 'Identity failed twice: handed to a person');
    }
    return ok({ identified: false, message }, 'Identity check failed');
  }

  // ---------------------------------------------------------------- read-only

  private async accountFacts(tx: Tx, ctx: ToolContext) {
    const customerId = ctx.customerId!;
    const [c] = await tx.select().from(customers).where(eq(customers.id, customerId));
    const sub = await this.customers.subscriptionFor(tx, customerId);
    const live = await this.usage.liveIn(tx, customerId);
    const last = await this.usage.lastEnded(tx, customerId);
    const expired = !!sub?.expiresAt && new Date(sub.expiresAt) < new Date();
    return { c, sub, live, last, expired };
  }

  private async accountStatus(ctx: ToolContext): Promise<ToolOutcome> {
    return this.db.withTenant(ctx.tenantId, async (tx) => {
      const { c, sub, live, last, expired } = await this.accountFacts(tx, ctx);
      const { account } = await this.routing.resolve(tx, ctx.tenantId, { customerId: ctx.customerId! });
      return ok(
        {
          name: c.fullName,
          account_number: c.accountNumber,
          account_status: c.status,
          package: sub ? { name: sub.plan.name, price_kes: sub.plan.price, speed_mbps: sub.plan.speedMbps } : null,
          subscription_status: sub?.status ?? 'none',
          expires_at: sub?.expiresAt ? fmtDateTime(sub.expiresAt) : null,
          expired,
          auto_renew: sub?.autoRenew ?? false,
          amount_due_kes: sub?.outstandingBalance ?? 0,
          credit_kes: sub?.creditBalance ?? 0,
          online_now: live.online,
          online_since: live.sessions[0] ? fmtDateTime(live.sessions[0].startedAt) : null,
          last_disconnect: last?.endedAt ? { at: fmtDateTime(last.endedAt), reason: last.disconnectReason } : null,
          can_send_payment_prompt: account?.collectionMode === 'stk_live',
          phone_on_file: maskPhone(c.phone),
          scheduled_package_change: sub?.scheduledChange ? { to: sub.scheduledChange.plan.name, from: fmtDateTime(sub.scheduledChange.effectiveAt) } : null,
        },
        `Account status: ${sub?.plan.name ?? 'no package'}${expired ? ' (expired)' : ''}, ${live.online ? 'online' : 'offline'}`,
      );
    });
  }

  private async areaIncidents(ctx: ToolContext): Promise<ToolOutcome> {
    const list = await this.incidents.forCustomer(ctx.tenantId, ctx.customerId!);
    return ok(
      {
        outages: list.map((i) => ({ reference: i.ref, status: i.status, what_we_know: i.message, since: fmtDateTime(i.startedAt), estimated_fix: i.eta ? fmtDateTime(i.eta) : null })),
        none: list.length === 0,
      },
      list.length ? `Outage ${list[0].ref} affects this customer` : 'No known outage in their area',
    );
  }

  private async diagnostics(ctx: ToolContext): Promise<ToolOutcome> {
    const outages = await this.incidents.forCustomer(ctx.tenantId, ctx.customerId!);
    return this.db.withTenant(ctx.tenantId, async (tx) => {
      const { c, sub, live, last, expired } = await this.accountFacts(tx, ctx);
      const [lastNas] = await tx
        .select({ name: nasDevices.name, heartbeat: nasDevices.lastHeartbeatAt, status: nasDevices.status })
        .from(radiusSessions)
        .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
        .where(eq(radiusSessions.customerId, ctx.customerId!))
        .orderBy(desc(radiusSessions.startedAt))
        .limit(1);
      const routerUp = lastNas ? !!lastNas.heartbeat && Date.now() - lastNas.heartbeat.getTime() < env.ROUTER_HEARTBEAT_STALE_SECONDS * 1000 : null;
      const [recent] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(radiusSessions)
        .where(and(eq(radiusSessions.customerId, ctx.customerId!), gte(radiusSessions.startedAt, sql`now() - interval '24 hours'`)));
      const verdict =
        c.status === 'suspended'
          ? 'account_suspended'
          : expired || sub?.status === 'expired'
            ? 'package_expired'
            : (sub?.outstandingBalance ?? 0) > 0 && !live.online
              ? 'payment_due'
              : outages.length
                ? 'area_outage'
                : routerUp === false
                  ? 'area_router_offline'
                  : live.online
                    ? 'online'
                    : 'line_offline';
      const advice: Record<string, string> = {
        account_suspended: 'The account is suspended. Do not promise to restore it; hand off to a person.',
        package_expired: 'The package has ended. Offer to renew with send_payment_prompt if they want.',
        payment_due: 'There is an unpaid amount. Offer a payment prompt if they want.',
        area_outage: 'A known outage covers them. Share what we know and the estimated fix; no ticket is needed.',
        area_router_offline: 'Our router for their area is not reporting. Open a ticket (category outage); a technician is not needed per customer.',
        online: 'Their connection is up on our side. Ask what exactly fails (one device? slow?) and suggest restarting their router; if still bad, open a ticket.',
        line_offline: 'Our side looks fine but their line is not connected. Ask them to unplug the router for 10 seconds and plug it back, wait 2 minutes, then run diagnostics again. If still offline, open a ticket and request a technician.',
      };
      return ok(
        {
          verdict,
          advice: advice[verdict],
          online_now: live.online,
          sessions_last_24h: recent.n,
          last_disconnect: last?.endedAt ? { at: fmtDateTime(last.endedAt), reason: last.disconnectReason } : null,
          area_router: lastNas ? { name: lastNas.name, reporting: routerUp } : null,
          outages: outages.map((o) => ({ reference: o.ref, what_we_know: o.message, estimated_fix: o.eta ? fmtDateTime(o.eta) : null })),
        },
        `Diagnostics: ${verdict.replace(/_/g, ' ')}`,
      );
    });
  }

  // ---------------------------------------------------------------- actions

  private subscriber(ctx: ToolContext, c: { id: string; fullName: string; accountNumber: string }): SubscriberPrincipal {
    return {
      type: 'subscriber',
      id: c.id,
      sessionId: `assistant:${ctx.conversationId}`,
      tenantId: ctx.tenantId,
      name: c.fullName,
      accountNumber: c.accountNumber,
      mustChangePassword: false,
      tenantStatus: 'active',
    };
  }

  private async countActions(ctx: ToolContext, tool: string, o: { sinceMs?: number; summary?: string } = {}): Promise<number> {
    const now = ctx.done.filter((d) => d.tool === tool && (!o.summary || d.summary === o.summary)).length;
    const [r] = await this.db.withTenant(ctx.tenantId, (tx) =>
      tx
        .select({ n: sql<number>`count(*)::int` })
        .from(assistantMessages)
        .where(
          and(
            eq(assistantMessages.conversationId, ctx.conversationId),
            sql`${assistantMessages.actions} @> ${JSON.stringify([{ tool, ok: true, ...(o.summary ? { summary: o.summary } : {}) }])}::jsonb`,
            o.sinceMs ? gte(assistantMessages.createdAt, new Date(Date.now() - o.sinceMs)) : undefined,
          ),
        ),
    );
    return r.n + now;
  }

  private async paymentPrompt(ctx: ToolContext, input: { amount: number | null }): Promise<ToolOutcome> {
    if ((await this.countActions(ctx, 'send_payment_prompt')) >= MAX_STK_PER_CONVERSATION) {
      return fail('LIMIT_REACHED', 'Several payment prompts were already sent in this chat. Suggest paying from the app (Plans & pay), or offer a person.', 'Payment prompt refused: limit');
    }
    const plan = await this.db.withTenant(ctx.tenantId, async (tx) => {
      const [c] = await tx.select().from(customers).where(eq(customers.id, ctx.customerId!));
      const sub = await this.customers.subscriptionFor(tx, ctx.customerId!);
      return { c, sub };
    });
    const { c, sub } = plan;
    const due = sub?.outstandingBalance ?? 0;
    const price = sub?.plan.price ?? 0;
    const ceiling = Math.max(due, price);
    if (ceiling <= 0) return fail('NOTHING_TO_PAY', 'There is no package price or amount due to pay for.', 'Payment prompt refused: nothing due');
    const amount = input.amount ?? (due > 0 ? due : price);
    if (amount > ceiling) return fail('AMOUNT_TOO_HIGH', `The most I can request is ${fmtKes(ceiling)}.`, `Payment prompt refused: ${fmtKes(amount)} above limit`);
    // Renewal of the current package goes through its plan (invoice + access on payment); anything else is a top-up.
    const usePlan = !!sub && amount === price && due === 0;
    const payment = await this.payments.initiate(this.subscriber(ctx, c), {
      idempotencyKey: `assistant:${ctx.conversationId}:${Math.floor(Date.now() / 300_000)}:${amount}`,
      ...(usePlan ? { planId: sub.plan.id } : { amount }),
      phone: c.phone,
    });
    return ok(
      { sent: true, amount_kes: payment.amount, to_phone: maskPhone(c.phone), status: payment.status, tell_customer: 'Ask them to enter their M-Pesa PIN on the prompt. Service updates automatically once paid.' },
      `Sent payment prompt for ${fmtKes(payment.amount)}`,
    );
  }

  private async receipt(ctx: ToolContext): Promise<ToolOutcome> {
    return this.db.withTenant(ctx.tenantId, async (tx) => {
      const [c] = await tx.select().from(customers).where(eq(customers.id, ctx.customerId!));
      const [p] = await tx
        .select()
        .from(payments)
        .where(and(eq(payments.customerId, c.id), eq(payments.status, 'success')))
        .orderBy(desc(sql`coalesce(${payments.paidAt}, ${payments.createdAt})`))
        .limit(1);
      if (!p) return fail('NO_PAYMENTS', 'There are no payments on this account yet.', 'No payment to send a receipt for');
      const [t] = await tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, ctx.tenantId));
      const isp = await ispName(tx, ctx.tenantId);
      const amount = p.amountReceived ?? p.amount;
      const code = p.providerReceipt ?? p.id.slice(0, 8).toUpperCase();
      await this.messaging.queueSms(
        c.phone,
        `${isp}: receipt for ${fmtKes(amount)} paid ${fmtDateTime(p.paidAt ?? p.createdAt)}, code ${code}. PDF: ${tenantUrl(t.slug, '/app/payments')}`,
        { jobId: `assistant-receipt:${p.id}:${new Date().toISOString().slice(0, 13)}`, tenantId: ctx.tenantId, messageClass: 'lifecycle', relatedType: 'payment', relatedId: p.id },
      );
      return ok({ sent: true, amount_kes: amount, paid_at: fmtDateTime(p.paidAt ?? p.createdAt), to_phone: maskPhone(c.phone) }, `Texted receipt for ${fmtKes(amount)}`);
    });
  }

  private async loginDetails(ctx: ToolContext): Promise<ToolOutcome> {
    if ((await this.countActions(ctx, 'send_login_details', { sinceMs: 3_600_000 })) >= 1) {
      return fail('LIMIT_REACHED', 'The login details were already texted in the last hour. Ask them to check their SMS.', 'Login details refused: sent recently');
    }
    return this.db.withTenant(ctx.tenantId, async (tx) => {
      const [c] = await tx.select().from(customers).where(eq(customers.id, ctx.customerId!));
      const [a] = await tx.select().from(serviceAccounts).where(eq(serviceAccounts.customerId, c.id)).orderBy(desc(serviceAccounts.createdAt)).limit(1);
      if (!a?.passwordEnc) return fail('NO_LOGIN', 'We have no stored login for this account; a person must help.', 'No stored login to send');
      const isp = await ispName(tx, ctx.tenantId);
      const r = await this.messaging.sendAuthSms({
        tenantId: ctx.tenantId,
        to: c.phone,
        message: `${isp}: your internet login. Username: ${a.username} Password: ${decryptSecret(a.passwordEnc, ctx.tenantId)}. Keep it private.`,
        relatedType: 'customer',
        relatedId: c.id,
      });
      if (!r.sent) return fail('SMS_FAILED', 'The SMS could not be sent right now. Offer a person.', 'Login SMS failed');
      await this.audit.record({ tenantId: ctx.tenantId, action: 'credentials.sent_by_assistant', targetType: 'service_account', targetId: a.id, metadata: { customerId: c.id, conversationId: ctx.conversationId } });
      return ok({ sent: true, to_phone: maskPhone(c.phone) }, 'Texted login details to the phone on file');
    });
  }

  private async createTicket(ctx: ToolContext, input: z.infer<(typeof INPUTS)['create_ticket']>): Promise<ToolOutcome> {
    const diag = await this.diagnostics(ctx);
    const body = [input.details, '', '— Diagnostics at the time (support assistant) —', JSON.stringify(diag.result, null, 1)].join('\n');
    const t = await this.ticketsSvc.createFromAssistant(ctx.tenantId, ctx.customerId!, { categorySlug: input.category, subject: input.summary, description: body });
    const ref = ticketRef(t.id);
    return ok(
      { ticket_id: t.id, reference: ref, category: t.categoryName, respond_by: t.slaDueAt ? fmtDateTime(t.slaDueAt) : null, joined_outage: !!t.incidentId },
      `Opened ticket ${ref}: ${input.summary}`,
    );
  }

  private async technician(ctx: ToolContext, input: { ticket_id: string }): Promise<ToolOutcome> {
    const [t] = await this.db.withTenant(ctx.tenantId, (tx) =>
      tx.select().from(tickets).where(and(eq(tickets.id, input.ticket_id), eq(tickets.customerId, ctx.customerId!))),
    );
    if (!t) return fail('TICKET_NOT_FOUND', 'No such ticket for this customer. Open one with create_ticket first.', 'Technician refused: unknown ticket');
    // Server-side gate (§9.3): never for an area outage or a billing problem.
    const diag = await this.diagnostics(ctx);
    const verdict = diag.result.verdict as string;
    if (!['line_offline', 'online'].includes(verdict)) {
      return fail('NOT_A_FIELD_FAULT', `Diagnostics say "${verdict.replace(/_/g, ' ')}", which a home visit will not fix. Follow the diagnostics advice instead.`, `Technician refused: ${verdict}`);
    }
    const job = await this.jobs.fromAssistant(ctx.tenantId, { ticketId: t.id, customerId: ctx.customerId!, title: `Repair: ${t.subject}`, description: t.description });
    return ok(
      { job_reference: job.ref, technician_first_name: job.technician?.split(' ')[0] ?? null, tell_customer: job.technician ? 'The technician will call before coming.' : 'A technician will be assigned and will call before coming.' },
      `Requested technician ${job.ref}${job.technician ? ` (${job.technician})` : ''}`,
    );
  }

  /**
   * "I paid but it didn't reflect": the most common complaint an ISP gets. Resolve what can be
   * resolved now (a prompt M-Pesa never reported, a payment under a wrong account number), and file
   * the rest for staff with a high-priority ticket. The customer is texted when it is credited
   * (the payment ledger does that), so nobody has to remember to follow up.
   */
  private async paymentProblem(ctx: ToolContext, input: z.infer<(typeof INPUTS)['report_payment_problem']>): Promise<ToolOutcome> {
    if ((await this.countActions(ctx, 'report_payment_problem')) >= 3) {
      return fail('LIMIT_REACHED', 'This was already checked several times in this chat. Hand the chat to a person.', 'Payment check refused: limit');
    }
    const ticket = async (subject: string, why: string) => {
      const t = await this.ticketsSvc.createFromAssistant(ctx.tenantId, ctx.customerId!, {
        categorySlug: 'payment_issue',
        subject,
        description: [input.details, '', `M-Pesa code: ${input.mpesa_code ?? 'not given'}`, `Amount: ${input.amount != null ? fmtKes(input.amount) : 'not given'}`, `Assistant check: ${why}`].join('\n'),
      });
      return { ticket_id: t.id, reference: ticketRef(t.id), respond_by: t.slaDueAt ? fmtDateTime(t.slaDueAt) : null };
    };

    if (!input.mpesa_code) {
      // No code: re-ask M-Pesa about this customer's prompts from the last day that never got an answer.
      const waiting = await this.db.withTenant(ctx.tenantId, (tx) =>
        tx
          .select({ id: payments.id })
          .from(payments)
          .where(and(eq(payments.customerId, ctx.customerId!), sql`${payments.status} in ('pending', 'processing')`, gte(payments.createdAt, new Date(Date.now() - 86_400_000))))
          .limit(3),
      );
      for (const p of waiting) await this.payments.queryStk(ctx.tenantId, p.id, true).catch(() => 'pending');
      const [credited] = waiting.length
        ? await this.db.withTenant(ctx.tenantId, (tx) =>
            tx.select({ amount: payments.amountReceived }).from(payments).where(and(inArray(payments.id, waiting.map((w) => w.id)), eq(payments.status, 'success'))).limit(1),
          )
        : [];
      if (credited) return ok({ result: 'credited_now', amount_kes: credited.amount, tell_customer: 'M-Pesa has now confirmed it and the account is updated. Ask them to reconnect if the internet is still off.' }, `Payment confirmed on re-check (${fmtKes(credited.amount ?? 0)})`);
      return ok({ result: 'need_code', tell_customer: 'Ask for the M-Pesa code from their confirmation SMS (10 letters and numbers). If they truly cannot find it, open a ticket with create_ticket (category payment_issue).' }, 'Asked for the M-Pesa code');
    }

    const code = input.mpesa_code;
    // The provider's record of the code first; else this customer's own claim of it. What others typed is not looked at.
    const [p] = await this.db.withTenant(ctx.tenantId, (tx) =>
      tx
        .select()
        .from(payments)
        .where(and(eq(payments.tenantId, ctx.tenantId), or(eq(payments.providerReceipt, code), and(eq(payments.claimedReference, code), eq(payments.customerId, ctx.customerId!), ne(payments.status, 'duplicate')))))
        .orderBy(sql`${payments.providerReceipt} is null`, desc(payments.createdAt))
        .limit(1),
    );
    if (p && p.customerId === ctx.customerId) {
      if (p.status === 'success') {
        return ok({ result: 'already_credited', amount_kes: p.amountReceived ?? p.amount, credited_at: fmtDateTime(p.paidAt ?? p.createdAt), tell_customer: 'This payment is already on their account. If the internet is still off, run diagnostics.' }, `Payment ${code} already credited`);
      }
      if (p.status === 'pending' || p.status === 'processing') {
        await this.payments.queryStk(ctx.tenantId, p.id, true).catch(() => 'pending');
        const [now] = await this.db.withTenant(ctx.tenantId, (tx) => tx.select({ status: payments.status }).from(payments).where(eq(payments.id, p.id)));
        if (now?.status === 'success') return ok({ result: 'credited_now', amount_kes: p.amount, tell_customer: 'M-Pesa has now confirmed it and the account is updated.' }, `Payment ${code} confirmed on re-check`);
      }
      const t = await ticket(`Payment ${code} not yet credited`, `payment found with status ${p.status}`);
      return ok({ result: 'with_the_team', ...t, tell_customer: `The team is confirming it (reference ${t.reference}). They get an SMS the moment it is credited.` }, `Payment ${code} filed for the team (${t.reference})`);
    }
    if (p && !p.customerId) {
      // Came in under a wrong account number: attach it to this customer for staff to approve.
      await this.db.withTenant(ctx.tenantId, (tx) => tx.update(payments).set({ raw: { ...(p.raw ?? {}), claimedByCustomerId: ctx.customerId, claimVia: 'assistant' } }).where(eq(payments.id, p.id)));
      const t = await ticket(`Payment ${code} came in under a wrong account number`, 'unmatched payment found; matched to this customer for approval');
      return ok({ result: 'matched_for_approval', amount_kes: p.amountReceived ?? p.amount, ...t, tell_customer: `We found the payment and linked it to their account for the team to approve (reference ${t.reference}). They get an SMS when it is credited.` }, `Matched unmatched payment ${code} (${t.reference})`);
    }
    if (p) {
      // Recorded on someone else's account: never say whose. A person sorts it out.
      const t = await ticket(`Payment ${code} is recorded on another account`, 'code already used on a different customer');
      ctx.handoff = 'Payment code recorded on another account';
      return ok({ result: 'needs_a_person', ...t, tell_customer: `That code is already recorded on our side, so a person on the team will check it (reference ${t.reference}). Do not say whose account.` }, `Payment ${code} on another account: handed to a person`);
    }
    // Not seen at all yet: file a claim staff can approve against the M-Pesa statement.
    if (input.amount == null) return ok({ result: 'need_amount', tell_customer: 'Ask how much they paid, then check again.' }, 'Asked for the amount paid');
    const c = await this.db.withTenant(ctx.tenantId, async (tx) => (await tx.select().from(customers).where(eq(customers.id, ctx.customerId!)))[0]);
    await this.payments.claim(this.subscriber(ctx, c), { provider: 'mpesa', reference: code, amount: input.amount, note: `Reported to the support assistant: ${input.details.slice(0, 100)}` });
    const t = await ticket(`Payment ${code} not received`, 'no payment with this code yet; claim filed for approval');
    return ok({ result: 'claim_filed', ...t, tell_customer: `It is filed for the team to confirm against the M-Pesa statement (reference ${t.reference}). They get an SMS when it is credited. If the code was mistyped, ask them to check it.` }, `Filed payment claim ${code} (${t.reference})`);
  }

  /** General questions (prices, coverage, hours): no identity needed, nothing personal returned. */
  private async searchKnowledge(ctx: ToolContext, input: { query: string }): Promise<ToolOutcome> {
    const hits = await this.knowledge.search(ctx.tenantId, input.query);
    if (!hits.length) {
      return ok({ found: false, advice: 'Nothing on this. Do not guess: say you will check with a colleague, or hand off if they need an answer now.' }, `Knowledge: nothing for "${input.query}"`);
    }
    return ok({ found: true, passages: hits.map((h) => ({ from: h.title, text: h.content })) }, `Knowledge: ${hits.length} passages for "${input.query}"`);
  }

  private showOptions(ctx: ToolContext, input: { options: string[] }): ToolOutcome {
    const seen = new Set<string>();
    const options = input.options.filter((o) => !seen.has(o.toLowerCase()) && seen.add(o.toLowerCase()));
    if (options.length < 2) return fail('TOO_FEW_OPTIONS', 'Give at least 2 different options.', 'show_options: too few options');
    ctx.choices = options.map((title, i) => ({ id: `opt:${i}`, title }));
    return ok({ shown: true, tell_customer: 'Write the question only; the options are attached as buttons.' }, `Offered: ${options.join(' / ')}`);
  }

  private handoff(ctx: ToolContext, input: { reason: string; note: string }): ToolOutcome {
    ctx.handoff ??= input.reason;
    return ok({ handed_off: true, tell_customer: 'A person from the support team will reply here. Do not promise a time unless you know it.' }, `Handed to a person: ${input.reason.replace(/_/g, ' ')}${input.note ? ` (${input.note})` : ''}`);
  }
}

export const ticketRef = (id: string) => `T-${id.slice(0, 8).toUpperCase()}`;
