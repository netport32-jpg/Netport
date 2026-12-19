import { env } from '../config/env';

/** Platform default AT sender ID or a tenant-branded sender — required before we queue SMS. */
export function resolveSmsSender(tenantSenderId: string | null | undefined): string | null {
  const fromTenant = tenantSenderId?.trim() || null;
  const fromPlatform = env.AT_SENDER_ID?.trim() || null;
  return fromTenant ?? fromPlatform;
}
