import { ros } from '../script-generator';
import type { DiscoveryReport, ForeignComponent } from './discovery-report';

export interface CutoverStep {
  kind: ForeignComponent['kind'];
  label: string;
  detail: string;
  /** RouterOS command that disables it (never removes: rollback is one paste). */
  disable: string | null;
  enable: string | null;
  /** Shown when there is nothing safe to automate. */
  manual: string | null;
}

export interface CutoverPlan {
  steps: CutoverStep[];
  script: string;
  rollback: string;
  warnings: string[];
}

/** Value inside a `detail` like "name → host" (first part). */
const head = (detail: string) => detail.split(' → ')[0].split(' (')[0].trim();

function stepFor(f: ForeignComponent): CutoverStep {
  const base = { kind: f.kind, label: f.label, detail: f.detail };
  const pair = (path: string, where: string) => ({ disable: `${path} disable [find where ${where}]`, enable: `${path} enable [find where ${where}]`, manual: null });
  switch (f.kind) {
    case 'radius':
      return { ...base, ...pair('/radius', `address=${ros(f.detail)}`) };
    case 'vpn':
      if (f.path === '/interface wireguard peers') return { ...base, ...pair(f.path, `endpoint-address=${ros(f.detail.split(' → ')[1] ?? '')}`) };
      return { ...base, ...pair(f.path, `name=${ros(head(f.detail))}`) };
    case 'scheduler':
    case 'script':
      // Scripts have no disabled flag; disabling the scheduler that runs them is the safe switch.
      if (f.kind === 'script') return { ...base, disable: null, enable: null, manual: 'Scripts only run when called; the scheduler that calls it is disabled above. Remove it after a week.' };
      return { ...base, ...pair('/system scheduler', `name=${ros(head(f.detail))}`) };
    case 'walled_garden':
      return { ...base, ...pair('/ip hotspot walled-garden', `dst-host=${ros(f.detail)}`) };
    case 'router_user':
      return { ...base, ...pair('/user', `name=${ros(head(f.detail))}`) };
    case 'hotspot_portal':
      return { ...base, disable: null, enable: null, manual: 'Switch the hotspot to the NetPort captive portal in Routers → Hotspot once your packages are set up.' };
  }
}

/**
 * Takeover plan v1 (MASTER_PLAN §29 step 3): disable — never delete — every component of the other
 * billing system, with an exact rollback. Run after users are imported and NetPort RADIUS is live.
 */
export function buildCutoverPlan(report: DiscoveryReport): CutoverPlan {
  const steps = report.foreign.map(stepFor);
  const warnings: string[] = [];
  if (report.usesRadius.ppp && !report.foreign.some((f) => f.kind === 'radius')) {
    warnings.push('PPP uses RADIUS but no other RADIUS server was found: check /radius on the router.');
  }
  if (!report.usesRadius.ppp && report.pppUsers.length) {
    warnings.push('PPP logins are checked on the router itself today. After import, NetPort RADIUS takes over; the local secrets stay as a fallback until you remove them.');
  }
  const lines = (pick: 'disable' | 'enable') =>
    steps
      .filter((s) => s[pick])
      .map((s) => `:do { ${s[pick]} } on-error={ :put ${ros(`NetPort: could not ${pick} ${s.label}`)} }`);
  const header = (what: string) => `# NetPort ${what} for ${report.router.identity ?? 'this router'}. Nothing is deleted.\n`;
  return {
    steps,
    script: `${header('cutover')}${lines('disable').join('\n')}\n:put "NetPort: other billing system disabled. Rollback: paste the rollback script."\n`,
    rollback: `${header('rollback')}${lines('enable').join('\n')}\n:put "NetPort: previous billing system re-enabled."\n`,
    warnings,
  };
}
