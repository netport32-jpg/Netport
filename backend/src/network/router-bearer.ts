import { unauthorized } from '../common/errors';

/** Token a router sends as `Authorization: Bearer …` (onboarding, heartbeats, discovery uploads). */
export function routerBearer(header: string | undefined): string {
  const m = /^Bearer ([A-Za-z0-9_-]{16,128})$/.exec(header ?? '');
  if (!m) throw unauthorized();
  return m[1];
}
