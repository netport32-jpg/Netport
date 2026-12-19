import { env } from '../../config/env';
import { currentStore } from '../../common/context';
import { badRequest } from '../../common/errors';
import { corsOriginCheck } from '../../app.setup';

export interface RelyingParty {
  /** Passkeys are bound to this domain. */
  id: string;
  /** Exact browser origin the ceremony must come from. */
  origin: string;
  name: string;
}

/**
 * Tenant subdomains share one relying party (the base domain), so a passkey made on
 * staff.example works on skynet.example. Custom domains get their own. Only origins the API
 * already trusts for CORS are accepted.
 */
export function relyingPartyFor(origin: string | undefined = currentStore()?.origin): RelyingParty {
  if (!origin || !corsOriginCheck(origin)) throw badRequest('PASSKEY_ORIGIN', 'Passkeys must be used from the NetPort web app');
  const host = new URL(origin).hostname.toLowerCase();
  const base = env.TENANT_BASE_DOMAIN.toLowerCase();
  const id = host === base || host.endsWith(`.${base}`) ? base : host;
  return { id, origin, name: 'NetPort' };
}
