import { Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { nasDevices, radiusSessions } from '../database/schema';
import { decryptSecret } from '../common/crypto';
import { HubClient } from '../network/hub.client';

/** Ends the live sessions of a device that was just removed from an account (best effort). */
@Injectable()
export class DeviceSessionsService {
  private readonly logger = new Logger(DeviceSessionsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly hub: HubClient,
  ) {}

  async kick(tenantId: string, mac: string): Promise<number> {
    const open = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ username: radiusSessions.username, tunnelIp: nasDevices.tunnelIp, secretEnc: nasDevices.radiusSecretEnc, mode: nasDevices.mode })
        .from(radiusSessions)
        .innerJoin(nasDevices, eq(nasDevices.id, radiusSessions.nasId))
        .where(and(eq(radiusSessions.callingStationId, mac), isNull(radiusSessions.stoppedAt), sql`${radiusSessions.updatedAt} > now() - interval '15 minutes'`)),
    );
    let kicked = 0;
    for (const s of open) {
      if (s.mode !== 'radius' || !s.tunnelIp || !s.secretEnc) continue;
      try {
        const r = await this.hub.disconnect({ tunnelIp: s.tunnelIp, secret: decryptSecret(s.secretEnc, tenantId), username: s.username });
        if (r.acked) kicked++;
      } catch (err) {
        this.logger.warn({ err, tenantId }, 'Device disconnect failed; its session ends at the next re-authentication');
      }
    }
    return kicked;
  }
}
