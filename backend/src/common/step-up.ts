import { HttpStatus } from '@nestjs/common';
import { AppError } from './errors';
import type { Principal } from './principal';

/** How long a re-entered second factor unlocks sensitive actions (MASTER_PLAN §7.3). */
export const STEP_UP_WINDOW_MS = 5 * 60_000;

export function hasRecentStepUp(p: Principal, now = Date.now()): boolean {
  if (p.type !== 'staff' && p.type !== 'platform_owner') return false;
  return !!p.stepUpAt && now - p.stepUpAt.getTime() <= STEP_UP_WINDOW_MS;
}

/**
 * Throws 403 STEP_UP_REQUIRED unless the session confirmed a second factor in the last five
 * minutes. The web app answers by asking for the code and retrying the same request.
 * Use the @RequireStepUp() decorator for whole routes, this for conditional cases.
 */
export function assertStepUp(p: Principal): void {
  if (!hasRecentStepUp(p)) {
    throw new AppError(HttpStatus.FORBIDDEN, 'STEP_UP_REQUIRED', 'Confirm it is you to continue', { windowSeconds: STEP_UP_WINDOW_MS / 1000 });
  }
}
