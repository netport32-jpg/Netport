/**
 * Desired-vs-actual diff for API-mode routers (no RADIUS): the router holds PPPoE secrets and
 * hotspot users itself, so a payment or expiry that happened while it was unreachable leaves it
 * out of step. Pure; the database is the source of truth.
 */
export interface DesiredAccount {
  serviceAccountId: string;
  customerId: string;
  type: 'pppoe' | 'hotspot';
  username: string;
  /** Customer active with an active subscription. */
  entitled: boolean;
  /** Router profile of the current package; null = leave the router's profile alone. */
  profile: string | null;
}

export interface ActualAccount {
  type: 'pppoe' | 'hotspot';
  username: string;
  disabled: boolean;
  profile: string | null;
}

export type ReconcileAction = { kind: 'suspend' | 'restore' | 'set_profile'; account: DesiredAccount };

export interface ReconcilePlan {
  actions: ReconcileAction[];
  /** In NetPort but not on the router (needs re-provisioning; never auto-created here). */
  missing: DesiredAccount[];
  /** On the router but not in NetPort (left alone; shown to the ISP). */
  unknown: ActualAccount[];
}

const key = (type: string, username: string) => `${type}:${username}`;

export function planReconcile(desired: DesiredAccount[], actual: ActualAccount[]): ReconcilePlan {
  const onRouter = new Map(actual.map((a) => [key(a.type, a.username), a]));
  const known = new Set(desired.map((d) => key(d.type, d.username)));
  const plan: ReconcilePlan = { actions: [], missing: [], unknown: actual.filter((a) => !known.has(key(a.type, a.username))) };
  for (const d of desired) {
    const a = onRouter.get(key(d.type, d.username));
    if (!a) {
      plan.missing.push(d);
      continue;
    }
    if (d.entitled && a.disabled) plan.actions.push({ kind: 'restore', account: d });
    if (!d.entitled && !a.disabled) plan.actions.push({ kind: 'suspend', account: d });
    if (d.entitled && d.profile && d.profile !== a.profile) plan.actions.push({ kind: 'set_profile', account: d });
  }
  return plan;
}
