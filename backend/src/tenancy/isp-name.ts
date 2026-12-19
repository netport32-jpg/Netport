import { eq } from 'drizzle-orm';
import type { Tx } from '../database/database.service';
import { tenantBranding, tenants } from '../database/schema';

/** The name customers know the ISP by (branding app name, else the tenant name). */
export async function ispName(tx: Tx, tenantId: string): Promise<string> {
  const [b] = await tx.select({ appName: tenantBranding.appName }).from(tenantBranding).where(eq(tenantBranding.tenantId, tenantId));
  if (b?.appName) return b.appName;
  const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
  return t?.name ?? 'Your ISP';
}
