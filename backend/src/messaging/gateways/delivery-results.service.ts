import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { decryptSecret } from '../../common/crypto';
import { DatabaseService } from '../../database/database.service';
import { messageDeliveryLogs, tenantSmsGateways } from '../../database/schema';
import { SmsGatewayClient } from './gateway.client';
import { dlrOutcome, firstValue, outcomeOf, type SmsLookups } from './gateway-spec';
import { PlatformSmsService } from './platform-sms.service';
import { presetByKey } from './presets';

const log = messageDeliveryLogs;
/** One account may be asked about 100 times a minute; the job runs every minute. */
const PER_ACCOUNT = 60;
const PER_RUN = 300;
const PARALLEL = 5;

/**
 * Whether an accepted SMS arrived, for providers that answer questions instead of reporting by
 * themselves: asked after about 2, 10 and 60 minutes, then never again. "Accepted, but not
 * delivered" is still charged by the provider, so nothing is given back.
 */
@Injectable()
export class DeliveryResultsService {
  private readonly logger = new Logger(DeliveryResultsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly client: SmsGatewayClient,
    private readonly platformSms: PlatformSmsService,
  ) {}

  async run(): Promise<{ asked: number; final: number }> {
    // The next question is written down before asking: a crash or a second worker never asks twice.
    const due = await this.db.asSystem((tx) =>
      tx
        .update(log)
        .set({
          checks: sql`${log.checks} + 1`,
          checkAt: sql`case ${log.checks}
            when 0 then greatest(${log.createdAt} + interval '10 minutes', now() + interval '5 minutes')
            when 1 then greatest(${log.createdAt} + interval '60 minutes', now() + interval '30 minutes') end`,
        })
        .where(
          and(
            sql`${log.id} in (select id from (
              select id, check_at, row_number() over (partition by coalesce(gateway_id, platform_gateway_id) order by check_at) as n
              from message_delivery_logs where check_at <= now()) d where d.n <= ${PER_ACCOUNT} order by d.check_at limit ${PER_RUN})`,
            sql`${log.checkAt} <= now()`,
          ),
        )
        .returning(),
    );
    if (!due.length) return { asked: 0, final: 0 };

    const ids = [...new Set(due.flatMap((m) => m.gatewayId ?? []))];
    const own = new Map((ids.length ? await this.db.asSystem((tx) => tx.select().from(tenantSmsGateways).where(inArray(tenantSmsGateways.id, ids))) : []).map((g) => [g.id, g]));
    let final = 0;
    const ask = async (m: (typeof due)[number]) => {
      const gw = m.gatewayId ? own.get(m.gatewayId) : null;
      let lookup: SmsLookups['status'];
      let answer: unknown;
      if (gw) {
        lookup = presetByKey(gw.provider)?.lookups?.status;
        if (!lookup) return this.stop(m.id);
        const secrets = gw.secretsEnc ? (JSON.parse(decryptSecret(gw.secretsEnc, gw.tenantId)) as Record<string, string>) : {};
        answer = await this.client.ask(lookup.request, { to: '', message: '', sender: null, ref: m.providerMessageId!, config: gw.config, secrets });
      } else if (m.platformGatewayId) {
        const r = await this.platformSms.ask(m.platformGatewayId, 'status', m.providerMessageId!);
        if (!r) return this.stop(m.id);
        lookup = r.lookup as SmsLookups['status'];
        answer = r.answer;
      } else return this.stop(m.id);
      const word = firstValue(answer, [lookup!.path]);
      if (!word) return;
      if (await this.save(m.id, outcomeOf(lookup, word), word)) final++;
    };
    for (let i = 0; i < due.length; i += PARALLEL) {
      await Promise.all(due.slice(i, i + PARALLEL).map((m) => ask(m).catch((err: Error) => this.logger.warn({ messageId: m.id, provider: m.provider, err: err.message }, 'Could not ask about an SMS'))));
    }
    return { asked: due.length, final };
  }

  /** The gateway was removed, or cannot be asked any more. */
  private async stop(id: string) {
    await this.db.asSystem((tx) => tx.update(log).set({ checkAt: null }).where(eq(log.id, id)));
  }

  private async save(id: string, outcome: 'delivered' | 'failed' | 'pending', word: string): Promise<boolean> {
    const done = outcome !== 'pending';
    await this.db.asSystem((tx) =>
      tx
        .update(log)
        .set({ dlrStatus: done ? outcome : word.slice(0, 30), dlrAt: new Date(), ...(done ? { checkAt: null } : {}) })
        .where(and(eq(log.id, id), notFinal)),
    );
    return done;
  }

  /** Delivery report for NetPort's own Africa's Talking account, which reports by itself. */
  async platformReport(payload: Record<string, unknown>): Promise<{ ok: true }> {
    const spec = presetByKey('africastalking')!.spec;
    const id = firstValue(payload, [spec.dlr!.id]);
    const status = firstValue(payload, [spec.dlr!.status]);
    if (!id || !status) return { ok: true };
    const outcome = dlrOutcome(spec, status);
    await this.db.asSystem((tx) =>
      tx
        .update(log)
        .set({ dlrStatus: outcome === 'pending' ? status.slice(0, 30) : outcome, dlrAt: new Date() })
        .where(and(eq(log.provider, 'africastalking'), isNull(log.gatewayId), eq(log.providerMessageId, id.slice(0, 120)), notFinal)),
    );
    return { ok: true };
  }
}

/** A late or repeated report never changes how it ended. */
const notFinal = or(isNull(log.dlrStatus), sql`${log.dlrStatus} not in ('delivered', 'failed')`);
