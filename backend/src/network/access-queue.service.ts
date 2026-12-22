import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { accessCommands, serviceAccounts, type AccessAction } from '../database/schema';
import { encryptSecret } from '../common/crypto';
import { QUEUES, QueueService } from '../queues/queue.service';

export interface QueueCommandInput {
  tenantId: string;
  customerId: string | null;
  targetType: 'service_account' | 'router_cpe';
  targetId: string;
  action: AccessAction;
  /** Sensitive payload (encrypted at rest). */
  payload?: Record<string, unknown>;
  idempotencyKey: string;
  requestedByType: 'staff' | 'subscriber' | 'system';
  requestedById?: string | null;
}

/**
 * Persists router/NAS commands and enqueues them. Commands are idempotent by
 * (tenant, idempotencyKey); the access worker also drains any `queued` rows
 * periodically, so a lost enqueue never loses a command.
 */
@Injectable()
export class AccessQueueService {
  private readonly logger = new Logger(AccessQueueService.name);

  constructor(private readonly queue: QueueService) {}

  async queueCommand(tx: Tx, input: QueueCommandInput): Promise<string> {
    const inserted = await tx
      .insert(accessCommands)
      .values({
        tenantId: input.tenantId,
        customerId: input.customerId,
        targetType: input.targetType,
        targetId: input.targetId,
        action: input.action,
        payloadEnc: input.payload ? encryptSecret(JSON.stringify(input.payload), input.tenantId) : null,
        idempotencyKey: input.idempotencyKey,
        requestedByType: input.requestedByType,
        requestedById: input.requestedById ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: accessCommands.id });
    let id = inserted[0]?.id;
    if (!id) {
      const [existing] = await tx
        .select({ id: accessCommands.id })
        .from(accessCommands)
        .where(and(eq(accessCommands.tenantId, input.tenantId), eq(accessCommands.idempotencyKey, input.idempotencyKey)));
      id = existing.id;
    } else {
      // Small delay so the worker sees the committed row; retries cover slower commits.
      // If the queue is down the row still exists and `drain` sends it later: a payment being
      // credited in this transaction must not fail because Redis did.
      await this.queue
        .add(QUEUES.access, 'execute', { tenantId: input.tenantId, commandId: id }, { jobId: `acc-${id}`, delay: 2_000 })
        .catch((err: Error) => this.logger.warn({ commandId: id, err: err.message }, 'Router command kept for the next drain'));
    }
    return id;
  }

  /**
   * Re-applies the customer's current plan profile (speed) on every service account.
   * The worker resolves the profile when it runs, so a late or retried command is never stale.
   */
  async queueCustomerProfile(
    tx: Tx,
    tenantId: string,
    customerId: string,
    reasonKey: string,
    requestedBy: { type: 'staff' | 'subscriber' | 'system'; id?: string | null },
  ): Promise<string[]> {
    const accounts = await tx
      .select({ id: serviceAccounts.id })
      .from(serviceAccounts)
      .where(and(eq(serviceAccounts.tenantId, tenantId), eq(serviceAccounts.customerId, customerId)));
    const ids: string[] = [];
    for (const a of accounts) {
      ids.push(
        await this.queueCommand(tx, {
          tenantId,
          customerId,
          targetType: 'service_account',
          targetId: a.id,
          action: 'set_profile',
          idempotencyKey: `set_profile:${a.id}:${reasonKey}`,
          requestedByType: requestedBy.type,
          requestedById: requestedBy.id ?? null,
        }),
      );
    }
    return ids;
  }

  /**
   * Suspend/restore every service account (PPPoE / hotspot) of a customer. The local status flips
   * now (RADIUS logins are decided from it, so a paid hotspot user gets in without waiting for
   * the worker); the worker then makes the router match.
   */
  async queueCustomerAccess(
    tx: Tx,
    tenantId: string,
    customerId: string,
    action: 'suspend' | 'restore',
    reasonKey: string,
    requestedBy: { type: 'staff' | 'subscriber' | 'system'; id?: string | null },
  ): Promise<string[]> {
    const accounts = await tx
      .select({ id: serviceAccounts.id })
      .from(serviceAccounts)
      .where(and(eq(serviceAccounts.tenantId, tenantId), eq(serviceAccounts.customerId, customerId)));
    if (accounts.length) {
      await tx
        .update(serviceAccounts)
        .set({ status: action === 'restore' ? 'active' : 'suspended' })
        .where(and(eq(serviceAccounts.tenantId, tenantId), eq(serviceAccounts.customerId, customerId)));
    }
    const ids: string[] = [];
    for (const a of accounts) {
      ids.push(
        await this.queueCommand(tx, {
          tenantId,
          customerId,
          targetType: 'service_account',
          targetId: a.id,
          action,
          idempotencyKey: `${action}:${a.id}:${reasonKey}`,
          requestedByType: requestedBy.type,
          requestedById: requestedBy.id ?? null,
        }),
      );
    }
    return ids;
  }
}
