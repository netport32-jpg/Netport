/**
 * Which router sent a request. The hub proves the tunnel address a packet came from (WireGuard ties
 * it to the router's key) in `NetPort-Tunnel-IP`, which only our FreeRADIUS can write. Everything a
 * router says about itself, like `NAS-IP-Address`, is compared with that and never trusted.
 */
export const PROVEN_ADDRESS = 'NetPort-Tunnel-IP';

export type IdentityVerdict = 'matched' | 'unknown_address' | 'other_router' | 'missing';

export interface KnownRouter {
  id: string;
  /** This router's ISP refuses what is not proven; otherwise differences are only recorded. */
  enforce: boolean;
  blocked: boolean;
}

export interface Judgement<T> {
  verdict: IdentityVerdict;
  /** The router to act for; undefined = answer as for an unknown router. */
  nas: T | undefined;
  /** Turned away because of who sent it (not because the router is unknown). */
  refused: boolean;
  /** Whose watch report this belongs in. */
  about: T | undefined;
}

export function judge<T extends KnownRouter>(i: { claimed?: string; provenBy?: T; claimedBy?: T }): Judgement<T> {
  const { provenBy, claimedBy } = i;
  const act = (nas: T | undefined) => (nas?.blocked ? undefined : nas);
  // No proof: a hub that was not updated yet, or a key NetPort does not know (any more).
  if (!provenBy) return { verdict: 'missing', nas: claimedBy?.enforce ? undefined : act(claimedBy), refused: !!claimedBy?.enforce, about: claimedBy };
  if (claimedBy && claimedBy.id !== provenBy.id) {
    // Either ISP may insist: the one whose router is speaking, or the one whose router is named.
    const refused = provenBy.enforce || claimedBy.enforce;
    return { verdict: 'other_router', nas: refused ? undefined : act(claimedBy), refused, about: provenBy };
  }
  // An address of no router is a wrong setting. Once enforced, the proof alone decides, so it can still work.
  if (!claimedBy && i.claimed) return { verdict: 'unknown_address', nas: provenBy.enforce ? act(provenBy) : undefined, refused: false, about: provenBy };
  return { verdict: 'matched', nas: act(provenBy), refused: false, about: provenBy };
}
