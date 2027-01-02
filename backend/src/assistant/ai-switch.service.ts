import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { unprocessable } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { platformSwitches } from '../database/schema';

export interface AiSwitchDto {
  off: boolean;
  reason: string | null;
  changedBy: string | null;
  changedAt: string | null;
}

/**
 * NetPort's off switch for AI at every ISP, also those with their own key. Read before every AI
 * call and never remembered, so it works on the next call and on every server.
 */
@Injectable()
export class AiSwitchService {
  constructor(private readonly db: DatabaseService) {}

  async get(): Promise<AiSwitchDto> {
    const [r] = await this.db.asSystem((tx) => tx.select().from(platformSwitches).where(eq(platformSwitches.key, 'ai')));
    return { off: r?.off ?? false, reason: r?.reason ?? null, changedBy: r?.changedByName ?? null, changedAt: r?.changedAt.toISOString() ?? null };
  }

  async isOff(): Promise<boolean> {
    return (await this.get()).off;
  }

  async assertOn(): Promise<void> {
    if (await this.isOff()) throw unprocessable('AI_PAUSED', 'NetPort has paused AI for all ISPs. Chats go to your team until it is back.');
  }

  async set(off: boolean, reason: string, by: { name: string }): Promise<AiSwitchDto> {
    const row = { off, reason, changedByName: by.name, changedAt: new Date() };
    await this.db.asSystem((tx) => tx.insert(platformSwitches).values({ key: 'ai', ...row }).onConflictDoUpdate({ target: platformSwitches.key, set: row }));
    return this.get();
  }
}
