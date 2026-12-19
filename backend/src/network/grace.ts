import { parseCidr, poolOf, type NasNetworkConfig } from './network-config';
import { ros, SCRIPT_VERSION } from './script-generator';

/**
 * Router survival list (§4.1): what a router imports when no hub has answered for a few minutes.
 * Local entries win over RADIUS on RouterOS, so they exist only during an outage; the survival
 * script removes them (by comment) as soon as a hub answers again.
 */
export interface GraceEntry {
  kind: 'pppoe' | 'hotspot';
  /** PPPoE username, or the device's MAC address. */
  name: string;
  password: string;
  rateLimit: string;
  framedIp?: string | null;
}

/** Everyone re-checks with NetPort within the hour once it is back. */
export const GRACE_SESSION = '1h';
const TAG = `comment=${ros(`np:grace:v${SCRIPT_VERSION}`)}`;
const line = (menu: string, props: string) => `:do { ${menu} add ${props} ${TAG} } on-error={}`;

export function generateGraceList(entries: GraceEntry[], config: NasNetworkConfig | null, at: Date): string {
  const out = [`# NetPort survival list, ${entries.length} entries, ${at.toISOString()}`];
  const profiles = new Set<string>();
  const profile = (kind: GraceEntry['kind'], rate: string) => {
    const name = `np-grace ${rate}`;
    if (profiles.has(kind + rate)) return name;
    profiles.add(kind + rate);
    const limits = `name=${ros(name)} rate-limit=${ros(rate)} session-timeout=${GRACE_SESSION}`;
    if (kind === 'hotspot') out.push(line('/ip hotspot user profile', `${limits} shared-users=1`));
    else {
      const gateway = config?.pppoe ? poolOf(parseCidr(config.pppoe.poolCidr)!).gateway : null;
      const net = gateway ? ` local-address=${gateway} remote-address="np-pppoe" dns-server=${ros(config!.dnsServers.join(','))}` : '';
      out.push(line('/ppp profile', `${limits}${net} only-one=yes change-tcp-mss=yes`));
    }
    return name;
  };
  for (const e of entries) {
    const p = ros(profile(e.kind, e.rateLimit));
    const who = `name=${ros(e.name)} password=${ros(e.password)} profile=${p}`;
    if (e.kind === 'hotspot') out.push(line('/ip hotspot user', who));
    else out.push(line('/ppp secret', `${who} service=pppoe${e.framedIp ? ` remote-address=${ros(e.framedIp)}` : ''}`));
  }
  return out.join('\n') + '\n';
}
